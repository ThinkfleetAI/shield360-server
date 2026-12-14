// SHIELD: code cost — what each costly code pattern cost at runtime. A
// finding (file and line from `shield360 scan`) is matched to the spans whose
// call site is that file and line (code.file.path / code.line.number, which
// the SDKs stamp on model calls and on database, HTTP, RPC and messaging
// client calls), and priced:
//
//   model calls   the AI cost those spans recorded (gen_ai.usage.cost): exact
//   other calls   their time × the app's compute cost per second of request
//                 time (Costs → Compute): an estimate
//
// Paths are matched without extension and leading build folders, so
// src/orders/list.ts matches dist/orders/list.js, and lines within a few of
// each other match, since the scanned commit and the running build drift.

import { Params, type Window } from "@/lib/infrastructure/sql";
import { CODE_FILE_EXPR, CODE_LINE_EXPR, COST_EXPR } from "./sql";

export type LocationRow = { app: string; file: string; line: number; calls: number; durationNs: number; aiCost: number };

export type PatternRuntime = {
	/** The service whose spans matched. */
	app: string;
	/** The line the spans report (may differ a little from the scanned one). */
	line: number;
	calls: number;
	seconds: number;
	aiCost: number;
	computeCost: number;
	cost: number;
	monthly: number;
};

/** Lines apart a span's call site and a finding may be and still match. */
export const LINE_TOLERANCE = 3;
export const MAX_LOCATION_ROWS = 20_000;
/** The window the runtime is read over: the last seven days. */
export const RUNTIME_WINDOW_MS = 7 * 86_400_000;
const HOURS_PER_MONTH = 730;

const BUILD_DIRS = /^(?:\.\/)?(?:(?:dist|build|out|lib|src|app|\.next\/server|target)\/)+/;
const EXTENSION = /\.(?:[cm]?[jt]sx?|py)$/;

/** A path as it is compared: posix, no extension, no leading build or source folders, lower case. */
export function pathKey(path: string): string {
	return path.replace(/\\/g, "/").replace(EXTENSION, "").replace(BUILD_DIRS, "").toLowerCase();
}

/** Two keys name the same file when one ends with the other on a folder boundary. */
export function samePath(a: string, b: string): boolean {
	if (!a || !b) return false;
	if (a === b) return true;
	const [long, short] = a.length >= b.length ? [a, b] : [b, a];
	return long.endsWith(`/${short}`);
}

/** The last folder segment of a key: what the rows are indexed by, so each finding looks at its own file's rows only. */
const baseOf = (key: string) => key.slice(key.lastIndexOf("/") + 1);

export type LocationIndex = Map<string, (LocationRow & { key: string })[]>;

/** Rows by file name, each with its compared key. */
export function indexLocations(rows: LocationRow[]): LocationIndex {
	const index: LocationIndex = new Map();
	for (const row of rows) {
		const key = pathKey(row.file);
		const base = baseOf(key);
		const list = index.get(base);
		if (list) list.push({ ...row, key });
		else index.set(base, [{ ...row, key }]);
	}
	return index;
}

/** Spans with a call site, grouped by service, file and line, over the window. */
export function buildLocationQuery(window: Window): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const sql = [
		`SELECT ServiceName AS app, ${CODE_FILE_EXPR} AS file, ${CODE_LINE_EXPR} AS line,`,
		`  count() AS calls, sum(Duration) AS durationNs, sum(${COST_EXPR}) AS aiCost`,
		`FROM otel_traces`,
		`WHERE ${[
			`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", window.since.getTime())})`,
			`Timestamp < fromUnixTimestamp64Milli(${p.add("Int64", window.until.getTime())})`,
			`notEmpty(${CODE_FILE_EXPR})`,
			`${CODE_LINE_EXPR} > 0`,
		].join(" AND ")}`,
		`GROUP BY app, file, line`,
		`ORDER BY durationNs DESC`,
		`LIMIT ${MAX_LOCATION_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/**
 * The runtime of one finding: the spans in the same file within
 * LINE_TOLERANCE lines, preferring the finding's own app, then the nearest
 * line. Null when no span matched.
 */
export function runtimeOf(
	finding: { app: string; file: string; line: number | null },
	index: LocationIndex,
	perSecond: Map<string, number>,
	hours: number
): PatternRuntime | null {
	if (!finding.line) return null;
	const key = pathKey(finding.file);
	const near = (index.get(baseOf(key)) ?? []).filter((r) => Math.abs(r.line - finding.line!) <= LINE_TOLERANCE && samePath(r.key, key));
	if (!near.length) return null;
	const ownApp = near.filter((r) => r.app === finding.app);
	const pool = ownApp.length ? ownApp : near;
	const best = Math.min(...pool.map((r) => Math.abs(r.line - finding.line!)));
	// Every span at the nearest line, in every service that has one there.
	const hit = pool.filter((r) => Math.abs(r.line - finding.line!) === best);
	const calls = hit.reduce((s, r) => s + r.calls, 0);
	const seconds = hit.reduce((s, r) => s + r.durationNs, 0) / 1e9;
	const aiCost = hit.reduce((s, r) => s + r.aiCost, 0);
	const computeCost = hit.reduce((s, r) => s + (r.durationNs / 1e9) * (perSecond.get(r.app) ?? 0), 0);
	const cost = aiCost + computeCost;
	const round = (v: number) => Math.round(v * 100) / 100;
	return {
		app: hit[0].app,
		line: hit[0].line,
		calls,
		seconds: Math.round(seconds * 10) / 10,
		aiCost: round(aiCost),
		computeCost: round(computeCost),
		cost: round(cost),
		monthly: hours > 0 ? round((cost * HOURS_PER_MONTH) / hours) : 0,
	};
}
