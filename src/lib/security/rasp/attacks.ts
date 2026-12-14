import { intelligenceDataCollector } from "@/lib/platform/common";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { ch, num, type Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { RASP_ATTACKS_LIMIT, RASP_GROUP_EVENTS_LIMIT, type RaspAttackFilters, type RaspAttackGroup, type RaspAttacks, type RaspGroupEvents } from "./attacks-shared";

// SHIELD: RASP attacks — every app's runtime protection events over a window,
// grouped by app, route and attack type, open work (monitored) first.
//
// The events table is a collector table shared by every tenant on the
// connection: every query carries the tenant's predicate (and is refused
// without it), and every filter is a bound parameter. Counts add `count`,
// since repeats arrive folded into one row. No snippet or input key is read.

/** The queries, built without running them, so their shape is tested on its own. */
export function raspAttackQueries(tenantId: string, window: Window, filters: RaspAttackFilters) {
	const where = [
		tenantPredicate(tenantId),
		`occurred_at >= ${ch(window.start)}`,
		`occurred_at <= ${ch(window.end)}`,
		...(filters.apps?.length ? ["has({apps:Array(String)}, app)"] : filters.app ? ["app = {app:String}"] : []),
		...(filters.attack ? ["attack = {attack:String}"] : []),
		...(filters.decision ? ["decision = {decision:String}"] : []),
		...(filters.rule ? ["rule = {rule:String}"] : []),
		...(filters.route !== undefined ? ["route = {route:String}"] : []),
		// SHIELD: behavior profiles — one shape's novel behavior events.
		...(filters.shape ? ["behavior_shape = {shape:String}"] : []),
	].join(" AND ");
	const from = `FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${where}`;
	return {
		totals: `SELECT sum(count) AS events, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision = 'monitored') AS monitored, uniqExact(app) AS apps ${from}`,
		groups: `SELECT app, route, any(method) AS method, attack, sum(count) AS events,
			sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision = 'monitored') AS monitored,
			toString(max(occurred_at)) AS last_seen, argMax(event_id, occurred_at) AS latest_event_id,
			groupUniqArray(3)(rule) AS rules, anyIf(cve, cve != '') AS cve
			${from} GROUP BY app, route, attack
			ORDER BY monitored > 0 DESC, events DESC, app, route, attack LIMIT ${RASP_ATTACKS_LIMIT + 1}`,
		// SHIELD: security drill-down — one group's events, newest first, never an input or a snippet.
		events: `SELECT event_id, toString(occurred_at) AS at, decision, method, rule, sink, count, trace_id
			${from} ORDER BY occurred_at DESC LIMIT ${RASP_GROUP_EVENTS_LIMIT + 1}`,
		params: {
			...(filters.apps?.length ? { apps: filters.apps } : filters.app ? { app: filters.app } : {}),
			...(filters.attack ? { attack: filters.attack } : {}),
			...(filters.decision ? { decision: filters.decision } : {}),
			...(filters.rule ? { rule: filters.rule } : {}),
			...(filters.route !== undefined ? { route: filters.route } : {}),
			...(filters.shape ? { shape: filters.shape } : {}),
		} as Record<string, string | string[]>,
	};
}

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

async function read(query: string, tenantId: string, params: Record<string, string | string[]>): Promise<Row[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A collector query was about to run without its tenant filter.");
	const { data, err } = await intelligenceDataCollector({ query, query_params: params }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (data || []) as Row[];
}

const EMPTY: RaspAttacks = { totals: { events: 0, blocked: 0, monitored: 0, apps: 0 }, groups: [], truncated: false, unavailable: false };

export async function getRaspAttacks(tenantId: string, window: Window, filters: RaspAttackFilters = {}): Promise<RaspAttacks & { group?: RaspGroupEvents }> {
	const q = raspAttackQueries(tenantId, window, filters);
	let totals: Row[];
	let rows: Row[];
	let events: Row[] | null = null;
	try {
		[totals, rows, events] = await Promise.all([read(q.totals, tenantId, q.params), read(q.groups, tenantId, q.params), filters.events ? read(q.events, tenantId, q.params) : Promise.resolve(null)]);
	} catch (err) {
		if (!isMissingTable(err)) {
			const { consoleLog } = await import("@/utils/log");
			consoleLog(`RASP attacks read failed: ${err instanceof Error ? err.name : "error"}`);
		}
		return { ...EMPTY, unavailable: true };
	}
	const t = totals[0] || {};
	const groups: RaspAttackGroup[] = rows.slice(0, RASP_ATTACKS_LIMIT).map((r) => ({
		app: str(r.app),
		route: str(r.route),
		method: str(r.method),
		attack: str(r.attack),
		events: num(r.events),
		blocked: num(r.blocked),
		monitored: num(r.monitored),
		lastSeen: str(r.last_seen),
		latestEventId: str(r.latest_event_id),
		rules: Array.isArray(r.rules) ? r.rules.map(str).filter(Boolean) : [],
		cve: str(r.cve),
	}));
	return {
		totals: { events: num(t.events), blocked: num(t.blocked), monitored: num(t.monitored), apps: num(t.apps) },
		groups,
		truncated: rows.length > RASP_ATTACKS_LIMIT,
		unavailable: false,
		...(events
			? {
					group: {
						events: events.slice(0, RASP_GROUP_EVENTS_LIMIT).map((r) => ({
							eventId: str(r.event_id),
							at: str(r.at),
							decision: str(r.decision),
							method: str(r.method),
							rule: str(r.rule),
							sink: str(r.sink),
							count: num(r.count) || 1,
							traceId: str(r.trace_id),
						})),
						truncated: events.length > RASP_GROUP_EVENTS_LIMIT,
					},
				}
			: {}),
	};
}
