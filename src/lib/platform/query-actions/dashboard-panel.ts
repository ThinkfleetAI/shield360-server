// SHIELD: query actions — "Add to dashboard". A panel showing the current
// query as a count over time, added to an existing dashboard or a new one.
// Client-safe: the dialog builds its request with it, and the route checks
// the request with the same parser before anything is saved.
//
// The panel's query is built here from validated clauses, never from text:
// a structured query (signal, the clauses, a count) that the dashboard runs
// through the telemetry adapter, which compiles the clauses with the lists'
// own compiler (bound parameters). The dashboard's own time range and
// environment apply when it runs.

import { MAX_FILTER_CLAUSES, parseFilterClauses, type FilterClause } from "@/lib/platform/filter-query/model";
import { isQueryActionSignal, type QueryActionSignal } from "./alert-draft";

export const PANEL_TITLE_MAX = 120;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f\u2028\u2029]/;
/** Quotes and backslashes are escaped by the dashboard store, which would change what a clause matches. */
const STORE_UNSAFE = /['"\\]/;

/** The panel's chart: a line over the time buckets, the count on the y axis. */
export const PANEL_WIDGET_TYPE = "LINE_CHART";
const PANEL_COLOR = "#F36C06";

export type PanelBoard = { kind: "existing"; id: string } | { kind: "new"; title: string };
export type PanelRequest = { signal: QueryActionSignal; clauses: FilterClause[]; title: string; board: PanelBoard };
export type PanelParseError = "body" | "signal" | "clauses" | "clause_value" | "title" | "board";
export type PanelParseResult = { ok: true; value: PanelRequest } | { ok: false; error: PanelParseError };

function cleanTitle(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const title = raw.trim();
	if (!title || title.length > PANEL_TITLE_MAX || CONTROL.test(title)) return null;
	return title;
}

/** A panel request from an untrusted body. Nothing is repaired; any fault refuses the whole request. */
export function parsePanelRequest(raw: unknown): PanelParseResult {
	if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ok: false, error: "body" };
	const body = raw as Record<string, unknown>;
	if (!isQueryActionSignal(body.signal)) return { ok: false, error: "signal" };
	const parsed = parseFilterClauses(body.clauses);
	if (!parsed.ok || parsed.clauses.length > MAX_FILTER_CLAUSES) return { ok: false, error: "clauses" };
	if (parsed.clauses.some((c) => c.values.some((v) => STORE_UNSAFE.test(v)))) return { ok: false, error: "clause_value" };
	const title = cleanTitle(body.title);
	if (!title) return { ok: false, error: "title" };
	const board = body.board as Record<string, unknown> | undefined;
	if (!board || typeof board !== "object" || Array.isArray(board)) return { ok: false, error: "board" };
	if (board.kind === "existing") {
		if (typeof board.id !== "string" || !UUID.test(board.id)) return { ok: false, error: "board" };
		return { ok: true, value: { signal: body.signal, clauses: parsed.clauses, title, board: { kind: "existing", id: board.id } } };
	}
	if (board.kind === "new") {
		const boardTitle = cleanTitle(board.title);
		if (!boardTitle) return { ok: false, error: "board" };
		return { ok: true, value: { signal: body.signal, clauses: parsed.clauses, title, board: { kind: "new", title: boardTitle } } };
	}
	return { ok: false, error: "board" };
}

/** The widget record for a panel: built from the clauses alone. */
export function buildQueryPanelWidget(id: string, signal: QueryActionSignal, clauses: FilterClause[], title: string, description: string) {
	const now = new Date().toISOString();
	return {
		id,
		title,
		description,
		type: PANEL_WIDGET_TYPE,
		properties: { color: PANEL_COLOR, xAxis: "label", yAxis: "count", showLegend: false },
		config: {
			signal,
			structuredQuery: {
				mode: "timeseries" as const,
				query: { signal, filterClauses: clauses.map((c) => ({ scope: c.scope, key: c.key, op: c.op, values: [...c.values] })), aggregations: [{ fn: "count", as: "count" }] },
			},
		},
		createdAt: now,
		updatedAt: now,
	};
}

/** Where a new panel goes on a board: below everything already there, half the width. */
export function nextPanelPosition(existing: readonly { y?: unknown; h?: unknown }[]) {
	let bottom = 0;
	for (const p of existing) {
		const y = Number(p.y);
		const h = Number(p.h);
		if (Number.isFinite(y) && Number.isFinite(h)) bottom = Math.max(bottom, y + h);
	}
	return { x: 0, y: bottom, w: 2, h: 2 };
}
