import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { ch, num } from "@/lib/platform/collector/queries";
import { TENANT_COLUMN, isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { appNameOf } from "@/lib/security/app-identity";
import type { GuardReachRow, GuardReport } from "./guard-reach";

// SHIELD: virtual patching — CVE function guards, where reachability is kept:
// beside the components it rides with, in the tenant's ClickHouse
// (shield360_rasp_guard_reach, created by create-rasp-guard-reach-migration).
// One row per app, guard and report; the tenant comes from the API key that
// sent it, never from the body, and every read carries the tenant's
// predicate (refused without it). Counts and flags only: no input, no route.

export const GUARD_REACH_TABLE = "shield360_rasp_guard_reach";
/** Days a report is kept. */
export const GUARD_REACH_RETENTION_DAYS = 30;
/** How far back a read looks: a week of daily reports. */
export const GUARD_REACH_LOOKBACK_DAYS = 7;
export const MAX_REACH_ROWS = 20_000;

export function createGuardReachTableQuery(): string {
	return `
	CREATE TABLE IF NOT EXISTS ${GUARD_REACH_TABLE} (
		${TENANT_COLUMN} LowCardinality(String),
		app LowCardinality(String),
		guard_id String,
		wrapped UInt8,
		version String,
		calls UInt64,
		input_calls UInt64,
		first_call_at Nullable(DateTime64(3, 'UTC')),
		reported_at DateTime64(3, 'UTC')
	)
	ENGINE = MergeTree
	PARTITION BY toYYYYMM(reported_at)
	ORDER BY (${TENANT_COLUMN}, app, guard_id, reported_at)
	TTL toDateTime(reported_at) + INTERVAL ${GUARD_REACH_RETENTION_DAYS} DAY`;
}

const chTime = (iso: string) => iso.slice(0, 23).replace("T", " ");

/** The rows one report writes (the tenant last, from the caller). */
export function guardReachRows(tenantId: string, app: string, guards: GuardReport[], now: Date): Record<string, string | number | null>[] {
	const name = appNameOf(app);
	if (!isValidTenantId(tenantId) || !name) return [];
	const at = chTime(now.toISOString());
	return guards.map((g) => ({
		app: name,
		guard_id: g.id,
		wrapped: g.wrapped ? 1 : 0,
		version: g.version ?? "",
		calls: g.calls,
		input_calls: g.inputCalls,
		first_call_at: g.firstCallAt ? chTime(g.firstCallAt) : null,
		reported_at: at,
		[TENANT_COLUMN]: tenantId,
	}));
}

/** Writes one app's guard report. Throws when the insert fails (the caller logs it; the components are written apart). */
export async function writeGuardReach(tenantId: string, app: string, guards: GuardReport[], now = new Date()): Promise<number> {
	const values = guardReachRows(tenantId, app, guards, now);
	if (!values.length) return 0;
	const { err } = await connectorDataCollector({ table: GUARD_REACH_TABLE, values, format: "JSONEachRow", clickhouse_settings: { async_insert: 1, wait_for_async_insert: 1 } }, "insert", tenantId);
	if (err) throw new Error(typeof err === "string" ? err.slice(0, 200) : "Guard reach insert failed");
	return values.length;
}

/** Per app and guard over the window: the strongest flags and counts, the first call and the report times. */
export function guardReachQuery(tenantId: string, now: Date): string {
	const since = new Date(now.getTime() - GUARD_REACH_LOOKBACK_DAYS * 86_400_000);
	return `SELECT app, guard_id, max(wrapped) AS wrapped, max(calls) AS calls, max(input_calls) AS input_calls,
			toString(min(first_call_at)) AS first_call_at, toString(min(reported_at)) AS first_report,
			toString(minIf(reported_at, wrapped = 1)) AS first_wrapped, toString(max(reported_at)) AS last_report
		FROM ${GUARD_REACH_TABLE}
		WHERE ${tenantPredicate(tenantId)} AND reported_at >= ${ch(since)} AND reported_at <= ${ch(now)} AND app IN {apps:Array(String)}
		GROUP BY app, guard_id ORDER BY app, guard_id LIMIT ${MAX_REACH_ROWS}`;
}

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const EPOCH = /^1970-01-01/;

/** The reachability rows for these apps; [] when nothing was reported yet (no table). Throws on a read failure. */
export async function readGuardReach(tenantId: string, apps: string[], now = new Date()): Promise<GuardReachRow[]> {
	const names = Array.from(new Set(apps.map(appNameOf).filter(Boolean))).slice(0, 500);
	if (!names.length) return [];
	const query = guardReachQuery(tenantId, now);
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: { apps: names } }, "query", tenantId);
	if (err) {
		if (isMissingTable(err)) return [];
		throw new Error("ClickHouse query failed");
	}
	return ((Array.isArray(data) ? data : []) as Record<string, unknown>[])
		.map((r) => {
			const firstWrapped = str(r.first_wrapped);
			const firstCall = str(r.first_call_at);
			return {
				app: str(r.app),
				guard: str(r.guard_id),
				wrapped: num(r.wrapped) > 0,
				calls: num(r.calls),
				inputCalls: num(r.input_calls),
				firstCallAt: firstCall && firstCall !== "\\N" && !EPOCH.test(firstCall) ? firstCall : null,
				firstReport: str(r.first_report),
				// minIf over no row is the zero time.
				firstWrapped: firstWrapped && !EPOCH.test(firstWrapped) ? firstWrapped : null,
				lastReport: str(r.last_report),
			};
		})
		.filter((r) => r.app && r.guard && r.firstReport);
}
