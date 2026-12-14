import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { compileLogPipeline, emptyCounts, type CompiledLogPipeline, type LogPipelineCounts } from "@/lib/platform/logs/pipeline/engine";
import { storedLogPipeline, type LogPipelineConfig } from "@/lib/platform/logs/pipeline/model";

// SHIELD: log pipelines — saving, reading and the counters ingest keeps.
//
// Ingest reads an environment's pipeline through a short cache (CACHE_MS), so
// a save reaches every pod within that time. Counts are added up in memory
// and written at most every FLUSH_MS per environment.

const CACHE_MS = 30_000;
const FLUSH_MS = 15_000;
export const LOG_PIPELINE_HISTORY = 20;

export type LogPipelineScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

export type LogPipelineView = {
	enabled: boolean;
	processors: LogPipelineConfig["processors"];
	version: number;
	updatedAt: string | null;
	updatedByUserId: string | null;
	stats: { since: string | null; seen: number; dropped: number; failed: number; skipped: number; lastFailureAt: string | null; lastFailure: string | null };
	versions: { version: number; enabled: boolean; processors: unknown; createdAt: string; createdByUserId: string }[];
};

const EMPTY_VIEW: LogPipelineView = {
	enabled: true,
	processors: [],
	version: 0,
	updatedAt: null,
	updatedByUserId: null,
	stats: { since: null, seen: 0, dropped: 0, failed: 0, skipped: 0, lastFailureAt: null, lastFailure: null },
	versions: [],
};

export async function getLogPipeline(databaseConfigId: string): Promise<LogPipelineView> {
	const row = await prisma.logPipeline.findUnique({
		where: { databaseConfigId },
		include: { versions: { orderBy: { version: "desc" }, take: LOG_PIPELINE_HISTORY } },
	});
	if (!row) return EMPTY_VIEW;
	const config = storedLogPipeline(row.enabled, row.processors);
	return {
		enabled: config.enabled,
		processors: config.processors,
		version: row.version,
		updatedAt: row.updatedAt.toISOString(),
		updatedByUserId: row.updatedByUserId,
		stats: {
			since: row.statsSince.toISOString(),
			seen: Number(row.linesSeen),
			dropped: Number(row.linesDropped),
			failed: Number(row.linesFailed),
			skipped: Number(row.linesSkipped),
			lastFailureAt: row.lastFailureAt?.toISOString() ?? null,
			lastFailure: row.lastFailure,
		},
		versions: row.versions.map((v) => ({ version: v.version, enabled: v.enabled, processors: v.processors, createdAt: v.createdAt.toISOString(), createdByUserId: v.createdByUserId })),
	};
}

/**
 * Saves a new version. `expectedVersion`, when given, must be the version the
 * editor started from, so two people saving at once do not silently undo
 * each other; null is answered when it is not.
 */
export async function saveLogPipeline(scope: LogPipelineScope, config: LogPipelineConfig, expectedVersion?: number): Promise<LogPipelineView | null> {
	const saved = await prisma.$transaction(async (tx) => {
		const current = await tx.logPipeline.findUnique({ where: { databaseConfigId: scope.databaseConfigId }, select: { id: true, version: true } });
		if (expectedVersion !== undefined && (current?.version ?? 0) !== expectedVersion) return null;
		const processors = config.processors as unknown as object;
		const now = new Date();
		const row = current
			? await tx.logPipeline.update({
					where: { id: current.id },
					data: {
						enabled: config.enabled,
						processors,
						version: current.version + 1,
						updatedByUserId: scope.userId,
						// The counters describe the version running now.
						statsSince: now,
						linesSeen: 0,
						linesDropped: 0,
						linesFailed: 0,
						linesSkipped: 0,
						lastFailureAt: null,
						lastFailure: null,
					},
				})
			: await tx.logPipeline.create({
					data: {
						organisationId: scope.organisationId,
						projectId: scope.projectId,
						databaseConfigId: scope.databaseConfigId,
						enabled: config.enabled,
						processors,
						version: 1,
						updatedByUserId: scope.userId,
					},
				});
		await tx.logPipelineVersion.create({
			data: { pipelineId: row.id, version: row.version, enabled: config.enabled, processors, createdByUserId: scope.userId },
		});
		return row;
	});
	if (!saved) return null;
	CACHE.delete(scope.databaseConfigId);
	return getLogPipeline(scope.databaseConfigId);
}

// ---- for ingest -------------------------------------------------------------

const CACHE = new Map<string, { at: number; pipeline: CompiledLogPipeline | null }>();

/** The environment's compiled pipeline, or null when it has none (or none that does anything). */
export async function logPipelineFor(databaseConfigId: string, now = Date.now()): Promise<CompiledLogPipeline | null> {
	const cached = CACHE.get(databaseConfigId);
	if (cached && now - cached.at < CACHE_MS) return cached.pipeline;
	try {
		const row = await prisma.logPipeline.findUnique({ where: { databaseConfigId }, select: { enabled: true, processors: true, version: true } });
		const compiled = row ? compileLogPipeline(storedLogPipeline(row.enabled, row.processors), row.version) : null;
		const pipeline = compiled && compiled.steps.length ? compiled : null;
		CACHE.set(databaseConfigId, { at: now, pipeline });
		return pipeline;
	} catch (err) {
		consoleLog(`Log pipeline could not be read: ${err instanceof Error ? err.name : "error"}`);
		// The last pipeline known keeps running rather than none at all.
		if (cached) {
			CACHE.set(databaseConfigId, { at: now, pipeline: cached.pipeline });
			return cached.pipeline;
		}
		return null;
	}
}

const PENDING = new Map<string, { version: number; counts: LogPipelineCounts; lastFlush: number }>();

/** Adds one request's counts; written out at most every FLUSH_MS. */
export function recordLogPipelineCounts(databaseConfigId: string, version: number, counts: LogPipelineCounts, now = Date.now()) {
	if (!counts.seen) return;
	let pending = PENDING.get(databaseConfigId);
	if (!pending || pending.version !== version) {
		pending = { version, counts: emptyCounts(), lastFlush: pending?.lastFlush ?? 0 };
		PENDING.set(databaseConfigId, pending);
	}
	pending.counts.seen += counts.seen;
	pending.counts.dropped += counts.dropped;
	pending.counts.failed += counts.failed;
	pending.counts.skipped += counts.skipped;
	if (counts.lastFailure) pending.counts.lastFailure = counts.lastFailure;
	if (now - pending.lastFlush >= FLUSH_MS) void flushLogPipelineCounts(databaseConfigId, now);
}

export async function flushLogPipelineCounts(databaseConfigId: string, now = Date.now()) {
	const pending = PENDING.get(databaseConfigId);
	if (!pending || !pending.counts.seen) return;
	const { counts, version } = pending;
	pending.counts = emptyCounts();
	pending.lastFlush = now;
	try {
		// Only onto the version that produced them: a save resets the counters.
		await prisma.logPipeline.updateMany({
			where: { databaseConfigId, version },
			data: {
				linesSeen: { increment: counts.seen },
				linesDropped: { increment: counts.dropped },
				linesFailed: { increment: counts.failed },
				linesSkipped: { increment: counts.skipped },
				...(counts.lastFailure ? { lastFailureAt: new Date(now), lastFailure: counts.lastFailure } : {}),
			},
		});
	} catch (err) {
		consoleLog(`Log pipeline counts could not be written: ${err instanceof Error ? err.name : "error"}`);
	}
}

/** Tests only. */
export function resetLogPipelineCaches() {
	CACHE.clear();
	PENDING.clear();
}
