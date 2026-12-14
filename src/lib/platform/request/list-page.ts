// SHIELD: the Telemetry trace / exception list, read in two phases.
//
// `otel_traces` is ORDER BY (ServiceName, SpanName, toDateTime(Timestamp)) and
// ClickHouse 24.4 has no lazy materialization, so `SELECT * ... ORDER BY
// Timestamp DESC LIMIT 25` reads the wide columns (SpanAttributes,
// ResourceAttributes, Events, Links) of every row in the window before it can
// keep 25. For a month of a busy service that is gigabytes and runs past the
// 60 s cap. Here the page is chosen first from the narrow key columns, and only
// the rows on that page are read in full.
//
// The key phase scans newest-first in widening slices (1 day, 3 days, 7 days,
// then the whole window) and stops as soon as the page is full. When the order
// is newest-first, every row outside a slice is older than every row in it, so
// a slice that holds `offset + limit` rows holds exactly the page the whole
// window would give; the last step is the whole window, so the answer never
// changes, only how much is read to find it.
//
// Next pages can continue from a cursor (the last row's Timestamp and SpanId)
// instead of OFFSET, which would otherwise make ClickHouse sort and skip every
// earlier row again.

import { escapeClickHouseString, sqlInt } from "@/lib/clickhouse-escape";

export type ListCursor = {
	/** `toString(Timestamp)` of the last row on the previous page. */
	ts: string;
	spanId: string;
};

export type ListKey = {
	TraceId: string;
	SpanId: string;
	/** `toString(Timestamp)`, exact to the column's precision. */
	ts: string;
	/** `toUnixTimestamp(Timestamp)`: whole seconds, timezone-free. */
	sec: number;
};

const DAY_SECONDS = 86_400;
/** Newest-first slices, in days, tried before the whole window. */
export const LIST_SLICE_DAYS: readonly number[] = [1, 3, 7];

const CURSOR_TS = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d{1,9})?$/;
const CURSOR_SPAN_ID = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * A cursor from the request body. `null` when none was sent; `"invalid"` when
 * one was sent that is not a cursor this module issued.
 */
export function parseListCursor(raw: unknown): ListCursor | null | "invalid" {
	if (raw === undefined || raw === null || raw === "") return null;
	if (typeof raw !== "object" || Array.isArray(raw)) return "invalid";
	const { ts, spanId } = raw as Record<string, unknown>;
	if (typeof ts !== "string" || !CURSOR_TS.test(ts)) return "invalid";
	if (typeof spanId !== "string" || !CURSOR_SPAN_ID.test(spanId)) return "invalid";
	return { ts, spanId };
}

const NEWEST_FIRST = /^ORDER BY Timestamp DESC$/i;

/** Whether an ORDER BY clause is the list's default newest-first order. */
export function isNewestFirst(orderBy: string): boolean {
	return NEWEST_FIRST.test(orderBy.trim());
}

/**
 * Newest-first ties are broken by SpanId so a page boundary is a single point
 * a cursor can name. Any other order is kept as it is.
 */
export function listOrderBy(orderBy: string): string {
	return isNewestFirst(orderBy) ? "ORDER BY Timestamp DESC, SpanId DESC" : orderBy.trim();
}

function seconds(value: unknown): number | null {
	if (value === undefined || value === null || value === "") return null;
	const d = value instanceof Date ? value : new Date(String(value));
	const ms = d.getTime();
	return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
}

/** A cursor's time read as UTC; only used to place slices, never to filter. */
function cursorSeconds(cursor: ListCursor): number | null {
	return seconds(`${cursor.ts.replace(" ", "T").slice(0, 19)}Z`);
}

/**
 * Lower bounds (epoch seconds) for each newest-first slice smaller than the
 * window, ending with `null` for the whole window. Slices only change how much
 * is read, so an unparseable window just reads the whole of it.
 */
export function listSliceStarts(
	timeLimit: { start?: unknown; end?: unknown } | undefined,
	cursor?: ListCursor | null
): (number | null)[] {
	const start = seconds(timeLimit?.start);
	const end = seconds(timeLimit?.end);
	if (start === null || end === null || end <= start) return [null];
	const fromCursor = cursor ? cursorSeconds(cursor) : null;
	const anchor = fromCursor !== null ? Math.min(end, fromCursor + 1) : end;
	const starts: (number | null)[] = [];
	for (const days of LIST_SLICE_DAYS) {
		const bound = anchor - days * DAY_SECONDS;
		if (bound > start) starts.push(bound);
	}
	starts.push(null);
	return starts;
}

function cursorWhere(cursor: ListCursor): string {
	const ts = escapeClickHouseString(cursor.ts);
	const spanId = escapeClickHouseString(cursor.spanId);
	return `(Timestamp < '${ts}' OR (Timestamp = '${ts}' AND SpanId < '${spanId}'))`;
}

/**
 * Phase one: the page's keys only. `where` is the list's full filter, already
 * scoped; the slice bound and the cursor are added as plain conjuncts so the
 * partition and primary key still prune.
 */
export function listKeysSql(opts: {
	table: string;
	where: string;
	orderBy: string;
	oneRowPerTrace: boolean;
	limit: number;
	offset: number;
	sliceStart?: number | null;
	cursor?: ListCursor | null;
}): string {
	const conjuncts = [`(${opts.where})`];
	if (typeof opts.sliceStart === "number") {
		conjuncts.push(`Timestamp >= toDateTime(${Math.floor(opts.sliceStart)})`);
	}
	if (opts.cursor) conjuncts.push(cursorWhere(opts.cursor));
	return `SELECT TraceId, SpanId, toString(Timestamp) AS ts, toUnixTimestamp(Timestamp) AS sec
		FROM ${opts.table}
		WHERE ${conjuncts.join(" AND ")}
		${opts.orderBy}
		${opts.oneRowPerTrace ? "LIMIT 1 BY TraceId" : ""}
		LIMIT ${sqlInt(opts.limit, 10, 10_000)}
		OFFSET ${opts.cursor ? 0 : sqlInt(opts.offset, 0, 10_000_000)}`;
}

/**
 * Phase two: the full rows for the page's keys, bounded to the seconds the
 * page spans so only the parts and granules holding them are read.
 */
export function listRowsSql(opts: {
	table: string;
	where?: string;
	keys: ListKey[];
}): string {
	const secs = opts.keys.map((key) => Number(key.sec)).filter(Number.isFinite);
	const min = Math.min(...secs);
	const max = Math.max(...secs);
	const tuples = Array.from(
		new Set(
			opts.keys.map(
				(key) =>
					`('${escapeClickHouseString(String(key.TraceId))}', '${escapeClickHouseString(String(key.SpanId))}')`
			)
		)
	).join(", ");
	const conjuncts = [
		`Timestamp >= toDateTime(${Math.floor(min)})`,
		`Timestamp < toDateTime(${Math.floor(max) + 1})`,
		`(TraceId, SpanId) IN (${tuples})`,
	];
	if (opts.where) conjuncts.push(`(${opts.where})`);
	return `SELECT * FROM ${opts.table}
		WHERE ${conjuncts.join(" AND ")}`;
}

/**
 * The full rows in the key phase's order. A key listed twice (a span written
 * twice) keeps both rows, as the one-phase read did; a key the row phase did
 * not return is dropped rather than invented.
 */
export function orderRowsByKeys<T extends Record<string, unknown>>(
	keys: ListKey[],
	rows: T[]
): T[] {
	const byKey = new Map<string, T[]>();
	for (const row of rows) {
		const id = `${row.TraceId}\u0000${row.SpanId}`;
		const list = byKey.get(id);
		if (list) list.push(row);
		else byKey.set(id, [row]);
	}
	const ordered: T[] = [];
	for (const key of keys) {
		const next = byKey.get(`${key.TraceId}\u0000${key.SpanId}`)?.shift();
		if (next) ordered.push(next);
	}
	return ordered;
}

/** The cursor that continues after this page, when the page is full. */
export function nextListCursor(keys: ListKey[], limit: number): ListCursor | null {
	if (!keys.length || keys.length < limit) return null;
	const last = keys[keys.length - 1];
	const cursor = parseListCursor({ ts: String(last.ts), spanId: String(last.SpanId) });
	return cursor && cursor !== "invalid" ? cursor : null;
}
