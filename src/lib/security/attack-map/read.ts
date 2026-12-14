import { cached } from "@/lib/platform/command-center/cache";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { defaultLiveReader, isoOf, type LiveReader } from "@/lib/security/live/read";
import {
	AM_CACHE_MS,
	AM_DAY_MS,
	AM_LIMITS,
	AM_WINDOW_MS,
	type AttackMapRaw,
	type AttackerRaw,
	type CountryRow,
	type FeedRaw,
	type TargetRaw,
} from "@/lib/security/attack-map/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: attack map — the reads behind Security → Live → Attack map. Edge
// request spans of the caller's environment only (the trace read scope names
// the environment; nothing in a request does).
//
// Read budget (prod ClickHouse is small and busy with ingest): five
// ClickHouse reads, each one GROUP BY or ORDER BY with a LIMIT, bounded by
// Timestamp, run with max_execution_time 10:
//
//   countries  the last hour of Edge requests by country (LIMIT 250)
//   attackers  the last hour's flagged requests by client (LIMIT 50)
//   targets    the last hour's flagged requests by rule and path (LIMIT 200)
//   day        the last 24 hours' flagged requests, two counts
//   feed       the newest 40 flagged requests of the last hour
//
// The four flagged reads only touch spans that carry an Edge event. One
// shared read per environment, kept 30 s and served stale for 60 s more while
// one refresh runs; what the viewer may see is applied afterwards (shared.ts).

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };

const sa = (k: string) => `SpanAttributes['${k}']`;
const FINDINGS = `arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.rule'], Events.Attributes))`;
// The same meaning as the live connection map: flagged = Edge recorded a finding; blocked = Edge answered it itself.
const FLAGGED = `notEmpty(${FINDINGS})`;
const BLOCKED = `${sa("shield360.edge.answered")} = 'true' AND ${FLAGGED}`;
const EDGE_SPANS = `ServiceName = {service:String} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER')`;
const HAS_EVENT = "has(Events.Name, 'shield360.edge.event')";
const WINDOW = "Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9)";
const COUNTRY = `upper(${sa("shield360.edge.geo.country")})`;

const windowOf = (end: Date, ms: number) => ({ start: Math.floor((end.getTime() - ms) / 1000), end: Math.ceil(end.getTime() / 1000), service: EDGE_SERVICE });

/** Every Edge request of the last hour, by country. */
export function countriesQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT ${COUNTRY} AS country, count() AS requests, countIf(${FLAGGED}) AS flagged, countIf(${BLOCKED}) AS blocked,
			uniqIf(${sa("shield360.edge.client.ip")}, ${FLAGGED}) AS attackers
			FROM ${table} WHERE ${WINDOW} AND ${EDGE_SPANS}
			GROUP BY country ORDER BY flagged DESC, requests DESC LIMIT ${AM_LIMITS.countries}`,
		params: windowOf(end, AM_WINDOW_MS),
	};
}

/** The last hour's flagged requests, by client address. */
export function attackersQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT ${sa("shield360.edge.client.ip")} AS ip, any(${sa("shield360.edge.client.network")}) AS network, any(${COUNTRY}) AS country,
			any(toUInt32OrZero(${sa("shield360.edge.as.number")})) AS asn, any(${sa("shield360.edge.as.org")}) AS org,
			count() AS flagged, countIf(${BLOCKED}) AS blocked, toString(max(Timestamp)) AS last
			FROM ${table} WHERE ${WINDOW} AND ${EDGE_SPANS} AND ${HAS_EVENT} AND ${FLAGGED}
			GROUP BY ip ORDER BY flagged DESC, ip LIMIT ${AM_LIMITS.attackers}`,
		params: windowOf(end, AM_WINDOW_MS),
	};
}

/** The last hour's flagged requests, by the rule that flagged them and the path they asked for. */
export function targetsQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT arrayJoin(arrayDistinct(${FINDINGS})) AS rule, ${sa("shield360.edge.path")} AS path, count() AS flagged, countIf(${sa("shield360.edge.answered")} = 'true') AS blocked
			FROM ${table} WHERE ${WINDOW} AND ${EDGE_SPANS} AND ${HAS_EVENT} AND ${FLAGGED}
			GROUP BY rule, path ORDER BY flagged DESC, rule, path LIMIT ${AM_LIMITS.targets}`,
		params: windowOf(end, AM_WINDOW_MS),
	};
}

/** The last 24 hours: flagged and blocked requests. */
export function dayQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT countIf(${FLAGGED}) AS flagged, countIf(${BLOCKED}) AS blocked
			FROM ${table} WHERE ${WINDOW} AND ${EDGE_SPANS} AND ${HAS_EVENT}`,
		params: windowOf(end, AM_DAY_MS),
	};
}

/** The newest flagged requests of the last hour. Path only, never the query string. */
export function feedQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT toString(Timestamp) AS time, ${sa("shield360.edge.client.ip")} AS ip, ${sa("shield360.edge.client.network")} AS network, ${COUNTRY} AS country,
			${sa("shield360.edge.as.org")} AS org, ${sa("http.request.method")} AS method, ${sa("shield360.edge.path")} AS path,
			${FINDINGS}[1] AS rule, ${sa("shield360.edge.answered")} = 'true' AS blocked
			FROM ${table} WHERE ${WINDOW} AND ${EDGE_SPANS} AND ${HAS_EVENT} AND ${FLAGGED}
			ORDER BY Timestamp DESC LIMIT ${AM_LIMITS.feed}`,
		params: windowOf(end, AM_WINDOW_MS),
	};
}

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const yes = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

const attempt = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
	try {
		return await fn();
	} catch (err) {
		consoleLog(`Attack map read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
};

export async function readAttackMap(databaseConfigId: string, end: Date, reader: LiveReader = defaultLiveReader): Promise<AttackMapRaw> {
	const run = (build: (t: string) => Built) => reader.traces(databaseConfigId, build);
	const [countries, attackers, targets, day, feed] = await Promise.all([
		attempt("countries", async () =>
			(await run((t) => countriesQuery(t, end))).map(
				(r: Row): CountryRow => ({ country: str(r.country), requests: num(r.requests), flagged: num(r.flagged), blocked: num(r.blocked), attackers: num(r.attackers) })
			)
		),
		attempt("attackers", async () =>
			(await run((t) => attackersQuery(t, end))).map(
				(r: Row): AttackerRaw => ({
					ip: str(r.ip),
					network: str(r.network),
					country: str(r.country),
					asn: num(r.asn),
					org: str(r.org),
					flagged: num(r.flagged),
					blocked: num(r.blocked),
					last: isoOf(r.last),
				})
			)
		),
		attempt("targets", async () =>
			(await run((t) => targetsQuery(t, end))).map((r: Row): TargetRaw => ({ rule: str(r.rule), path: str(r.path), flagged: num(r.flagged), blocked: num(r.blocked) }))
		),
		attempt("day", async () => {
			const [r] = await run((t) => dayQuery(t, end));
			return { flagged: num(r?.flagged), blocked: num(r?.blocked) };
		}),
		attempt("feed", async () =>
			(await run((t) => feedQuery(t, end))).map(
				(r: Row): FeedRaw => ({
					at: isoOf(r.time),
					ip: str(r.ip),
					network: str(r.network),
					country: str(r.country),
					org: str(r.org),
					method: str(r.method),
					path: str(r.path),
					rule: str(r.rule),
					blocked: yes(r.blocked),
				})
			)
		),
	]);
	return { at: end.toISOString(), countries, attackers, targets, day, feed };
}

export function cachedAttackMap(databaseConfigId: string, now: () => Date = () => new Date(), reader?: LiveReader): Promise<AttackMapRaw> {
	return cached(`${databaseConfigId}|attackmap`, AM_CACHE_MS.read, () => readAttackMap(databaseConfigId, now(), reader), now().getTime(), AM_CACHE_MS.stale);
}
