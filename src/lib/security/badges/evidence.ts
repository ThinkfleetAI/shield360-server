import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { SHIELD360_EVALUATION_TABLE_NAME } from "@/lib/platform/evaluation/table-details";
import { PROMPT_INJECTION_LABEL, PROMPT_INJECTION_TYPE_ID } from "@/lib/platform/evaluation/prompt-injection";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { GUARD_APP_SQL, INJECTION_APP_SQL, isValidAppName } from "@/lib/security/app-identity";
import { ACTIVITY_WINDOW_MS, REPORTING_WINDOW_MS } from "./model";

// SHIELD: "Secured by Shield360" badge — the evidence each check reads.
//
//   reporting  a span from the app (its service.name) in the last 24 hours
//   guard      a guard heartbeat from the app's SDK in the last 24 hours
//              with at least one guard kind in warn or block, or a guard
//              decision for the app in warn or block mode (warned, redacted,
//              blocked) in the last 7 days
//   injection  a heartbeat in the last 24 hours with prompt-injection checks
//              on, a prompt-injection detection for the app in the last 7
//              days (guard check API, SDK), or a prompt-injection evaluation
//              of one of its spans (in-flight or scheduled)
//
// The app name is always a bound parameter; collector tables carry the
// tenant's predicate, the trace and evaluation tables are read on the
// tenant's own connection. Each answers the latest time seen, or null.

const GUARD_ACTING = "('warn', 'warned', 'warned-sent', 'redact', 'redacted', 'block', 'blocked', 'deny')";
const INJECTION_EVALUATION_NAMES = `['${PROMPT_INJECTION_LABEL}', '${PROMPT_INJECTION_TYPE_ID}', '${PROMPT_INJECTION_LABEL} evaluation context', '${PROMPT_INJECTION_TYPE_ID} evaluation context']`;

/** The queries, built without running them, so their shape is tested on its own. */
export function evidenceQueries(tenantId: string, since: { reporting: Date; activity: Date }) {
	const t = tenantPredicate(tenantId);
	return {
		reporting: `SELECT count() AS n, max(Timestamp) AS last FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(since.reporting)} AND ServiceName = {app:String}`,
		guard: `SELECT count() AS n, max(occurred_at) AS last FROM ${COLLECTOR_TABLES.guardEvents} FINAL
			WHERE ${t} AND occurred_at >= ${ch(since.activity)} AND ${GUARD_APP_SQL} = {app:String} AND action IN ${GUARD_ACTING}`,
		guardHeartbeat: `SELECT count() AS n, max(seen_at) AS last FROM ${COLLECTOR_TABLES.guardHeartbeats}
			WHERE ${t} AND seen_at >= ${ch(since.reporting)} AND app = {app:String} AND enforcing = 1`,
		injectionHeartbeat: `SELECT count() AS n, max(seen_at) AS last FROM ${COLLECTOR_TABLES.guardHeartbeats}
			WHERE ${t} AND seen_at >= ${ch(since.reporting)} AND app = {app:String} AND injection = 1`,
		injectionDetections: `SELECT count() AS n, max(occurred_at) AS last FROM ${COLLECTOR_TABLES.injectionEvents} FINAL
			WHERE ${t} AND occurred_at >= ${ch(since.activity)} AND ${INJECTION_APP_SQL} = {app:String}`,
		injectionEvaluations: `SELECT count() AS n, max(created_at) AS last FROM ${SHIELD360_EVALUATION_TABLE_NAME}
			WHERE created_at >= ${ch(since.activity)} AND meta['service.name'] = {app:String}
			AND hasAny(evaluationData.evaluation, ${INJECTION_EVALUATION_NAMES})`,
	};
}

type Row = { n?: unknown; last?: unknown };

/** A ClickHouse time (UTC, "2026-10-29 12:00:00[.123]") as a Date, or null. */
export function clickHouseTime(value: unknown): Date | null {
	if (typeof value !== "string" || !value) return null;
	const date = new Date(`${value.replace(" ", "T")}${/[zZ]|[+-]\d\d:?\d\d$/.test(value) ? "" : "Z"}`);
	return Number.isNaN(date.getTime()) || date.getTime() <= 0 ? null : date;
}

const latest = (rows: Row[]): Date | null => {
	const row = rows[0];
	if (!row || !(Number(row.n) > 0)) return null;
	return clickHouseTime(row.last);
};

async function readShared(query: string, tenantId: string, app: string): Promise<Row[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: { app } }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err.slice(0, 200) : "ClickHouse query failed");
	return (data || []) as Row[];
}

async function readOwn(query: string, tenantId: string, app: string): Promise<Row[]> {
	const { data, err } = await connectorDataCollector({ query, query_params: { app } }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err.slice(0, 200) : "ClickHouse query failed");
	return (data || []) as Row[];
}

/** A table that does not exist yet means no evidence, not an outage. */
const orNone = async (read: Promise<Row[]>): Promise<Row[]> => {
	try {
		return await read;
	} catch (err) {
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(err instanceof Error ? err.message : String(err))) return [];
		throw err;
	}
};

/** The latest of the times given, or null. */
const newest = (...times: (Date | null)[]): Date | null => {
	const seen = times.filter((d): d is Date => !!d);
	return seen.length ? new Date(Math.max(...seen.map((d) => d.getTime()))) : null;
};

export type Evidence = {
	lastSpan(tenantId: string, app: string, now: Date): Promise<Date | null>;
	lastGuardDecision(tenantId: string, app: string, now: Date): Promise<Date | null>;
	lastInjectionCheck(tenantId: string, app: string, now: Date): Promise<Date | null>;
};

const windows = (now: Date) => ({
	reporting: new Date(now.getTime() - REPORTING_WINDOW_MS),
	activity: new Date(now.getTime() - ACTIVITY_WINDOW_MS),
});

function checkedApp(app: string) {
	if (!isValidAppName(app)) throw new Error("Badge evidence was asked for without a valid app.");
}

export const liveEvidence: Evidence = {
	async lastSpan(tenantId, app, now) {
		checkedApp(app);
		return latest(await orNone(readOwn(evidenceQueries(tenantId, windows(now)).reporting, tenantId, app)));
	},
	async lastGuardDecision(tenantId, app, now) {
		checkedApp(app);
		const q = evidenceQueries(tenantId, windows(now));
		const [decisions, heartbeats] = await Promise.all([orNone(readShared(q.guard, tenantId, app)), orNone(readShared(q.guardHeartbeat, tenantId, app))]);
		return newest(latest(decisions), latest(heartbeats));
	},
	async lastInjectionCheck(tenantId, app, now) {
		checkedApp(app);
		const q = evidenceQueries(tenantId, windows(now));
		const [detections, evaluations, heartbeats] = await Promise.all([
			orNone(readShared(q.injectionDetections, tenantId, app)),
			orNone(readOwn(q.injectionEvaluations, tenantId, app)),
			orNone(readShared(q.injectionHeartbeat, tenantId, app)),
		]);
		return newest(latest(detections), latest(evaluations), latest(heartbeats));
	},
};
