// SHIELD: log explorer — surrounding lines. Pure and client-safe; the read is
// in context-read.ts. The lines a service (or one pod,
// host or container of it) wrote just before and after one log, oldest first,
// the way `grep -C` shows them. Bounded: an hour either side of the log (the
// table's partition key), the service (its sort key) and a LIMIT each way.
// Every value is a bound parameter; the scope key is chosen from a fixed list.
// The text timestamp gets its own alias: naming it Timestamp would shadow the
// column in WHERE and ORDER BY.
//
// SHIELD: log stream — ties on Timestamp are broken by storage order
// (logs/stream.ts), so lines written together read in the order written; each
// line carries its position, and a page continues from one line toward older
// or newer lines, still inside the hour either side of the anchor.

import { LOG_POSITION_SELECT, logCursorWhere, logOrderBy, logRowCursor, type LogStreamDirection, type LogStreamPosition } from "@/lib/platform/logs/stream";

export const LOG_CONTEXT_DEFAULT_LINES = 20;
export const LOG_CONTEXT_MAX_LINES = 100;
export const LOG_CONTEXT_WINDOW_SECONDS = 3600;

/** Resource attributes that name where a line was written, the most specific first. */
export const LOG_CONTEXT_SCOPE_KEYS = ["k8s.pod.name", "container.id", "host.name"] as const;
export type LogContextScopeKey = (typeof LOG_CONTEXT_SCOPE_KEYS)[number];
export const isLogContextScopeKey = (v: unknown): v is LogContextScopeKey => typeof v === "string" && (LOG_CONTEXT_SCOPE_KEYS as readonly string[]).includes(v);

/** The most specific place a log names, if any. */
export function logContextScopeOf(resource: Record<string, unknown> | null | undefined): { key: LogContextScopeKey; value: string } | null {
	for (const key of LOG_CONTEXT_SCOPE_KEYS) {
		const value = resource?.[key];
		if (typeof value === "string" && value) return { key, value };
	}
	return null;
}

/** SHIELD: the log attribute container log collectors put stdout or stderr in. */
export const LOG_STREAM_ATTRIBUTE = "log.iostream";
export const LOG_STREAMS = ["stdout", "stderr"] as const;
export const isLogStream = (v: unknown): v is (typeof LOG_STREAMS)[number] => typeof v === "string" && (LOG_STREAMS as readonly string[]).includes(v);

/** The stream a log was written to, when its collector recorded one. */
export function logStreamOf(attributes: Record<string, unknown> | null | undefined): (typeof LOG_STREAMS)[number] | null {
	const value = attributes?.[LOG_STREAM_ATTRIBUTE];
	return isLogStream(value) ? value : null;
}

export type LogContextAnchor = {
	/** The log's timestamp, as ClickHouse parses it (validated by the caller). */
	at: string;
	service: string;
	scope?: { key: LogContextScopeKey; value: string } | null;
	/** Only lines written to the same stream (stdout or stderr) of that place. */
	stream?: (typeof LOG_STREAMS)[number] | null;
	lines: number;
	/** SHIELD: log stream — one page from this line toward `direction`, instead of both sides of the anchor. */
	cursor?: LogStreamPosition | null;
	direction?: LogStreamDirection;
};

export type LogContextLine = {
	rowId: string;
	Timestamp: string;
	SeverityText: string;
	SeverityNumber: number;
	Body: string;
	TraceId: string;
	SpanId: string;
	/** SHIELD: stdout or stderr, when the collector recorded it (keeps the two apart when lines are grouped). */
	Stream?: string;
	/** SHIELD: log stream — this line's position. */
	streamCursor?: string;
};

type Bound = { sql: string; params: Record<string, unknown> };

const ROW_ID = "toString(cityHash64(toString(Timestamp), TraceId, SpanId, SeverityText, Body))";

function contextLines(anchor: LogContextAnchor): number {
	return Math.min(Math.max(Math.trunc(anchor.lines) || LOG_CONTEXT_DEFAULT_LINES, 1), LOG_CONTEXT_MAX_LINES);
}

function contextScope(anchor: LogContextAnchor): { where: string[]; params: Record<string, unknown> } {
	const params: Record<string, unknown> = { at: anchor.at, service: anchor.service, window: LOG_CONTEXT_WINDOW_SECONDS };
	const where = ["ServiceName = {service:String}"];
	if (anchor.scope && isLogContextScopeKey(anchor.scope.key)) {
		params.scopeKey = anchor.scope.key;
		params.scopeValue = anchor.scope.value;
		where.push("ResourceAttributes[{scopeKey:String}] = {scopeValue:String}");
	}
	if (anchor.stream && isLogStream(anchor.stream)) {
		params.stream = anchor.stream;
		where.push(`LogAttributes['${LOG_STREAM_ATTRIBUTE}'] = {stream:String}`);
	}
	return { where, params };
}

const AT = "parseDateTime64BestEffort({at:String}, 9)";
const LOWER = `TimestampTime >= toDateTime(${AT}) - {window:UInt32}`;
const UPPER = `TimestampTime <= toDateTime(${AT}) + {window:UInt32}`;

function contextSql(table: string, where: string[], side: "before" | "after", limit: number): string {
	return [
		`SELECT ${ROW_ID} AS rowId, toString(Timestamp) AS TimestampText, SeverityText, SeverityNumber, Body, TraceId, SpanId, LogAttributes['${LOG_STREAM_ATTRIBUTE}'] AS Stream, ${LOG_POSITION_SELECT}`,
		`FROM ${table}`,
		`WHERE ${where.join(" AND ")}`,
		logOrderBy(side === "before" ? "desc" : "asc"),
		`LIMIT ${limit}`,
	].join("\n");
}

export function buildLogContextQueries(table: string, anchor: LogContextAnchor): { before: Bound; after: Bound } {
	const lines = contextLines(anchor);
	const build = (side: "before" | "after"): Bound => {
		const { where, params } = contextScope(anchor);
		if (side === "before") where.push(LOWER, `Timestamp < ${AT}`);
		// The anchor itself is the first line on or after its timestamp.
		else where.push(`Timestamp >= ${AT}`, UPPER);
		return { sql: contextSql(table, where, side, side === "before" ? lines : lines + 1), params };
	};
	return { before: build("before"), after: build("after") };
}

/** SHIELD: log stream — one page from a line toward older or newer lines, inside the anchor's window. */
export function buildLogContextPageQuery(table: string, anchor: LogContextAnchor, position: LogStreamPosition, direction: LogStreamDirection): Bound {
	const { where, params } = contextScope(anchor);
	where.push(direction === "older" ? LOWER : UPPER, logCursorWhere(position, direction, params));
	return { sql: contextSql(table, where, direction === "older" ? "before" : "after", contextLines(anchor)), params };
}

function contextLine(r: Record<string, unknown>): LogContextLine {
	const cursor = logRowCursor(r);
	return {
		rowId: String(r.rowId ?? ""),
		Timestamp: String(r.TimestampText ?? r.Timestamp ?? ""),
		SeverityText: String(r.SeverityText ?? ""),
		SeverityNumber: Number(r.SeverityNumber) || 0,
		Body: String(r.Body ?? ""),
		TraceId: String(r.TraceId ?? ""),
		SpanId: String(r.SpanId ?? ""),
		...(r.Stream ? { Stream: String(r.Stream) } : {}),
		...(cursor ? { streamCursor: cursor } : {}),
	};
}

/** Both sides as one list, oldest first. */
export function toLogContext(before: Record<string, unknown>[], after: Record<string, unknown>[]): LogContextLine[] {
	return [...[...before].reverse().map(contextLine), ...after.map(contextLine)];
}
