import { INTERNAL_HOST_PATTERN } from "@/lib/external-apis/shared";

// SHIELD: AI Defense — what people miss: the detectors' SQL. Pure builders
// over the environment's own traces table (the database is the tenant
// boundary). Each detector is ONE grouped query over a short window, LIMITed,
// run under max_execution_time 10 (scan.ts); values are bound parameters.
//
//   credential_stuffing   sign-in failures over 6 hours, per client network:
//                         many networks, few failures each (each one stays
//                         under any per-address rate limit)
//   object_enumeration    per actor and route over 1 hour: how many distinct
//                         object ids it asked for, and how many were refused
//   gradual_exfiltration  per actor over 24 hours: response bytes and the
//                         hours they were spread over, against everyone else
//   new_endpoint          server routes first seen in the last hour (2-day lookback)
//   new_destination       outbound hosts first seen in the last hour (2-day lookback)
//   route_drift           per route: the last hour against the 24 hours before

export const READ_SETTINGS = { max_execution_time: 10 };
export const LIMIT = 50;

export type Built = { sql: string; params: Record<string, unknown> };

const SA = (k: string) => `SpanAttributes['${k}']`;
const SERVER = "(SpanKind IN ('Server', 'SPAN_KIND_SERVER'))";
const CLIENT_SPAN = "(SpanKind IN ('Client', 'SPAN_KIND_CLIENT'))";
const STATUS = `toUInt16OrZero(if(${SA("http.response.status_code")} != '', ${SA("http.response.status_code")}, ${SA("http.status_code")}))`;
const PATH = `multiIf(${SA("url.path")} != '', ${SA("url.path")}, ${SA("http.target")} != '', splitByChar('?', ${SA("http.target")})[1], ${SA("url.full")} != '', path(${SA("url.full")}), '')`;
const ROUTE = `multiIf(${SA("http.route")} != '', ${SA("http.route")}, ${SA("url.template")} != '', ${SA("url.template")}, replaceRegexpAll(${PATH}, {p_idre:String}, {p_idto:String}))`;
/** The client: the address the app saw, else Edge's; masked to a network in the query result. */
const ADDRESS = `multiIf(${SA("client.address")} != '', ${SA("client.address")}, ${SA("http.client_ip")} != '', ${SA("http.client_ip")}, ${SA("shield360.edge.client.ip")} != '', ${SA("shield360.edge.client.ip")}, ${SA("net.sock.peer.addr")})`;
const NETWORK = `if(isIPv4String(${ADDRESS}), IPv4NumToString(toIPv4(${ADDRESS}) & 4294967040), if(isIPv6String(${ADDRESS}), concat(arrayStringConcat(arraySlice(splitByChar(':', IPv6NumToString(toIPv6(${ADDRESS}))), 1, 3), ':'), '::'), ${SA("shield360.edge.client.network")}))`;
/** Who: a signed-in user's id (hashed before it leaves ClickHouse), else the client network. */
const ACTOR = `if(${SA("enduser.id")} != '', concat('u:', hex(substring(SHA256(${SA("enduser.id")}), 1, 6))), concat('n:', ${NETWORK}))`;
const BYTES = `toUInt64OrZero(multiIf(${SA("http.response.body.size")} != '', ${SA("http.response.body.size")}, ${SA("http.response_content_length")} != '', ${SA("http.response_content_length")}, '0'))`;
const OUT_BYTES = `toUInt64OrZero(multiIf(${SA("http.request.body.size")} != '', ${SA("http.request.body.size")}, ${SA("http.request_content_length")} != '', ${SA("http.request_content_length")}, '0'))`;
const PEER = `lower(replaceRegexpOne(multiIf(${SA("server.address")} != '', ${SA("server.address")}, ${SA("net.peer.name")} != '', ${SA("net.peer.name")}, ${SA("url.full")} != '', domain(${SA("url.full")}), ''), '\\\\.?(:[0-9]+)?$', ''))`;
/** Sign-in routes by name. */
export const AUTH_ROUTE_PATTERN = "(?i)(log-?in|sign-?in|auth|session|token|password|passwd|otp|mfa|2fa)";
/** The id a request asked for: the last numeric or long hex segment of its path. */
const OBJECT_ID = `extract(${PATH}, '/([0-9]+|[0-9a-fA-F-]{16,})/?$')`;

/** A path segment that is an object id, and what it becomes in a route template. */
export const ID_SEGMENT = "/(?:[0-9]+|[0-9a-fA-F-]{16,})(/|$)";
const win = (since: Date, until: Date) => ({ p_since: since.getTime(), p_until: until.getTime(), p_idre: ID_SEGMENT, p_idto: "/{id}\\1" });
const WINDOW = `Timestamp > fromUnixTimestamp64Milli({p_since:Int64}) AND Timestamp <= fromUnixTimestamp64Milli({p_until:Int64})`;

/** Sign-in outcomes per client network over the window, for the routes that look like sign-in. */
export function credentialStuffingQuery(table: string, since: Date, until: Date): Built {
	return {
		sql: `SELECT ServiceName AS app, ${ROUTE} AS route, ${NETWORK} AS network,
				countIf(${STATUS} IN (401, 403)) AS failures, countIf(${STATUS} > 0 AND ${STATUS} < 400) AS successes,
				uniqExact(toStartOfHour(Timestamp)) AS hours
			FROM ${table}
			WHERE ${WINDOW} AND ${SERVER} AND match(${ROUTE}, {p_auth:String})
			GROUP BY app, route, network
			HAVING failures > 0
			ORDER BY failures DESC
			LIMIT 2000`,
		params: { ...win(since, until), p_auth: AUTH_ROUTE_PATTERN },
	};
}

/** Distinct object ids per actor and route, with how many were refused. */
export function enumerationQuery(table: string, since: Date, until: Date): Built {
	return {
		sql: `SELECT ServiceName AS app, ${ROUTE} AS route, ${ACTOR} AS actor,
				uniqExact(${OBJECT_ID}) AS ids, count() AS requests, countIf(${STATUS} IN (401, 403, 404)) AS refused,
				min(toUInt64OrZero(${OBJECT_ID})) AS lowId, max(toUInt64OrZero(${OBJECT_ID})) AS highId
			FROM ${table}
			WHERE ${WINDOW} AND ${SERVER} AND ${OBJECT_ID} != ''
			GROUP BY app, route, actor
			HAVING ids >= 20
			ORDER BY ids DESC
			LIMIT ${LIMIT}`,
		params: win(since, until),
	};
}

/** Response bytes per actor over the window, against every actor's 95th percentile. */
export function exfiltrationQuery(table: string, since: Date, until: Date): Built {
	return {
		sql: `SELECT app, actor, bytes, requests, hours, p95, actors FROM (
				SELECT app, actor, bytes, requests, hours, quantileExact(0.95)(bytes) OVER () AS p95, count() OVER () AS actors FROM (
					SELECT any(ServiceName) AS app, ${ACTOR} AS actor, sum(${BYTES}) AS bytes, count() AS requests, uniqExact(toStartOfHour(Timestamp)) AS hours
					FROM ${table}
					WHERE ${WINDOW} AND ${SERVER} AND ${BYTES} > 0
					GROUP BY actor
				)
			)
			ORDER BY bytes DESC
			LIMIT ${LIMIT}`,
		params: win(since, until),
	};
}

/** Server routes and outbound hosts with when each was first seen in the lookback. */
export function firstSeenQuery(table: string, kind: "route" | "destination", lookbackSince: Date, until: Date, recentSince: Date): Built {
	const key = kind === "route" ? ROUTE : PEER;
	const where = kind === "route" ? SERVER : `${CLIENT_SPAN} AND ${PEER} != '' AND NOT match(${PEER}, {p_internal:String})`;
	return {
		sql: `SELECT ServiceName AS app, ${key} AS subject, toUnixTimestamp64Milli(min(Timestamp)) AS firstMs, count() AS requests,
				${kind === "destination" ? `sum(${OUT_BYTES})` : "toUInt64(0)"} AS bytesOut, countIf(${STATUS} >= 500) AS errors
			FROM ${table}
			WHERE ${WINDOW} AND ${where} AND ${key} != ''
			GROUP BY app, subject
			HAVING min(Timestamp) > fromUnixTimestamp64Milli({p_recent:Int64})
			ORDER BY requests DESC
			LIMIT ${LIMIT}`,
		params: { ...win(lookbackSince, until), p_recent: recentSince.getTime(), ...(kind === "destination" ? { p_internal: INTERNAL_HOST_PATTERN } : {}) },
	};
}

/** Per route: the last hour against the day before it. */
export function driftQuery(table: string, baselineSince: Date, recentSince: Date, until: Date): Built {
	const recent = `Timestamp > fromUnixTimestamp64Milli({p_recent:Int64})`;
	return {
		sql: `SELECT ServiceName AS app, ${ROUTE} AS route,
				countIf(${recent}) AS n1, countIf(NOT ${recent}) AS n0,
				countIf(${recent} AND ${STATUS} >= 500) AS e1, countIf(NOT ${recent} AND ${STATUS} >= 500) AS e0,
				quantileTDigestIf(0.95)(Duration / 1000000, ${recent}) AS p1, quantileTDigestIf(0.95)(Duration / 1000000, NOT ${recent}) AS p0,
				avgIf(${BYTES}, ${recent}) AS b1, avgIf(${BYTES}, NOT ${recent}) AS b0,
				uniqExactIf(${NETWORK}, ${recent}) AS c1
			FROM ${table}
			WHERE ${WINDOW} AND ${SERVER} AND ${ROUTE} != ''
			GROUP BY app, route
			HAVING n1 >= 30 AND n0 >= 100
			ORDER BY n1 DESC
			LIMIT 500`,
		params: { ...win(baselineSince, until), p_recent: recentSince.getTime() },
	};
}
