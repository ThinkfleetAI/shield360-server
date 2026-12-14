import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { addRuleCounts, compileSpamFilters, emptyRuleCounts, type CompiledSpamFilters, type RuleCounts, type SpamFilterCounts } from "@/lib/platform/spam-filters/engine";
import { SPAM_FILTER_LIMITS, storedSpamFilterRule, type SpamFilterRule, type SpamFilterRuleInput } from "@/lib/platform/spam-filters/model";

// SHIELD: spam filters — saving rules, reading them for ingest, and the
// hourly counters ingest keeps.
//
// Ingest reads an environment's rules through a short cache (CACHE_MS), so a
// save reaches every pod within that time; the pod that saved drops its copy
// at once. Counts are added up in memory per rule and UTC hour and written at
// most every FLUSH_MS per environment, as one atomic upsert per rule-hour.
// Hours older than HOURS_KEPT_DAYS are pruned.

const CACHE_MS = 30_000;
const FLUSH_MS = 15_000;
const PRUNE_MS = 6 * 60 * 60 * 1000;
export const HOURS_KEPT_DAYS = 30;
/** Hours of history the rule list charts. */
export const SERIES_HOURS = 24;

export type SpamFilterScope = { organisationId: string; projectId: string; databaseConfigId: string; userId: string };

export class SpamFilterError extends Error {
	constructor(message: string, readonly status: number) {
		super(message);
	}
}

export type SpamFilterHourPoint = { hour: string; matched: number; dropped: number; wouldDrop: number; kept: number };
export type SpamFilterTotals = Omit<RuleCounts, never>;
export type SpamFilterRuleView = SpamFilterRule & {
	createdAt: string;
	updatedAt: string;
	updatedByUserId: string;
	/** The last SERIES_HOURS hours, oldest first, every hour present. */
	series: SpamFilterHourPoint[];
	/** Totals over the series. */
	totals: SpamFilterTotals;
	/** Rows that no longer pass the checks are listed but never run. */
	invalid?: boolean;
};
export type SpamFilterList = { rules: SpamFilterRuleView[]; limit: number; since: string };

const RULE_SELECT = {
	id: true,
	position: true,
	name: true,
	signal: true,
	conditions: true,
	action: true,
	keepPercent: true,
	keepErrors: true,
	mode: true,
	enabled: true,
	createdAt: true,
	updatedAt: true,
	updatedByUserId: true,
} as const;

const hourStart = (t: number) => Math.floor(t / 3_600_000) * 3_600_000;

export async function listSpamFilters(databaseConfigId: string, now = Date.now()): Promise<SpamFilterList> {
	const firstHour = hourStart(now) - (SERIES_HOURS - 1) * 3_600_000;
	const [rows, hours] = await Promise.all([
		prisma.spamFilterRule.findMany({ where: { databaseConfigId }, orderBy: [{ position: "asc" }, { createdAt: "asc" }], select: RULE_SELECT, take: SPAM_FILTER_LIMITS.rules }),
		prisma.spamFilterRuleHour.findMany({
			where: { databaseConfigId, hour: { gte: new Date(firstHour) } },
			select: { ruleId: true, hour: true, matched: true, dropped: true, wouldDrop: true, sampledKept: true, guarded: true, bytes: true, droppedErrors: true, droppedDurationMs: true },
			take: SPAM_FILTER_LIMITS.rules * SERIES_HOURS,
		}),
	]);
	const byRule = new Map<string, Map<number, (typeof hours)[number]>>();
	for (const h of hours) {
		let m = byRule.get(h.ruleId);
		if (!m) byRule.set(h.ruleId, (m = new Map()));
		m.set(h.hour.getTime(), h);
	}
	const rules: SpamFilterRuleView[] = rows.map((row) => {
		const parsed = storedSpamFilterRule(row);
		const own = byRule.get(row.id);
		const totals = emptyRuleCounts();
		const series: SpamFilterHourPoint[] = [];
		for (let i = 0; i < SERIES_HOURS; i++) {
			const t = firstHour + i * 3_600_000;
			const h = own?.get(t);
			const point = {
				matched: Number(h?.matched ?? 0),
				dropped: Number(h?.dropped ?? 0),
				wouldDrop: Number(h?.wouldDrop ?? 0),
			};
			series.push({ hour: new Date(t).toISOString(), ...point, kept: Math.max(0, point.matched - point.dropped - point.wouldDrop) });
			if (h) {
				addRuleCounts(totals, {
					matched: point.matched,
					dropped: point.dropped,
					wouldDrop: point.wouldDrop,
					sampledKept: Number(h.sampledKept),
					guarded: Number(h.guarded),
					bytes: Number(h.bytes),
					droppedErrors: Number(h.droppedErrors),
					droppedDurationMs: Number(h.droppedDurationMs),
				});
			}
		}
		const base = parsed ?? {
			id: row.id,
			position: row.position,
			name: row.name,
			signal: "spans" as const,
			conditions: [],
			action: "drop" as const,
			keepErrors: true,
			mode: "monitor" as const,
			enabled: false,
		};
		return {
			...base,
			createdAt: row.createdAt.toISOString(),
			updatedAt: row.updatedAt.toISOString(),
			updatedByUserId: row.updatedByUserId,
			series,
			totals,
			...(parsed ? {} : { invalid: true }),
		};
	});
	return { rules, limit: SPAM_FILTER_LIMITS.rules, since: new Date(firstHour).toISOString() };
}

function ruleData(input: SpamFilterRuleInput) {
	return {
		name: input.name,
		signal: input.signal,
		conditions: input.conditions as unknown as object,
		action: input.action,
		keepPercent: input.action === "sample" ? (input.keepPercent ?? null) : null,
		keepErrors: input.keepErrors,
		mode: input.mode,
		enabled: input.enabled,
	};
}

export async function createSpamFilter(scope: SpamFilterScope, input: SpamFilterRuleInput, overLimit: string): Promise<{ id: string }> {
	const created = await prisma.$transaction(async (tx) => {
		const count = await tx.spamFilterRule.count({ where: { databaseConfigId: scope.databaseConfigId } });
		if (count >= SPAM_FILTER_LIMITS.rules) return null;
		const last = await tx.spamFilterRule.findFirst({ where: { databaseConfigId: scope.databaseConfigId }, orderBy: { position: "desc" }, select: { position: true } });
		return tx.spamFilterRule.create({
			data: {
				organisationId: scope.organisationId,
				projectId: scope.projectId,
				databaseConfigId: scope.databaseConfigId,
				...ruleData(input),
				position: (last?.position ?? -1) + 1,
				createdByUserId: scope.userId,
				updatedByUserId: scope.userId,
			},
			select: { id: true },
		});
	});
	if (!created) throw new SpamFilterError(overLimit, 409);
	CACHE.delete(scope.databaseConfigId);
	return created;
}

/** Only a rule of the caller's own environment; false when there is none. */
export async function updateSpamFilter(scope: SpamFilterScope, id: string, input: SpamFilterRuleInput): Promise<boolean> {
	const { count } = await prisma.spamFilterRule.updateMany({
		where: { id, databaseConfigId: scope.databaseConfigId },
		data: { ...ruleData(input), updatedByUserId: scope.userId },
	});
	CACHE.delete(scope.databaseConfigId);
	return count > 0;
}

export async function deleteSpamFilter(scope: SpamFilterScope, id: string): Promise<boolean> {
	const { count } = await prisma.spamFilterRule.deleteMany({ where: { id, databaseConfigId: scope.databaseConfigId } });
	CACHE.delete(scope.databaseConfigId);
	return count > 0;
}

// ---- for ingest -------------------------------------------------------------

const CACHE = new Map<string, { at: number; compiled: CompiledSpamFilters | null }>();

const hasRules = (c: CompiledSpamFilters) => c.bySignal.spans.length + c.bySignal.logs.length + c.bySignal.metrics.length > 0;

/** The environment's compiled rules, or null when none is on. */
export async function spamFiltersFor(databaseConfigId: string, now = Date.now()): Promise<CompiledSpamFilters | null> {
	const cached = CACHE.get(databaseConfigId);
	if (cached && now - cached.at < CACHE_MS) return cached.compiled;
	try {
		const rows = await prisma.spamFilterRule.findMany({
			where: { databaseConfigId, enabled: true },
			orderBy: [{ position: "asc" }, { createdAt: "asc" }],
			select: RULE_SELECT,
			take: SPAM_FILTER_LIMITS.rules,
		});
		const rules = rows.map(storedSpamFilterRule).filter((r): r is SpamFilterRule => !!r);
		const compiled = compileSpamFilters(rules);
		const result = hasRules(compiled) ? compiled : null;
		CACHE.set(databaseConfigId, { at: now, compiled: result });
		return result;
	} catch (err) {
		consoleLog(`Spam filters could not be read: ${err instanceof Error ? err.name : "error"}`);
		// The rules last known keep running rather than none at all.
		const kept = cached?.compiled ?? null;
		CACHE.set(databaseConfigId, { at: now, compiled: kept });
		return kept;
	}
}

const PENDING = new Map<string, { counts: Map<string, RuleCounts>; lastFlush: number; lastPrune: number }>();

/** Adds one request's counts; written out at most every FLUSH_MS. */
export function recordSpamFilterCounts(databaseConfigId: string, counts: SpamFilterCounts, now = Date.now()) {
	if (!counts.size) return;
	let pending = PENDING.get(databaseConfigId);
	if (!pending) PENDING.set(databaseConfigId, (pending = { counts: new Map(), lastFlush: 0, lastPrune: now }));
	const hour = hourStart(now);
	for (const [ruleId, c] of counts) {
		if (!c.matched) continue;
		const key = `${ruleId}|${hour}`;
		let into = pending.counts.get(key);
		if (!into) pending.counts.set(key, (into = emptyRuleCounts()));
		addRuleCounts(into, c);
	}
	if (now - pending.lastFlush >= FLUSH_MS) void flushSpamFilterCounts(databaseConfigId, now);
}

export async function flushSpamFilterCounts(databaseConfigId: string, now = Date.now()) {
	const pending = PENDING.get(databaseConfigId);
	if (!pending || !pending.counts.size) return;
	const batch = pending.counts;
	pending.counts = new Map();
	pending.lastFlush = now;
	for (const [key, c] of batch) {
		const [ruleId, hourText] = key.split("|");
		const hour = new Date(Number(hourText));
		const r = (n: number) => BigInt(Math.max(0, Math.round(n)));
		try {
			// One statement: two pods adding to the same hour never lose a count.
			// A rule deleted since is refused by the foreign key, and its counts with it.
			await prisma.$executeRaw`
				INSERT INTO "spam_filter_rule_hours" ("id", "rule_id", "database_config_id", "hour", "matched", "dropped", "would_drop", "sampled_kept", "guarded", "bytes", "dropped_errors", "dropped_duration_ms")
				SELECT ${randomUUID()}, ${ruleId}, ${databaseConfigId}, ${hour}, ${r(c.matched)}, ${r(c.dropped)}, ${r(c.wouldDrop)}, ${r(c.sampledKept)}, ${r(c.guarded)}, ${r(c.bytes)}, ${r(c.droppedErrors)}, ${r(c.droppedDurationMs)}
				WHERE EXISTS (SELECT 1 FROM "spam_filter_rules" WHERE "id" = ${ruleId} AND "database_config_id" = ${databaseConfigId})
				ON CONFLICT ("rule_id", "hour") DO UPDATE SET
					"matched" = "spam_filter_rule_hours"."matched" + EXCLUDED."matched",
					"dropped" = "spam_filter_rule_hours"."dropped" + EXCLUDED."dropped",
					"would_drop" = "spam_filter_rule_hours"."would_drop" + EXCLUDED."would_drop",
					"sampled_kept" = "spam_filter_rule_hours"."sampled_kept" + EXCLUDED."sampled_kept",
					"guarded" = "spam_filter_rule_hours"."guarded" + EXCLUDED."guarded",
					"bytes" = "spam_filter_rule_hours"."bytes" + EXCLUDED."bytes",
					"dropped_errors" = "spam_filter_rule_hours"."dropped_errors" + EXCLUDED."dropped_errors",
					"dropped_duration_ms" = "spam_filter_rule_hours"."dropped_duration_ms" + EXCLUDED."dropped_duration_ms"`;
		} catch (err) {
			consoleLog(`Spam filter counts could not be written: ${err instanceof Error ? err.name : "error"}`);
		}
	}
	if (now - pending.lastPrune >= PRUNE_MS) {
		pending.lastPrune = now;
		try {
			await prisma.spamFilterRuleHour.deleteMany({ where: { databaseConfigId, hour: { lt: new Date(now - HOURS_KEPT_DAYS * 86_400_000) } } });
		} catch {
			// Pruned on the next pass.
		}
	}
}

/** Tests only. */
export function resetSpamFilterCaches() {
	CACHE.clear();
	PENDING.clear();
}
