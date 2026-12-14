import type { TenantIO } from "@/lib/behavior/io";
import { isOverload } from "@/lib/behavior/io";
import type { LogCondition } from "@/lib/alerts/log-rules/health";
import { LOG_METRIC_POINTS_TABLE } from "@/lib/platform/logs/metrics/schema";
import { buildLogMetricComputeQuery, toPointRows } from "@/lib/platform/logs/metrics/sql";
import type { LogMetricAggregation } from "@/lib/platform/logs/metrics/model";

// SHIELD: log-based metrics — the scheduled run (every minute by default,
// lib/platform/logs/metrics/cron.ts). For each enabled metric that is due:
//
// - claim it (a conditional update of lastRunAt), so two workers never
//   compute the same metric at once;
// - read whole buckets from the last computed one (minus RECOMPUTE_BUCKETS,
//   so logs that arrived late are counted) up to LAG_MS ago, at most
//   MAX_CATCH_UP_MS per run, from the tenant's own logs on its background
//   login (bounded reads: lib/behavior/clickhouse.ts);
// - write the points, then move computedUntil on.
//
// A failed run leaves computedUntil where it was and records why as a code;
// the next run tries the same buckets again. Nothing a log said is kept
// except group values (service, level, attribute values chosen as groups).

export const LAG_MS = 30_000;
export const RECOMPUTE_BUCKETS = 2;
export const MAX_CATCH_UP_MS = 60 * 60_000;
/** A new metric starts this far back. */
export const INITIAL_BACKFILL_MS = 60 * 60_000;
export const METRICS_PER_RUN = 200;
export const RUN_BUDGET_MS = 45_000;
/** A claim older than this is taken again (a worker that died mid-run). */
export const CLAIM_MS = 50_000;

export type DueMetric = {
	id: string;
	key: string;
	organisationId: string;
	databaseConfigId: string;
	aggregation: string;
	attribute: string | null;
	conditions: unknown;
	groupBy: unknown;
	intervalSec: number;
	computedUntil: Date | null;
	lastRunAt: Date | null;
	createdAt: Date;
};

export type LogMetricDeps = {
	clock: () => number;
	due: (now: Date, limit: number) => Promise<DueMetric[]>;
	claim: (id: string, now: Date) => Promise<boolean>;
	finish: (id: string, outcome: { computedUntil: Date } | { error: string }) => Promise<void>;
	allowsModule: (organisationId: string) => Promise<boolean>;
	io: (tenantId: string, signal: AbortSignal, budget: number) => Promise<TenantIO>;
};

export type LogMetricRunSummary = { considered: number; computed: number; points: number; failed: number; skipped?: "running"; outOfTime?: boolean };

const floorTo = (ms: number, step: number) => Math.floor(ms / step) * step;

/** The buckets one run computes for a metric, or null when none are complete yet. */
export function computeWindow(metric: Pick<DueMetric, "computedUntil" | "intervalSec">, now: number): { since: Date; until: Date } | null {
	const step = metric.intervalSec * 1000;
	const end = floorTo(now - LAG_MS, step);
	const start = metric.computedUntil ? floorTo(metric.computedUntil.getTime(), step) - RECOMPUTE_BUCKETS * step : end - INITIAL_BACKFILL_MS;
	// Far behind (a long outage): pick up from MAX_CATCH_UP_MS before now rather than crawl.
	const since = Math.max(start, end - Math.max(MAX_CATCH_UP_MS, INITIAL_BACKFILL_MS) - RECOMPUTE_BUCKETS * step);
	const until = Math.min(end, since + MAX_CATCH_UP_MS + RECOMPUTE_BUCKETS * step);
	if (until <= since) return null;
	if (metric.computedUntil && until <= metric.computedUntil.getTime()) return null;
	return { since: new Date(since), until: new Date(until) };
}

/** A failure as a code the settings page can explain; never the driver's message. */
export function failureCode(err: unknown): string {
	if (isOverload(err)) return "overload";
	const text = err instanceof Error ? err.message : "";
	if (text === "missing_table") return "missing_table";
	if (text === "aborted") return "timeout";
	return "read_failed";
}

let running = false;

export async function runLogMetrics(deps: LogMetricDeps): Promise<LogMetricRunSummary> {
	const summary: LogMetricRunSummary = { considered: 0, computed: 0, points: 0, failed: 0 };
	if (running) return { ...summary, skipped: "running" };
	running = true;
	try {
		const started = deps.clock();
		const metrics = await deps.due(new Date(started), METRICS_PER_RUN);
		summary.considered = metrics.length;
		const byTenant = new Map<string, DueMetric[]>();
		for (const metric of metrics) byTenant.set(metric.databaseConfigId, [...(byTenant.get(metric.databaseConfigId) || []), metric]);
		const modules = new Map<string, Promise<boolean>>();
		for (const [tenantId, list] of byTenant) {
			if (deps.clock() - started >= RUN_BUDGET_MS) {
				summary.outOfTime = true;
				break;
			}
			const orgId = list[0].organisationId;
			if (!modules.has(orgId)) modules.set(orgId, deps.allowsModule(orgId).catch(() => true));
			if (!(await modules.get(orgId))) continue;
			const controller = new AbortController();
			const timer = setTimeout(() => controller.abort(), 20_000);
			try {
				const io = await deps.io(tenantId, controller.signal, list.length);
				for (const metric of list) {
					const now = deps.clock();
					const window = computeWindow(metric, now);
					if (!window) continue;
					if (!(await deps.claim(metric.id, new Date(now)))) continue;
					try {
						const groupBy = Array.isArray(metric.groupBy) ? (metric.groupBy as string[]) : [];
						const q = buildLogMetricComputeQuery(
							{
								aggregation: metric.aggregation as LogMetricAggregation,
								attribute: metric.attribute,
								conditions: (Array.isArray(metric.conditions) ? metric.conditions : []) as LogCondition[],
								groupBy,
								intervalSec: metric.intervalSec,
							},
							window.since,
							window.until
						);
						const rows = await io.read(q.sql, q.params, { missingTable: "empty" });
						const points = toPointRows({ id: metric.id, key: metric.key, groupBy }, rows);
						const written = await io.insert(LOG_METRIC_POINTS_TABLE, points);
						if (written === "missing") throw new Error("missing_table");
						await deps.finish(metric.id, { computedUntil: window.until });
						summary.computed++;
						summary.points += points.length;
					} catch (err) {
						summary.failed++;
						await deps.finish(metric.id, { error: failureCode(err) }).catch(() => undefined);
					}
				}
			} catch {
				summary.failed += list.length;
			} finally {
				clearTimeout(timer);
			}
		}
		return summary;
	} finally {
		running = false;
	}
}
