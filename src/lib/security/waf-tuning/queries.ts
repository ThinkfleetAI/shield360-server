import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { edgeCondition, raspCondition, TRAFFIC_WINDOW_MS } from "@/lib/security/rules/traffic";
import type { SecurityRule } from "@/lib/security/rules/model";

// SHIELD: AI Defense — WAF tuning and replay: the SQL. Pure builders; the
// service runs them under max_execution_time with the rules engine's own
// trace scope (the environment's database is the tenant boundary for Edge
// request spans) and the tenant predicate on the shared RASP table.
//
// Each read is one pass over the last 24 hours, grouped per client first so a
// client's own history decides whether it looks like a real user:
//
//   real user   succeeds often and steadily (REAL_MIN_OK requests that were
//               not flagged, over REAL_MIN_HOURS distinct hours), or was
//               signed in at Edge, or is an address the organization's people
//               used Shield360 from
//
// Every value is a bound parameter; the condition for a rule comes from the
// rules engine (traffic.ts edgeCondition), so replay and "test against the
// last 24 hours" can never disagree on what a rule matches.

export const READ_SETTINGS = { max_execution_time: 10 };
export const REAL_MIN_OK = 5;
export const REAL_MIN_HOURS = 3;
export const MAX_CANDIDATE_CLIENTS = 200;
export const MAX_HITS_PER_CLIENT = 30;
export const MAX_REAL_SAMPLES = 5;

export type Built = { sql: string; params: Record<string, unknown> };

const attr = (k: string) => `SpanAttributes['${k}']`;
const CLIENT = `if(${attr("shield360.edge.client.ip")} != '', ${attr("shield360.edge.client.ip")}, ${attr("shield360.edge.client.network")})`;
const NETWORK = attr("shield360.edge.client.network");
const STATUS = `toUInt16OrZero(${attr("http.response.status_code")})`;
/** A request the WAF flagged: an attack category or a managed rule in any of its Edge events. */
const FLAGGED = `arrayExists(a -> a['shield360.edge.waf.attacks'] != '' OR a['shield360.edge.waf.rules'] != '', Events.Attributes)`;
const RULES_OF = `arrayStringConcat(arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.waf.rules'], Events.Attributes)), ',')`;
const SIGNED_IN = `SpanAttributes['enduser.id'] != ''`;

const windowParams = (now: Date) => {
	const end = Math.ceil(now.getTime() / 1000);
	return { start: end - TRAFFIC_WINDOW_MS / 1000, end };
};
const WINDOW = `Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ${attr("shield360.edge.request_id")} != ''`;
const REAL = `((ok >= ${REAL_MIN_OK} AND hours >= ${REAL_MIN_HOURS}) OR signed > 0 OR has({people:Array(String)}, client))`;

/**
 * Clients the WAF flagged in the last day that otherwise look like real users,
 * with what was flagged (path, app, managed rules) for each.
 */
export function buildFalsePositiveQuery(table: string, people: string[], now: Date): Built {
	return {
		sql: `SELECT client, network, country, kind, flagged, ok, hours, signed, has({people:Array(String)}, client) AS ourPerson, hits
			FROM (
				SELECT ${CLIENT} AS client, any(${NETWORK}) AS network, any(${attr("shield360.edge.geo.country")}) AS country, any(${attr("shield360.edge.client.kind")}) AS kind,
					countIf(${FLAGGED}) AS flagged,
					countIf(NOT ${FLAGGED} AND ${STATUS} > 0 AND ${STATUS} < 400) AS ok,
					uniqExactIf(toStartOfHour(Timestamp), NOT ${FLAGGED} AND ${STATUS} > 0 AND ${STATUS} < 400) AS hours,
					countIf(${SIGNED_IN}) AS signed,
					groupArrayIf(${MAX_HITS_PER_CLIENT})(tuple(${attr("shield360.edge.path")}, ${attr("shield360.rasp.app")}, ${RULES_OF}), ${FLAGGED}) AS hits
				FROM ${table}
				WHERE ${WINDOW}
				GROUP BY client
				HAVING flagged > 0
			)
			WHERE client != '' AND ${REAL}
			ORDER BY flagged DESC
			LIMIT ${MAX_CANDIDATE_CLIENTS}`,
		params: { ...windowParams(now), people },
	};
}

/** What one rule would have matched at Edge over the last day, split into likely real users and the rest. Null when Edge cannot say. */
export function buildEdgeReplayQuery(table: string, rule: SecurityRule, people: string[], now: Date): Built | null {
	const params: Record<string, unknown> = { ...windowParams(now), people };
	const cond = edgeCondition(rule, "q", params);
	if (cond === null) return null;
	return {
		sql: `SELECT sum(m) AS matched,
				sumIf(m, NOT ${REAL}) AS attacks,
				countIf(m > 0 AND ${REAL}) AS realUsers,
				sumIf(m, ${REAL}) AS realUserRequests,
				groupArrayIf(${MAX_REAL_SAMPLES})(tuple(network, m, country), m > 0 AND ${REAL}) AS samples
			FROM (
				SELECT ${CLIENT} AS client, any(${NETWORK}) AS network, any(${attr("shield360.edge.geo.country")}) AS country,
					countIf(${cond}) AS m,
					countIf(NOT ${FLAGGED} AND ${STATUS} > 0 AND ${STATUS} < 400) AS ok,
					uniqExactIf(toStartOfHour(Timestamp), NOT ${FLAGGED} AND ${STATUS} > 0 AND ${STATUS} < 400) AS hours,
					countIf(${SIGNED_IN}) AS signed
				FROM ${table}
				WHERE ${WINDOW}
				GROUP BY client
				HAVING m > 0
			)`,
		params,
	};
}

/** What one rule would have matched in RASP events over the last day. Null when RASP events cannot say. */
export function buildRaspReplayQuery(tenantId: string, rule: SecurityRule, now: Date): Built | null {
	const params: Record<string, unknown> = { since: Math.floor((now.getTime() - TRAFFIC_WINDOW_MS) / 1000), until: Math.ceil(now.getTime() / 1000) };
	const cond = raspCondition(rule, "q", params);
	if (cond === null) return null;
	return {
		sql: `SELECT sum(count) AS matched FROM ${COLLECTOR_TABLES.raspEvents} FINAL
			WHERE ${tenantPredicate(tenantId)} AND occurred_at >= toDateTime({since:UInt64}) AND occurred_at <= toDateTime({until:UInt64}) AND ${cond}`,
		params,
	};
}

/** Every app's reported packages over the last week, for the advisory match. */
export function buildComponentsQuery(tenantId: string, now: Date): Built {
	return {
		sql: `SELECT app, ecosystem, name, version FROM ${COLLECTOR_TABLES.raspComponents} FINAL
			WHERE ${tenantPredicate(tenantId)} AND seen_at >= toDateTime({since:UInt64})
			GROUP BY app, ecosystem, name, version ORDER BY app, ecosystem, name LIMIT 2000`,
		params: { since: Math.floor((now.getTime() - 7 * 86_400_000) / 1000) },
	};
}
