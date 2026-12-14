// SHIELD: shared filter bar — the one URL encoding of the filter and the time
// range, shared by Logs, Traces/Spans and Metrics. The time range keeps the
// parameters every list already reads (`tr`, and `ts`/`te` for a custom
// range); the clauses are `fq`, a compact JSON list of
// [scope, key, op, ...values]. The same state is kept for the tab
// (sessionStorage) so moving to another list carries it there.

import { FILTER_OPS, FILTER_SCOPES, parseFilterClauses, type FilterClause, type FilterSignal } from "./model";

export const FILTER_QUERY_PARAM = "fq";
export const TIME_RANGE_TYPES = ["24H", "7D", "1M", "3M", "CUSTOM"] as const;
export type QueryTimeType = (typeof TIME_RANGE_TYPES)[number];
export type QueryTime = { type: QueryTimeType; start?: string; end?: string };

/** The shared state: the clauses and the time range. */
export type QueryState = { clauses: FilterClause[]; time: QueryTime | null };

/**
 * The query object a page hands to actions built on it ("Create alert rule",
 * "Add to dashboard"): the shared state plus the signal it was read on.
 */
export type SharedQuery = QueryState & { signal: FilterSignal };

/** Most characters `fq` may carry; longer is ignored, not parsed. */
export const MAX_FILTER_PARAM = 8192;
const SESSION_KEY = "shield360.query-state.v1";

const SCOPE_CODES = FILTER_SCOPES as readonly string[];
const OP_CODES = FILTER_OPS as readonly string[];

export function encodeClauses(clauses: readonly FilterClause[]): string {
	return JSON.stringify(clauses.map((c) => [c.scope, c.key, c.op, ...c.values]));
}

/** Clauses from `fq`; anything malformed gives none (the link is not trusted). */
export function decodeClauses(raw: string | null | undefined): FilterClause[] {
	if (!raw || raw.length > MAX_FILTER_PARAM) return [];
	let list: unknown;
	try {
		list = JSON.parse(raw);
	} catch {
		return [];
	}
	if (!Array.isArray(list)) return [];
	const clauses = list.map((entry) => {
		if (!Array.isArray(entry) || entry.length < 3) return null;
		const [scope, key, op, ...values] = entry;
		if (!SCOPE_CODES.includes(scope) || !OP_CODES.includes(op)) return null;
		return { scope, key, op, values };
	});
	if (clauses.some((c) => c === null)) return [];
	const parsed = parseFilterClauses(clauses);
	return parsed.ok ? parsed.clauses : [];
}

function validIso(value: string | null): string | null {
	if (!value) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

export function decodeTime(params: URLSearchParams): QueryTime | null {
	const type = params.get("tr");
	if (!type || !(TIME_RANGE_TYPES as readonly string[]).includes(type)) return null;
	if (type !== "CUSTOM") return { type: type as QueryTimeType };
	const start = validIso(params.get("ts"));
	const end = validIso(params.get("te"));
	if (!start || !end || start >= end) return null;
	return { type: "CUSTOM", start, end };
}

/** Read the shared state from a URL's parameters. */
export function decodeQueryState(params: URLSearchParams): QueryState {
	return { clauses: decodeClauses(params.get(FILTER_QUERY_PARAM)), time: decodeTime(params) };
}

/** Write the shared state into URL parameters (in place); other parameters are kept. */
export function encodeQueryState(state: QueryState, params: URLSearchParams): URLSearchParams {
	if (state.clauses.length) params.set(FILTER_QUERY_PARAM, encodeClauses(state.clauses));
	else params.delete(FILTER_QUERY_PARAM);
	if (state.time) {
		params.set("tr", state.time.type);
		if (state.time.type === "CUSTOM" && state.time.start && state.time.end) {
			params.set("ts", state.time.start);
			params.set("te", state.time.end);
		} else {
			params.delete("ts");
			params.delete("te");
		}
	}
	return params;
}

/** A link to another list that carries the shared state there. */
export function hrefWithQueryState(href: string, state: QueryState): string {
	const [path, query = ""] = href.split("?");
	const params = encodeQueryState(state, new URLSearchParams(query));
	const qs = params.toString();
	return qs ? `${path}?${qs}` : path;
}

/** The time range in the store's shape (dates kept as ISO strings). */
export function timeFromStore(timeLimit: { type?: string; start?: Date | string; end?: Date | string } | undefined): QueryTime | null {
	if (!timeLimit?.type || !(TIME_RANGE_TYPES as readonly string[]).includes(timeLimit.type)) return null;
	if (timeLimit.type !== "CUSTOM") return { type: timeLimit.type as QueryTimeType };
	const start = timeLimit.start ? new Date(timeLimit.start) : null;
	const end = timeLimit.end ? new Date(timeLimit.end) : null;
	if (!start || !end || Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) return null;
	return { type: "CUSTOM", start: start.toISOString(), end: end.toISOString() };
}

/** Remember the state for this tab, so the next list opened starts from it. */
export function rememberQueryState(state: QueryState): void {
	try {
		window.sessionStorage.setItem(SESSION_KEY, JSON.stringify({ fq: encodeClauses(state.clauses), time: state.time }));
	} catch {
		// Storage can be unavailable (private windows); the URL still carries it.
	}
}

/** The state remembered for this tab, checked as strictly as a URL. */
export function recallQueryState(): QueryState | null {
	try {
		const raw = window.sessionStorage.getItem(SESSION_KEY);
		if (!raw || raw.length > MAX_FILTER_PARAM * 2) return null;
		const saved = JSON.parse(raw) as { fq?: unknown; time?: { type?: unknown; start?: unknown; end?: unknown } | null };
		const params = new URLSearchParams();
		if (saved.time && typeof saved.time.type === "string") {
			params.set("tr", saved.time.type);
			if (typeof saved.time.start === "string") params.set("ts", saved.time.start);
			if (typeof saved.time.end === "string") params.set("te", saved.time.end);
		}
		return { clauses: decodeClauses(typeof saved.fq === "string" ? saved.fq : null), time: decodeTime(params) };
	} catch {
		return null;
	}
}
