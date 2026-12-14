// SHIELD: external APIs — the third parties each service calls, as SQL over
// the project's own trace table (otel_traces). Pure: the caller passes the
// trace mapping's cost and provider expressions (spend/app-cost-rollup.ts
// appCostExprs), so the cost summed here is the per-call figure app cost
// sums, and each query can be checked on a real ClickHouse on its own (see
// __tests__/lib/external-apis/sql.test.ts).
//
// What counts:
//   an external call  a client span (or a model call: the provider is set)
//                     that is not a database call, to a host that is not
//                     internal (shared.ts INTERNAL_HOST_PATTERN);
//   the host          server.address, net.peer.name, then the host of url.full
//                     or http.url (shared.ts HOST_ATTRIBUTES), lowercase,
//                     without a port; a model call with none is its provider;
//   ai                the span names a provider. Rows are split by it, so the
//                     reader can keep a model call and drop the HTTP span
//                     under it (read.ts preferModelCalls) instead of counting
//                     one call twice;
//   an error          StatusCode Error;
//   usage             the cost each priced model call recorded, coding agents
//                     left out — app cost's own definition.
//
// otel_traces is ordered by (ServiceName, SpanName, time): the service filter
// is its key, the window (a day at most) bounds everything else, the regular
// expressions are bound parameters, and every read is LIMITed.

import { Params } from "@/lib/infrastructure/sql";
import { INTERNAL_HOST_PATTERN } from "./shared";

export type Window = { since: Date; until: Date };
export type CostExprs = { cost: string; provider: string };
export type HostFilter = { service?: string | null };

export const MAX_WINDOW_MS = 86_400_000;
export const MAX_HOST_ROWS = 400;
export const MAX_ENDPOINTS = 50;
export const MAX_BREAKDOWN = 200;
export const MAX_POINTS = 500;
export const SAMPLES_PER_KIND = 10;

const SA = (key: string) => `SpanAttributes['${key}']`;
const ERROR = "StatusCode IN ('Error', 'STATUS_CODE_ERROR')";
const MS = "Duration / 1000000";
const LATENCY = `quantilesTDigest(0.5, 0.95, 0.99)(${MS}) AS latency`;
const CLIENT = "SpanKind IN ('Client', 'SPAN_KIND_CLIENT')";
const DB_SYSTEM = `if(${SA("db.system")} != '', ${SA("db.system")}, ${SA("db.system.name")})`;
const PEER = `multiIf(
	${SA("server.address")} != '', ${SA("server.address")},
	${SA("net.peer.name")} != '', ${SA("net.peer.name")},
	${SA("url.full")} != '', domain(${SA("url.full")}),
	${SA("http.url")} != '', domain(${SA("http.url")}),
	'')`;
const STATUS = `if(${SA("http.response.status_code")} != '', ${SA("http.response.status_code")}, ${SA("http.status_code")})`;
const METHOD = `if(${SA("http.request.method")} != '', ${SA("http.request.method")}, ${SA("http.method")})`;
const ROUTE = `multiIf(
	${SA("url.template")} != '', ${SA("url.template")},
	${SA("http.route")} != '', ${SA("http.route")},
	${SA("url.full")} != '', path(${SA("url.full")}),
	${SA("http.url")} != '', path(${SA("http.url")}),
	${SA("url.path")} != '', ${SA("url.path")},
	${SA("http.target")} != '', splitByChar('?', ${SA("http.target")})[1],
	'')`;
/** A path segment that is an id: digits, a long hex or UUID, or a long token with a digit. */
export const ID_SEGMENT_PATTERN = "/(?:[0-9]+|[0-9a-fA-F-]{16,}|[A-Za-z0-9_-]*[0-9][A-Za-z0-9_-]{15,})(/|$)";

/** cost: SpanAttributes value as a finite float (spend's finiteFloat), so a "nan" never spoils a sum. */
const finite = (attribute: string) => `if(isFinite(toFloat64OrZero(${attribute})), toFloat64OrZero(${attribute}), 0)`;

function clamp(w: Window): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - MAX_WINDOW_MS)), until: w.until };
}

/** The pieces every query shares: the host and endpoint expressions and the WHERE of an external call. */
function base(p: Params, w: Window, e: CostExprs, codingAgentWhere: string, filter: HostFilter) {
	const win = clamp(w);
	const host = `lower(replaceRegexpOne(if(${PEER} != '', ${PEER}, ${e.provider}), ${p.add("String", "\\.?(:[0-9]+)?$")}, ''))`;
	const idRe = p.add("String", ID_SEGMENT_PATTERN);
	const idTo = p.add("String", "/{id}\\1");
	const template = `replaceRegexpAll(replaceRegexpAll(${ROUTE}, ${idRe}, ${idTo}), ${idRe}, ${idTo})`;
	const endpoint = `if(${template} != '', concat(if(${METHOD} != '', concat(upper(${METHOD}), ' '), ''), ${template}), SpanName)`;
	const usage = `sumIf(${finite(e.cost)}, notEmpty(${e.cost}) AND ${codingAgentWhere}) AS usage`;
	const where = [
		...(filter.service ? [`ServiceName = ${p.add("String", filter.service)}`] : []),
		`Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", win.since.getTime())})`,
		`Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", win.until.getTime())})`,
		`(${CLIENT} OR ${e.provider} != '')`,
		`${DB_SYSTEM} = ''`,
		`${host} != ''`,
		`NOT match(${host}, ${p.add("String", INTERNAL_HOST_PATTERN)})`,
	];
	return { host, endpoint, usage, ai: `${e.provider} != ''`, where };
}

type Built = { sql: string; params: Record<string, unknown> };

/** Every external host in the window (a day at most): calls, errors, latency, status codes, callers and usage, per host and kind. */
export function buildHostsQuery(table: string, w: Window, e: CostExprs, codingAgentWhere: string, filter: HostFilter = {}): Built {
	const p = new Params();
	const b = base(p, w, e, codingAgentWhere, filter);
	const sql = [
		`SELECT ${b.host} AS host, ${b.ai} AS ai, anyIf(${e.provider}, ${b.ai}) AS provider,`,
		`  count() AS calls, countIf(${ERROR}) AS errors, ${LATENCY},`,
		`  sumMap([${STATUS}], [toUInt64(1)]) AS statuses,`,
		`  groupUniqArray(5)(ServiceName) AS services, uniq(ServiceName) AS serviceCount,`,
		`  toUnixTimestamp64Milli(max(Timestamp)) AS lastSeen, ${b.usage}`,
		`FROM ${table}`,
		`WHERE ${b.where.join(" AND ")}`,
		"GROUP BY host, ai",
		"ORDER BY calls DESC",
		`LIMIT ${MAX_HOST_ROWS}`,
	].join("\n");
	return { sql, params: p.values };
}

function oneHost(p: Params, w: Window, e: CostExprs, codingAgentWhere: string, host: string, filter: HostFilter) {
	const b = base(p, w, e, codingAgentWhere, filter);
	return { ...b, where: [...b.where, `${b.host} = ${p.add("String", host)}`] };
}

/** One host's calls over time, per bucket and kind. */
export function buildHostSeriesQuery(table: string, w: Window, bucketSec: number, e: CostExprs, codingAgentWhere: string, host: string, filter: HostFilter = {}): Built {
	const p = new Params();
	const b = oneHost(p, w, e, codingAgentWhere, host, filter);
	const bucket = p.add("UInt32", Math.max(10, Math.floor(bucketSec)));
	const sql = [
		`SELECT toUnixTimestamp(toStartOfInterval(Timestamp, toIntervalSecond(${bucket}))) * 1000 AS at, ${b.ai} AS ai,`,
		`  count() AS calls, countIf(${ERROR}) AS errors, ${LATENCY}`,
		`FROM ${table}`,
		`WHERE ${b.where.join(" AND ")}`,
		"GROUP BY at, ai",
		"ORDER BY at ASC",
		`LIMIT ${MAX_POINTS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One host's endpoints (method and path template, or the span name), busiest first. */
export function buildHostEndpointsQuery(table: string, w: Window, e: CostExprs, codingAgentWhere: string, host: string, filter: HostFilter = {}): Built {
	const p = new Params();
	const b = oneHost(p, w, e, codingAgentWhere, host, filter);
	const sql = [
		`SELECT ${b.endpoint} AS endpoint, ${b.ai} AS ai, count() AS calls, countIf(${ERROR}) AS errors, ${LATENCY}`,
		`FROM ${table}`,
		`WHERE ${b.where.join(" AND ")}`,
		"GROUP BY endpoint, ai",
		"ORDER BY calls DESC",
		`LIMIT ${MAX_ENDPOINTS}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One host's calls by calling service and status code, with each pair's usage. */
export function buildHostBreakdownQuery(table: string, w: Window, e: CostExprs, codingAgentWhere: string, host: string, filter: HostFilter = {}): Built {
	const p = new Params();
	const b = oneHost(p, w, e, codingAgentWhere, host, filter);
	const sql = [
		`SELECT ServiceName AS service, ${STATUS} AS status, ${b.ai} AS ai, anyIf(${e.provider}, ${b.ai}) AS provider,`,
		`  count() AS calls, countIf(${ERROR}) AS errors, ${b.usage}`,
		`FROM ${table}`,
		`WHERE ${b.where.join(" AND ")}`,
		"GROUP BY service, status, ai",
		"ORDER BY calls DESC",
		`LIMIT ${MAX_BREAKDOWN}`,
	].join("\n");
	return { sql, params: p.values };
}

/** One host's slowest failing and slowest successful calls, each with its trace. */
export function buildHostSamplesQuery(table: string, w: Window, e: CostExprs, codingAgentWhere: string, host: string, filter: HostFilter = {}): Built {
	const p = new Params();
	const b = oneHost(p, w, e, codingAgentWhere, host, filter);
	const sql = [
		`SELECT toUnixTimestamp64Milli(Timestamp) AS at, ServiceName AS service, ${b.endpoint} AS endpoint, ${STATUS} AS status,`,
		`  ${MS} AS durationMs, ${ERROR} AS error, ${b.ai} AS ai, TraceId AS traceId, SpanId AS spanId`,
		`FROM ${table}`,
		`WHERE ${b.where.join(" AND ")}`,
		"ORDER BY Duration DESC",
		`LIMIT ${SAMPLES_PER_KIND} BY error, ai`,
		`LIMIT ${SAMPLES_PER_KIND * 4}`,
	].join("\n");
	return { sql, params: p.values };
}
