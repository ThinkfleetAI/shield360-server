import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { aiSecurityDaysFromRow, effectiveAiSecurityRetentionDays, shortenQueries } from "@/lib/platform/retention/ai-security-retention";
import { consoleLog } from "@/utils/log";

// SHIELD: data retention — AI app security findings: the organisation's and
// environments' periods, the period ingest stamps on each row, and the purge
// jobs a shorter period queues.
//
// Purges are rows in retention_purge_job. A worker claims one by moving it
// from pending to running in a single conditional update (so two workers
// never run the same job), runs the two mutations on the environment's
// ClickHouse, marks it done or failed, and writes an audit record either way.
// A failed job is retried up to MAX_ATTEMPTS times. A purge per environment
// is bounded: two mutations, filtered by the tenant column.

export const PURGE_TARGET_AI_SECURITY = COLLECTOR_TABLES.aiSecurityEvents;
const MAX_ATTEMPTS = 3;
const STALE_CLAIM_MS = 30 * 60_000;

export async function getOrganisationAiSecurityRetention(organisationId: string): Promise<number | null> {
	const row = await prisma.dataRetentionPolicy.findUnique({ where: { organisationId }, select: { aiSecurityRetentionDays: true } });
	return aiSecurityDaysFromRow(row?.aiSecurityRetentionDays);
}

export async function saveOrganisationAiSecurityRetention(organisationId: string, days: number | null, userId: string): Promise<number | null> {
	const row = await prisma.dataRetentionPolicy.upsert({
		where: { organisationId },
		create: { organisationId, aiSecurityRetentionDays: days, updatedByUserId: userId },
		update: { aiSecurityRetentionDays: days, updatedByUserId: userId },
		select: { aiSecurityRetentionDays: true },
	});
	cache.clear();
	return aiSecurityDaysFromRow(row?.aiSecurityRetentionDays);
}

export async function environmentAiSecurityOverrides(databaseConfigIds: string[]): Promise<Map<string, number>> {
	if (!databaseConfigIds.length) return new Map();
	const rows = await prisma.dataRetentionOverride.findMany({
		where: { databaseConfigId: { in: databaseConfigIds } },
		select: { databaseConfigId: true, aiSecurityRetentionDays: true },
	});
	const out = new Map<string, number>();
	for (const row of rows) {
		const days = aiSecurityDaysFromRow(row.aiSecurityRetentionDays);
		if (days !== null) out.set(row.databaseConfigId, days);
	}
	return out;
}

export async function saveEnvironmentAiSecurityRetention(databaseConfigId: string, days: number | null, userId: string): Promise<number | null> {
	const row = await prisma.dataRetentionOverride.upsert({
		where: { databaseConfigId },
		create: { databaseConfigId, aiSecurityRetentionDays: days, updatedByUserId: userId },
		update: { aiSecurityRetentionDays: days, updatedByUserId: userId },
		select: { aiSecurityRetentionDays: true },
	});
	cache.clear();
	return aiSecurityDaysFromRow(row?.aiSecurityRetentionDays);
}

// ---------------------------------------------------------------- ingest

const CACHE_MS = 60_000;
const cache = new Map<string, { days: number; until: number }>();

/** The days an environment keeps findings now. Never throws: the default applies when the setting cannot be read. */
export async function aiSecurityRetentionDaysFor(databaseConfigId: string, now = Date.now()): Promise<number> {
	const hit = cache.get(databaseConfigId);
	if (hit && hit.until > now) return hit.days;
	let days = effectiveAiSecurityRetentionDays(null, null);
	try {
		const config = await prisma.databaseConfig.findUnique({ where: { id: databaseConfigId }, select: { project: { select: { organisationId: true } } } });
		const organisationId = config?.project?.organisationId;
		const organisationDays = organisationId ? await getOrganisationAiSecurityRetention(organisationId) : null;
		const override = await prisma.dataRetentionOverride.findUnique({ where: { databaseConfigId }, select: { aiSecurityRetentionDays: true } });
		days = effectiveAiSecurityRetentionDays(organisationDays, aiSecurityDaysFromRow(override?.aiSecurityRetentionDays));
	} catch {
		// the default
	}
	if (cache.size > 5000) cache.clear();
	cache.set(databaseConfigId, { days, until: now + CACHE_MS });
	return days;
}

/** For tests. */
export function resetAiSecurityRetentionCache() {
	cache.clear();
}

// ---------------------------------------------------------------- purges

/** Queues a purge for each environment whose period got shorter. */
export async function queueAiSecurityPurges(changes: { databaseConfigId: string; beforeDays: number; afterDays: number }[], userId: string | null): Promise<number> {
	const shorter = changes.filter((c) => c.afterDays < c.beforeDays);
	for (const c of shorter) {
		await prisma.retentionPurgeJob.create({
			data: { databaseConfigId: c.databaseConfigId, target: PURGE_TARGET_AI_SECURITY, days: c.afterDays, requestedByUserId: userId },
		});
	}
	return shorter.length;
}

type Exec = (query: string, databaseConfigId: string) => Promise<void>;

async function clickhouseExec(query: string, databaseConfigId: string): Promise<void> {
	const { dataCollector } = await import("@/lib/platform/common");
	const { err } = await (dataCollector as (p: { query: string }, t: "exec", id?: string) => Promise<{ err?: unknown }>)({ query }, "exec", databaseConfigId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse mutation failed");
}

async function auditPurge(job: { id: string; databaseConfigId: string; days: number }, outcome: "success" | "failed", error?: string) {
	const config = await prisma.databaseConfig.findUnique({ where: { id: job.databaseConfigId }, select: { project: { select: { organisationId: true } } } }).catch(() => null);
	await writeAuditEvent(
		{
			category: "change",
			action: "data_retention.ai_security.purge",
			outcome,
			targetType: "retention_purge_job",
			targetId: job.id,
			metadata: { days: job.days, table: PURGE_TARGET_AI_SECURITY, ...(error ? { error: error.slice(0, 200) } : {}) },
		},
		{ actorType: "system", organisationId: config?.project?.organisationId, databaseConfigId: job.databaseConfigId }
	);
}

export type PurgeRun = { claimed: number; done: number; failed: number };

/**
 * Claims and runs due purges, at most `limit` per run. Safe to run on
 * several workers at once: a job is claimed by a conditional update, and a
 * claim older than half an hour is taken back.
 */
export async function runAiSecurityPurges(limit = 20, exec: Exec = clickhouseExec, worker: string = randomUUID()): Promise<PurgeRun> {
	const run: PurgeRun = { claimed: 0, done: 0, failed: 0 };
	const stale = new Date(Date.now() - STALE_CLAIM_MS);
	const due = await prisma.retentionPurgeJob.findMany({
		where: { target: PURGE_TARGET_AI_SECURITY, OR: [{ status: "pending" }, { status: "running", claimedAt: { lt: stale } }, { status: "failed", attempts: { lt: MAX_ATTEMPTS } }] },
		orderBy: { createdAt: "asc" },
		take: limit,
		select: { id: true, status: true, claimedAt: true },
	});
	for (const candidate of due) {
		const claim = await prisma.retentionPurgeJob.updateMany({
			where: { id: candidate.id, status: candidate.status, claimedAt: candidate.claimedAt },
			data: { status: "running", claimedBy: worker, claimedAt: new Date(), attempts: { increment: 1 } },
		});
		if (claim.count !== 1) continue; // another worker took it
		run.claimed++;
		const job = await prisma.retentionPurgeJob.findUnique({ where: { id: candidate.id }, select: { id: true, databaseConfigId: true, days: true } });
		if (!job) continue;
		try {
			for (const query of shortenQueries(job.databaseConfigId, job.days)) await exec(query, job.databaseConfigId);
			await prisma.retentionPurgeJob.update({ where: { id: job.id }, data: { status: "done", finishedAt: new Date(), error: null } });
			await auditPurge(job, "success");
			run.done++;
		} catch (err) {
			const message = err instanceof Error ? err.message : "failed";
			await prisma.retentionPurgeJob.update({ where: { id: job.id }, data: { status: "failed", error: message.slice(0, 500) } }).catch(() => undefined);
			await auditPurge(job, "failed", message);
			consoleLog(`AI security retention purge ${job.id} failed: ${message.slice(0, 200)}`);
			run.failed++;
		}
	}
	return run;
}

// ---------------------------------------------------------------- view

export type AiSecurityRetentionEnvironment = { databaseConfigId: string; name: string; projectName: string | null; overrideDays: number | null; effectiveDays: number };
export type AiSecurityRetentionView = { organisationDays: number | null; effectiveDays: number; environments: AiSecurityRetentionEnvironment[] };

/** The organisation's period and what applies in each of its environments. */
export async function aiSecurityRetentionView(
	organisationId: string,
	environments: { databaseConfigId: string; name: string; projectName?: string | null }[]
): Promise<AiSecurityRetentionView> {
	const [organisationDays, overrides] = await Promise.all([
		getOrganisationAiSecurityRetention(organisationId),
		environmentAiSecurityOverrides(environments.map((e) => e.databaseConfigId)),
	]);
	return {
		organisationDays,
		effectiveDays: effectiveAiSecurityRetentionDays(organisationDays),
		environments: environments.map((e) => {
			const overrideDays = overrides.get(e.databaseConfigId) ?? null;
			return { databaseConfigId: e.databaseConfigId, name: e.name, projectName: e.projectName ?? null, overrideDays, effectiveDays: effectiveAiSecurityRetentionDays(organisationDays, overrideDays) };
		}),
	};
}
