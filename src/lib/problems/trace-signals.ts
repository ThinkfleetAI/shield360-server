import { Params } from "@/lib/infrastructure/sql";
import type { MapNode } from "@/lib/apm/shared";
import { nodeId } from "@/lib/apm/shared";
import { PROBLEM_LIMITS, type ProblemSignal } from "@/lib/problems/shared";

// SHIELD: problems — the signals read from traces, only for a project that
// already has another signal (an alert, a finding, a monitor down), so a quiet
// project costs no trace read.
//
//   error_jump         a service whose error rate in the last JUMP_WINDOW_MS is
//                      at least errorJumpMinRate and errorJumpFactor times its
//                      rate in the hour before; it starts at the first minute
//                      over that bar. One query per minute and service
//                      (requests only, the table's sort key leads with time),
//                      bounded to the window and LIMITed.
//   dependency_errors  a database, host, AI provider or MCP server whose calls
//                      failed at dependencyMinRate or more on the map. It has
//                      no baseline, so it supports a fault and never opens one
//                      on its own (group.ts).

export const JUMP_WINDOW_MS = 15 * 60_000;
export const BASELINE_WINDOW_MS = 60 * 60_000;
export const MAX_JUMP_ROWS = 3_000;
export const MAX_BASELINE_ROWS = 200;

const REQUEST = "(SpanKind IN ('Server', 'SPAN_KIND_SERVER') OR ParentSpanId = '')";
const ERROR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";

const between = (p: Params, since: number, until: number) =>
	`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", since)}) AND Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", until)})`;

/** Requests and errors per service and minute over the last JUMP_WINDOW_MS. */
export function buildMinuteErrorsQuery(table: string, now: number): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const sql = [
		`SELECT ServiceName AS service, toUnixTimestamp(toStartOfMinute(Timestamp)) * 1000 AS at, count() AS requests, countIf(${ERROR}) AS errors`,
		`FROM ${table}`,
		`WHERE ${between(p, now - JUMP_WINDOW_MS, now)} AND ${REQUEST} AND ServiceName != ''`,
		`GROUP BY service, at`,
		`ORDER BY service, at`,
		`LIMIT ${MAX_JUMP_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Requests and errors per service in the hour before the jump window. */
export function buildBaselineQuery(table: string, now: number): { sql: string; params: Record<string, unknown> } {
	const p = new Params();
	const until = now - JUMP_WINDOW_MS;
	const sql = [
		`SELECT ServiceName AS service, count() AS requests, countIf(${ERROR}) AS errors`,
		`FROM ${table}`,
		`WHERE ${between(p, until - BASELINE_WINDOW_MS, until)} AND ${REQUEST} AND ServiceName != ''`,
		`GROUP BY service`,
		`ORDER BY requests DESC`,
		`LIMIT ${MAX_BASELINE_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

export type MinuteRow = { service: string; at: number; requests: number; errors: number };
export type BaselineRow = { service: string; requests: number; errors: number };

/** Services whose error rate jumped, each starting at its first minute over the bar. */
export function errorJumps(minutes: MinuteRow[], baseline: BaselineRow[]): ProblemSignal[] {
	const base = new Map(baseline.map((b) => [b.service, b.requests ? b.errors / b.requests : 0]));
	const byService = new Map<string, MinuteRow[]>();
	for (const r of minutes) (byService.get(r.service) ?? byService.set(r.service, []).get(r.service)!).push(r);
	const out: ProblemSignal[] = [];
	for (const [service, rows] of [...byService.entries()].sort(([a], [b]) => (a < b ? -1 : 1))) {
		const requests = rows.reduce((n, r) => n + r.requests, 0);
		const errors = rows.reduce((n, r) => n + r.errors, 0);
		if (requests < PROBLEM_LIMITS.errorJumpMinRequests) continue;
		const rate = errors / requests;
		const before = base.get(service) ?? 0;
		const bar = Math.max(PROBLEM_LIMITS.errorJumpMinRate, before * PROBLEM_LIMITS.errorJumpFactor);
		if (rate < bar) continue;
		const bad = rows.filter((r) => r.requests > 0 && r.errors / r.requests >= bar).sort((a, b) => a.at - b.at);
		if (!bad.length) continue;
		out.push({
			type: "error_jump",
			sourceId: service,
			node: nodeId("service", service),
			severity: rate >= 0.25 ? "critical" : "warning",
			title: service,
			startedAt: bad[0].at,
			lastAt: bad[bad.length - 1].at + 60_000,
			value: rate,
		});
	}
	return out;
}

/** Dependencies on the map failing often enough to support a fault. */
export function dependencyErrors(nodes: MapNode[], windowStart: number, now: number): ProblemSignal[] {
	return nodes
		.filter((n) => n.kind !== "service" && (n.requests ?? 0) >= PROBLEM_LIMITS.dependencyMinCalls && (n.errorRate ?? 0) >= PROBLEM_LIMITS.dependencyMinRate)
		.sort((a, b) => (a.id < b.id ? -1 : 1))
		.map((n) => ({
			type: "dependency_errors" as const,
			sourceId: n.id,
			node: n.id,
			severity: (n.errorRate ?? 0) >= 0.25 ? ("critical" as const) : ("warning" as const),
			title: n.label,
			startedAt: windowStart,
			lastAt: now,
			value: n.errorRate ?? 0,
		}));
}
