import { HOUR_SECONDS, hourCovered, type TargetCoverage } from "@/lib/platform/telemetry/trace-rollups/coverage";
import { finiteFloat } from "@/lib/platform/telemetry/trace-rollups/schema";
import { RELEASE_ROLLUP_COST_KEY } from "@/lib/platform/telemetry/trace-rollups/release-rollup";
import { AI_CALL_WHERE, COST_KEY_SQL, IS_ERROR_SQL, MAX_APPS, MAX_RELEASES, QueryParams, RELEASE_LOOKBACK_HOURS, RELEASE_SQL, type Sql } from "./sql";

// SHIELD: release tracking from the release rollup.
//
// The apps list and an app's release list read 30 days of otel_traces, and
// on a busy tenant that does not finish inside the read cap. The release
// rollup (telemetry/trace-rollups/release-rollup.ts) keeps, per hour,
// application and release, the AI calls (the same AI_CALL_WHERE), errors,
// cost, first and last span and the commit, so the same rows come from it:
// every whole hour it holds completely is read from it, and every other
// stretch — the partial hours at either edge, and any hour it does not hold
// — from otel_traces with the raw read's own WHERE.
//
// Raw is never read for more than RELEASE_RAW_LIMIT_HOURS: when the rollup
// holds too little of the 30 days (just after its view was made, before the
// backfill has rebuilt the past), the window shrinks to the last seven days.
// Without the rollup at all the caller reads seven days of otel_traces with
// the plain queries in sql.ts.

export const RELEASE_RAW_LIMIT_HOURS = 7 * 24;
const HOUR_MS = HOUR_SECONDS * 1000;

export type ReleaseSegment = { source: "raw" | "hourly"; start: number; end: number };

/**
 * The window cut into parts, in epoch ms: whole hours the rollup holds are
 * "hourly", everything else "raw". Adjacent parts of a kind are merged.
 */
export function planReleaseSegments(startMs: number, endMs: number, hourly: TargetCoverage): ReleaseSegment[] {
	if (endMs <= startMs) return [];
	const firstHour = Math.ceil(startMs / HOUR_MS) * HOUR_MS;
	const lastHour = Math.floor(endMs / HOUR_MS) * HOUR_MS;
	const parts: ReleaseSegment[] = [];
	const push = (source: ReleaseSegment["source"], start: number, end: number) => {
		if (end <= start) return;
		const last = parts[parts.length - 1];
		if (last && last.source === source && last.end === start) last.end = end;
		else parts.push({ source, start, end });
	};
	if (lastHour <= firstHour) {
		push("raw", startMs, endMs);
		return parts;
	}
	push("raw", startMs, firstHour);
	for (let hour = firstHour; hour < lastHour; hour += HOUR_MS) {
		push(hourCovered(hourly, hour / 1000) ? "hourly" : "raw", hour, hour + HOUR_MS);
	}
	push("raw", lastHour, endMs);
	return parts;
}

export const rawHours = (segments: ReleaseSegment[]) => segments.filter((s) => s.source === "raw").reduce((n, s) => n + (s.end - s.start), 0) / HOUR_MS;

/**
 * The parts to read: the full look-back when the rollup holds enough of it,
 * else the last seven days (whose raw part is at most seven days by
 * construction). Null when not one hour of either comes from the rollup:
 * then the caller's plain raw read is the same thing, and simpler.
 */
export function chooseReleaseSegments(nowMs: number, hourly: TargetCoverage): { segments: ReleaseSegment[]; hours: number } | null {
	for (const hours of [RELEASE_LOOKBACK_HOURS, RELEASE_RAW_LIMIT_HOURS]) {
		const segments = planReleaseSegments(nowMs - hours * HOUR_MS, nowMs, hourly);
		if (rawHours(segments) <= RELEASE_RAW_LIMIT_HOURS) {
			return segments.some((s) => s.source === "hourly") ? { segments, hours } : null;
		}
	}
	return null;
}

/** Whether the rollup's cost measure is the cost the release reads sum (the trace mapping can point elsewhere). */
export function rollupCostMatches(): boolean {
	return COST_KEY_SQL() === `SpanAttributes['${RELEASE_ROLLUP_COST_KEY}']`;
}

/** otel_traces and the release rollup beside it. */
export type ReleaseTables = { traces: string; release: string };

function rawTime(params: QueryParams, s: ReleaseSegment): string {
	return `Timestamp >= fromUnixTimestamp64Milli(${params.add("Int64", s.start)}) AND Timestamp < fromUnixTimestamp64Milli(${params.add("Int64", s.end)})`;
}
function hourTime(params: QueryParams, s: ReleaseSegment): string {
	return `hour >= toDateTime(${params.add("Int64", Math.floor(s.start / 1000))}, 'UTC') AND hour < toDateTime(${params.add("Int64", Math.floor(s.end / 1000))}, 'UTC')`;
}

/** Applications with AI calls over the parts, most calls first, with how many releases each reported (appsQuery's rows). */
export function appsRollupQuery(tables: ReleaseTables, segments: ReleaseSegment[]): Sql {
	const params = new QueryParams();
	const parts = segments.map((s) =>
		s.source === "raw"
			? `SELECT ServiceName AS app, ${RELEASE_SQL} AS release, count() AS calls FROM ${tables.traces} WHERE ${rawTime(params, s)} AND ServiceName != '' AND ${AI_CALL_WHERE} GROUP BY app, release`
			: `SELECT ServiceName AS app, toString(release) AS release, sum(calls) AS calls FROM ${tables.release} WHERE ${hourTime(params, s)} AND ServiceName != '' GROUP BY app, release`
	);
	const sql = `SELECT app, sum(calls) AS calls, uniqExactIf(release, release != '') AS releases
FROM (
${parts.join("\nUNION ALL\n")}
)
GROUP BY app
ORDER BY calls DESC
LIMIT ${MAX_APPS}`;
	return { sql, params: params.values };
}

/** One application's releases over the parts, newest first (releasesQuery's rows, with times as epoch ms). */
export function releasesRollupQuery(tables: ReleaseTables, app: string, segments: ReleaseSegment[]): Sql {
	const params = new QueryParams();
	const appParam = params.add("String", app);
	const cost = finiteFloat(COST_KEY_SQL());
	const parts = segments.map((s) =>
		s.source === "raw"
			? `SELECT ${RELEASE_SQL} AS release, toUInt64(toUnixTimestamp64Milli(min(Timestamp))) AS first_ms, toUInt64(toUnixTimestamp64Milli(max(Timestamp))) AS last_ms, count() AS calls, countIf(${IS_ERROR_SQL}) AS errors, max(ResourceAttributes['vcs.ref.head.revision']) AS revision, sum(${cost}) AS cost FROM ${tables.traces} WHERE ServiceName = ${appParam} AND ${rawTime(params, s)} AND ${AI_CALL_WHERE} GROUP BY release`
			: `SELECT toString(release) AS release, toUInt64(toUnixTimestamp64Milli(min(first_seen))) AS first_ms, toUInt64(toUnixTimestamp64Milli(max(last_seen))) AS last_ms, sum(calls) AS calls, sum(errors) AS errors, max(revision) AS revision, sum(cost) AS cost FROM ${tables.release} WHERE ServiceName = ${appParam} AND ${hourTime(params, s)} GROUP BY release`
	);
	const sql = `SELECT release, min(first_ms) AS first_ms, max(last_ms) AS last_ms, sum(calls) AS calls, sum(errors) AS errors, max(revision) AS revision, sum(cost) AS cost
FROM (
${parts.join("\nUNION ALL\n")}
)
GROUP BY release
HAVING release != ''
ORDER BY first_ms DESC
LIMIT ${MAX_RELEASES}`;
	return { sql, params: params.values };
}
