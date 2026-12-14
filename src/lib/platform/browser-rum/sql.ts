import { Params } from "@/lib/infrastructure/sql";
import { BROWSER_SOURCE_ATTRIBUTE, BROWSER_SOURCE_VALUE, EVENT_ERROR, EVENT_WEB_VITAL, SPAN_PAGE_LOAD, SPAN_ROUTE_CHANGE } from "./shared";

// SHIELD: browser monitoring (RUM) — SQL over the project's own traces and
// logs tables. Pure: tables are passed in (__TRACES__ / __LOGS__ are
// replaced by the caller with the data source's own references).
//
// Browser telemetry is the rows whose resource is marked
// shield360.source=browser. Every read names its span or event names (the
// traces table's sort key after the service, an exact column on logs) and its
// time range (both tables' partition key), is capped at a week, and LIMITed.
// Every value a person chose is a bound parameter.

export type Window = { since: Date; until: Date };
export type Query = { sql: string; params: Record<string, unknown> };

export const MAX_WINDOW_MS = 7 * 86_400_000;
export const MAX_PAGES = 200;
export const MAX_ERROR_GROUPS = 100;
export const MAX_SLOW = 20;

const BROWSER = `ResourceAttributes['${BROWSER_SOURCE_ATTRIBUTE}'] = '${BROWSER_SOURCE_VALUE}'`;
const VIEWS = `SpanName IN ('${SPAN_PAGE_LOAD}', '${SPAN_ROUTE_CHANGE}')`;
const MS = "Duration / 1000000";
const PATH_SPAN = "SpanAttributes['browser.page.path']";
const PATH_LOG = "LogAttributes['browser.page.path']";
// SHIELD: websites by domain — a page view's domain: server.address on page
// loads, else the host of url.full (route changes carry only the URL).
export const HOST_SPAN = "lower(if(SpanAttributes['server.address'] != '', SpanAttributes['server.address'], domain(SpanAttributes['url.full'])))";
const VIEW_ID_SPAN = "SpanAttributes['browser.page_view.id']";
const VIEW_ID_LOG = "LogAttributes['browser.page_view.id']";
const VALUE = "toFloat64OrNull(LogAttributes['web_vital.value'])";
const VITAL = "LogAttributes['web_vital.name']";
const RATING = "LogAttributes['web_vital.rating']";
const ERROR_STATUS = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
/** The first stack frame with a line and column: what groups an error with its own kind. */
const TOP_FRAME = "arrayFirst(x -> match(x, ':[0-9]+:[0-9]+'), splitByChar('\\n', LogAttributes['exception.stacktrace']))";

function clamp(w: Window): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - MAX_WINDOW_MS)), until: w.until };
}

function traceTime(w: Window, p: Params): string {
	const c = clamp(w);
	return `Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", c.since.getTime())}) AND Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", c.until.getTime())})`;
}

function logTime(w: Window, p: Params): string {
	const c = clamp(w);
	const since = Math.floor(c.since.getTime() / 1000);
	const until = Math.ceil(c.until.getTime() / 1000);
	return `TimestampTime >= toDateTime(${p.add("UInt32", since)}) AND TimestampTime <= toDateTime(${p.add("UInt32", until)})`;
}

export type Filter = { service?: string | null; path?: string | null; host?: string | null };

/**
 * The filter as SQL. Spans carry their domain; logs (Web Vitals, errors) do
 * not, so a domain filter on logs keeps the records of that domain's page
 * views, found in the traces table over the same window.
 */
function filters(f: Filter, p: Params, pathColumn: string, on: { table: "traces" } | { table: "logs"; w: Window }): string {
	const parts: string[] = [];
	if (f.service) parts.push(`ServiceName = ${p.add("String", f.service)}`);
	if (f.path) parts.push(`${pathColumn} = ${p.add("String", f.path)}`);
	if (f.host) {
		const host = p.add("String", f.host);
		if (on.table === "traces") parts.push(`${HOST_SPAN} = ${host}`);
		else parts.push(`${VIEW_ID_LOG} IN (SELECT ${VIEW_ID_SPAN} FROM __TRACES__ WHERE ${traceTime(on.w, p)} AND ${VIEWS} AND ${BROWSER} AND ${HOST_SPAN} = ${host})`);
	}
	return parts.length ? ` AND ${parts.join(" AND ")}` : "";
}

const T = { table: "traces" } as const;
const L = (w: Window) => ({ table: "logs", w }) as const;

/** Page views, sessions and the browser apps seen. */
export function buildViewsQuery(w: Window, f: Filter = {}): Query {
	const p = new Params();
	const sql = [
		"SELECT count() AS views, uniq(SpanAttributes['session.id']) AS sessions, groupUniqArray(50)(ServiceName) AS services",
		`FROM __TRACES__ WHERE ${traceTime(w, p)} AND ${VIEWS} AND ${BROWSER}${filters(f, p, PATH_SPAN, T)}`,
	].join("\n");
	return { sql, params: p.values };
}

/** SHIELD: websites by domain — page views, sessions and page-load p75 for each domain. */
export const MAX_HOSTS = 100;
export function buildHostsQuery(w: Window, f: Filter = {}): Query {
	const p = new Params();
	const sql = [
		`SELECT ${HOST_SPAN} AS host, count() AS views, uniq(SpanAttributes['session.id']) AS sessions, uniq(${PATH_SPAN}) AS pages,`,
		`  quantileTDigestIf(0.75)(${MS}, SpanName = '${SPAN_PAGE_LOAD}') AS loadP75, countIf(SpanName = '${SPAN_PAGE_LOAD}') AS loads`,
		`FROM __TRACES__ WHERE ${traceTime(w, p)} AND ${VIEWS} AND ${BROWSER}${filters(f, p, PATH_SPAN, T)}`,
		`GROUP BY host ORDER BY views DESC LIMIT ${MAX_HOSTS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** p75 of each Web Vital with the share rated good, needs improvement and poor, and the JS error count. */
export function buildVitalsQuery(w: Window, f: Filter = {}): Query {
	const p = new Params();
	const sql = [
		`SELECT if(EventName = '${EVENT_ERROR}', '__errors', ${VITAL}) AS name,`,
		`  quantileTDigest(0.75)(${VALUE}) AS p75, count() AS samples,`,
		`  countIf(${RATING} = 'good') AS good, countIf(${RATING} = 'needs-improvement') AS needs, countIf(${RATING} = 'poor') AS poor`,
		`FROM __LOGS__ WHERE ${logTime(w, p)} AND EventName IN ('${EVENT_WEB_VITAL}', '${EVENT_ERROR}') AND ${BROWSER}${filters(f, p, PATH_LOG, L(w))}`,
		"GROUP BY name LIMIT 10",
	].join("\n");
	return { sql, params: p.values };
}

/** Pages by views, with the page-load time p75. */
export function buildPagesQuery(w: Window, f: Filter = {}): Query {
	const p = new Params();
	const sql = [
		`SELECT ${HOST_SPAN} AS host, ${PATH_SPAN} AS path, count() AS views, quantileTDigestIf(0.75)(${MS}, SpanName = '${SPAN_PAGE_LOAD}') AS loadP75, countIf(SpanName = '${SPAN_PAGE_LOAD}') AS loads`,
		`FROM __TRACES__ WHERE ${traceTime(w, p)} AND ${VIEWS} AND ${BROWSER}${filters(f, p, PATH_SPAN, T)}`,
		`GROUP BY host, path ORDER BY views DESC LIMIT ${MAX_PAGES}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Per page: LCP, INP and CLS at p75, and the JS error count. */
export function buildPageVitalsQuery(w: Window, f: Filter = {}): Query {
	const p = new Params();
	// Each record's domain is its page view's, from the traces table over the same window.
	const sql = [
		"SELECT ifNull(v.host, '') AS host, path,",
		"  quantileTDigestIf(0.75)(value, vital = 'LCP') AS lcp, quantileTDigestIf(0.75)(value, vital = 'INP') AS inp,",
		"  quantileTDigestIf(0.75)(value, vital = 'CLS') AS cls, countIf(event = 'error') AS errors",
		"FROM (",
		`  SELECT ${PATH_LOG} AS path, ${VIEW_ID_LOG} AS view, ${VALUE} AS value, ${VITAL} AS vital, if(EventName = '${EVENT_ERROR}', 'error', 'vital') AS event`,
		`  FROM __LOGS__ WHERE ${logTime(w, p)} AND EventName IN ('${EVENT_WEB_VITAL}', '${EVENT_ERROR}') AND ${BROWSER}${filters(f, p, PATH_LOG, L(w))}`,
		") AS l",
		"LEFT JOIN (",
		`  SELECT ${VIEW_ID_SPAN} AS view, any(${HOST_SPAN}) AS host FROM __TRACES__ WHERE ${traceTime(w, p)} AND ${VIEWS} AND ${BROWSER} GROUP BY view`,
		") AS v ON l.view = v.view",
		`GROUP BY host, path ORDER BY count() DESC LIMIT ${MAX_PAGES}`,
	].join("\n");
	return { sql, params: p.values };
}

/** JS errors grouped by type, message and top stack frame. */
export function buildErrorGroupsQuery(w: Window, f: Filter = {}, limit = MAX_ERROR_GROUPS): Query {
	const p = new Params();
	const sql = [
		"SELECT hex(cityHash64(type, message, frame)) AS fingerprint, type, message, frame,",
		"  count() AS count, uniq(path) AS pages, uniq(session) AS sessions,",
		"  toUnixTimestamp64Milli(min(Timestamp)) AS firstSeen, toUnixTimestamp64Milli(max(Timestamp)) AS lastSeen,",
		"  argMax(stack, Timestamp) AS stack, argMax(TraceId, Timestamp) AS traceId, argMax(SpanId, Timestamp) AS spanId, argMax(path, Timestamp) AS examplePath",
		"FROM (",
		"  SELECT Timestamp, TraceId, SpanId, LogAttributes['exception.type'] AS type, LogAttributes['exception.message'] AS message,",
		`    ${TOP_FRAME} AS frame, LogAttributes['exception.stacktrace'] AS stack, ${PATH_LOG} AS path, LogAttributes['session.id'] AS session`,
		`  FROM __LOGS__ WHERE ${logTime(w, p)} AND EventName = '${EVENT_ERROR}' AND ${BROWSER}${filters(f, p, PATH_LOG, L(w))}`,
		")",
		`GROUP BY type, message, frame ORDER BY count DESC LIMIT ${Math.min(Math.max(1, Math.floor(limit)), MAX_ERROR_GROUPS)}`,
	].join("\n");
	return { sql, params: p.values };
}

/** The slowest page loads of one page. */
export function buildSlowLoadsQuery(w: Window, f: Filter & { path: string }): Query {
	const p = new Params();
	const sql = [
		`SELECT TraceId AS traceId, SpanId AS spanId, toUnixTimestamp64Milli(Timestamp) AS at, ${MS} AS durationMs, SpanAttributes['browser.navigation.type'] AS navigation`,
		`FROM __TRACES__ WHERE ${traceTime(w, p)} AND SpanName = '${SPAN_PAGE_LOAD}' AND ${BROWSER}${filters(f, p, PATH_SPAN, T)}`,
		`ORDER BY Duration DESC LIMIT ${MAX_SLOW}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One page's failed and slowest fetch/XHR calls. */
export function buildSlowRequestsQuery(w: Window, f: Filter & { path: string }): Query {
	const p = new Params();
	const sql = [
		`SELECT TraceId AS traceId, SpanId AS spanId, toUnixTimestamp64Milli(Timestamp) AS at, ${MS} AS durationMs,`,
		"  SpanAttributes['http.request.method'] AS method, SpanAttributes['url.full'] AS url,",
		`  toUInt16OrNull(SpanAttributes['http.response.status_code']) AS status, ${ERROR_STATUS} AS error`,
		`FROM __TRACES__ WHERE ${traceTime(w, p)} AND SpanName LIKE 'HTTP %' AND SpanKind IN ('Client', 'SPAN_KIND_CLIENT') AND ${BROWSER}${filters(f, p, PATH_SPAN, T)}`,
		`ORDER BY error DESC, Duration DESC LIMIT ${MAX_SLOW}`,
	].join("\n");
	return { sql, params: p.values };
}
