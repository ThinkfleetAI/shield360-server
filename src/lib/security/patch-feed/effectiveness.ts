import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { GENERIC_SDK_LAYER, type Exposure } from "./exposure";

// SHIELD: virtual patching — effectiveness. How often each protection the
// Known CVEs screen switched on was hit, per UTC day: attempts it monitored,
// attempts it blocked, and at Edge how many distinct clients made them. The
// scheduled run (effectiveness-run.ts) writes yesterday's and today's counts
// to VirtualPatchProtectionStat, so there is a per-CVE history to judge a
// monitor → block promotion on; the Known CVEs screen shows 7 and 30 days.
//
// What is counted for a protection (one advisory, one app, one layer):
//   edge       Edge request spans of the app whose WAF events matched one of
//              the advisory's pack rule ids; blocked when such an event was
//              waf.blocked. Clients: distinct client addresses (the /24
//              network when full addresses are off), as a number only.
//   sdk        RASP events of the app for the advisory's virtual-patch rules.
//   sdk_class  RASP events of the app for the attack classes the record
//              switched on: every attack of the class, not only this CVE's,
//              so it is labeled basis "class". RASP events carry no client.
//
// Pure: query text with bound parameters (one grouped query per source per
// environment, bounded), and the aggregation of their rows.

export const STAT_LAYERS = ["edge", "sdk", GENERIC_SDK_LAYER] as const;
export type StatLayer = (typeof STAT_LAYERS)[number];
export type StatBasis = "rule" | "class";
/** At most this many protections are counted per environment and run. */
export const MAX_STAT_TARGETS = 500;
/** The days each run writes: yesterday and today (UTC). */
export const STAT_DAYS = 2;
export const STAT_SETTINGS = { max_execution_time: 20 };

export type StatRecord = { id: string; advisory: string; asset: string; layer: string };
export type StatTarget = { protectionId: string; advisory: string; asset: string; layer: StatLayer; basis: StatBasis; keys: string[] };
export type Built = { sql: string; params: Record<string, unknown> };
export type StatQueryRow = { day: string; p: number; monitored: number; blocked: number; clients?: number };
export type DayStat = { protectionId: string; advisory: string; asset: string; layer: StatLayer; basis: StatBasis; day: string; monitored: number; blocked: number; clients: number | null };

const DAY_MS = 86_400_000;

/** The UTC day of a time, as YYYY-MM-DD. */
export const utcDay = (date: Date) => date.toISOString().slice(0, 10);

/** The days a run writes, oldest first, and the window they span (from the start of the first to now). */
export function statWindow(now: Date): { days: string[]; start: Date; end: Date } {
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	const start = new Date(today - (STAT_DAYS - 1) * DAY_MS);
	const days = Array.from({ length: STAT_DAYS }, (_, i) => utcDay(new Date(start.getTime() + i * DAY_MS)));
	return { days, start, end: now };
}

const isStatLayer = (layer: string): layer is StatLayer => (STAT_LAYERS as readonly string[]).includes(layer);

/** What each active record is counted by, from its exposure: pack rule ids, SDK rule ids or attack classes. A record with nothing to count by is left out. */
export function statTargets(records: StatRecord[], exposures: Pick<Exposure, "advisory" | "protections" | "generic">[]): StatTarget[] {
	const byAdvisory = new Map(exposures.map((e) => [e.advisory, e]));
	const out: StatTarget[] = [];
	for (const r of records) {
		if (!isStatLayer(r.layer)) continue;
		const e = byAdvisory.get(r.advisory);
		if (!e) continue;
		const keys =
			r.layer === "edge"
				? e.protections.edge.flatMap((p) => p.ruleIds.map(String))
				: r.layer === "sdk"
					? e.protections.sdk.map((p) => p.id)
					: [...(e.generic?.sdk ?? [])];
		const unique = Array.from(new Set(keys)).slice(0, 40);
		if (!unique.length) continue;
		out.push({ protectionId: r.id, advisory: r.advisory, asset: r.asset, layer: r.layer, basis: r.layer === GENERIC_SDK_LAYER ? "class" : "rule", keys: unique });
		if (out.length >= MAX_STAT_TARGETS) break;
	}
	return out;
}

const attr = (k: string) => `SpanAttributes['${k}']`;
const IP = `if(${attr("shield360.edge.client.ip")} != '', ${attr("shield360.edge.client.ip")}, splitByChar('/', ${attr("shield360.edge.client.network")})[1])`;
/** A ClickHouse time literal (as rules/traffic.ts). */
const ch = (date: Date) => `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;

/**
 * Edge attempts per UTC day and protection (p: 1-based index into the
 * targets passed), over the environment's traces table. One row per request
 * span and protection it matched; null when no target is at Edge.
 */
export function edgeStatsQuery(table: string, targets: StatTarget[], start: Date, end: Date): { built: Built; targets: StatTarget[] } | null {
	const edge = targets.filter((t) => t.layer === "edge");
	if (!edge.length) return null;
	const matched = `arrayMap(a -> splitByChar(',', a['shield360.edge.waf.rules']), arrayFilter(a -> a['shield360.edge.waf.rules'] != '', Events.Attributes))`;
	const blockedEv = `arrayMap(a -> a['shield360.edge.decision'] = 'blocked', arrayFilter(a -> a['shield360.edge.waf.rules'] != '', Events.Attributes))`;
	const sql = `SELECT day, p, countIf(blk) AS blocked, countIf(NOT blk) AS monitored, uniqExactIf(ip, ip != '') AS clients FROM (
			SELECT toString(toDate(Timestamp, 'UTC')) AS day, ${IP} AS ip, ${attr("shield360.rasp.app")} AS app, ${matched} AS matched, ${blockedEv} AS blocked_ev,
				arrayJoin(arrayFilter(i -> {apps:Array(String)}[i] = app AND arrayExists(r -> hasAny(r, {keys:Array(Array(String))}[i]), matched), range(1, length({apps:Array(String)}) + 1))) AS p,
				arrayExists((r, b) -> b AND hasAny(r, {keys:Array(Array(String))}[p]), matched, blocked_ev) AS blk
			FROM ${table}
			WHERE Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND ${attr("shield360.edge.request_id")} != ''
				AND ${attr("shield360.rasp.app")} IN {apps:Array(String)} AND arrayExists(a -> a['shield360.edge.waf.rules'] != '', Events.Attributes)
		) GROUP BY day, p ORDER BY day, p LIMIT ${edge.length * STAT_DAYS}`;
	return {
		built: { sql, params: { apps: edge.map((t) => t.asset), keys: edge.map((t) => t.keys), start: Math.floor(start.getTime() / 1000), end: Math.ceil(end.getTime() / 1000) } },
		targets: edge,
	};
}

/**
 * RASP attempts per UTC day and protection (p: 1-based index into the
 * targets passed), from the shared events table under the tenant's
 * predicate: by rule for sdk, by attack class for sdk_class. Null when no
 * target is in the SDK.
 */
export function raspStatsQuery(tenantId: string, targets: StatTarget[], start: Date, end: Date): { built: Built; targets: StatTarget[] } | null {
	const sdk = targets.filter((t) => t.layer !== "edge");
	if (!sdk.length) return null;
	const sql = `SELECT day, p, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision = 'monitored') AS monitored FROM (
			SELECT toString(toDate(occurred_at, 'UTC')) AS day, count, decision,
				arrayJoin(arrayFilter(i -> {apps:Array(String)}[i] = app AND has({keys:Array(Array(String))}[i], if({byClass:Array(UInt8)}[i] = 1, attack, rule)), range(1, length({apps:Array(String)}) + 1))) AS p
			FROM ${COLLECTOR_TABLES.raspEvents} FINAL
			WHERE ${tenantPredicate(tenantId)} AND occurred_at >= ${ch(start)} AND occurred_at <= ${ch(end)} AND app IN {apps:Array(String)}
		) GROUP BY day, p ORDER BY day, p LIMIT ${sdk.length * STAT_DAYS}`;
	return { built: { sql, params: { apps: sdk.map((t) => t.asset), keys: sdk.map((t) => t.keys), byClass: sdk.map((t) => (t.basis === "class" ? 1 : 0)) } }, targets: sdk };
}

const count = (v: unknown) => {
	const n = Math.floor(Number(v));
	return Number.isFinite(n) && n > 0 ? Math.min(n, 2_147_483_647) : 0;
};

/** The rows of one source as day counts of its targets: every target and day gets a row (zero when nothing matched). */
export function aggregateStats(targets: StatTarget[], rows: Record<string, unknown>[], days: string[], withClients: boolean): DayStat[] {
	const found = new Map<string, Record<string, unknown>>();
	for (const r of rows) {
		const p = Math.floor(Number(r.p));
		const day = typeof r.day === "string" ? r.day.slice(0, 10) : "";
		if (!Number.isInteger(p) || p < 1 || p > targets.length || !days.includes(day)) continue;
		found.set(`${p}\u0000${day}`, r);
	}
	const out: DayStat[] = [];
	targets.forEach((t, i) => {
		for (const day of days) {
			const r = found.get(`${i + 1}\u0000${day}`);
			out.push({ protectionId: t.protectionId, advisory: t.advisory, asset: t.asset, layer: t.layer, basis: t.basis, day, monitored: count(r?.monitored), blocked: count(r?.blocked), clients: withClients ? count(r?.clients) : null });
		}
	});
	return out;
}

// ---------------------------------------------------------------- the view

export const ATTEMPT_WINDOWS = [7, 30] as const;
export type AttemptCounts = { monitored: number; blocked: number; /** The most distinct clients on any one day; null: the layer does not report clients. */ peakClients: number | null };
export type AttemptRow = { advisory: string; asset: string; layer: StatLayer; basis: StatBasis; d7: AttemptCounts; d30: AttemptCounts; lastDay: string | null };
export type AttemptsView = { rows: AttemptRow[]; through: string };

export type StoredStat = { advisory: string; asset: string; layer: string; basis: string; day: Date | string; monitored: number; blocked: number; clients: number | null };

const empty = (clients: boolean): AttemptCounts => ({ monitored: 0, blocked: 0, peakClients: clients ? 0 : null });

/** The stored day counts as 7- and 30-day totals per advisory, app and layer (today included). */
export function summarizeAttempts(stats: StoredStat[], now: Date): AttemptsView {
	const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
	const since = (days: number) => utcDay(new Date(today - (days - 1) * DAY_MS));
	const from7 = since(7);
	const from30 = since(30);
	const rows = new Map<string, AttemptRow>();
	for (const s of stats) {
		if (!isStatLayer(s.layer)) continue;
		const day = typeof s.day === "string" ? s.day.slice(0, 10) : utcDay(s.day);
		if (day < from30 || day > utcDay(now)) continue;
		const key = JSON.stringify([s.advisory, s.asset, s.layer]);
		const clients = s.layer === "edge";
		const row = rows.get(key) ?? { advisory: s.advisory, asset: s.asset, layer: s.layer, basis: s.basis === "class" ? "class" : "rule", d7: empty(clients), d30: empty(clients), lastDay: null };
		const add = (c: AttemptCounts) => {
			c.monitored += count(s.monitored);
			c.blocked += count(s.blocked);
			if (c.peakClients !== null && s.clients !== null) c.peakClients = Math.max(c.peakClients, count(s.clients));
		};
		add(row.d30);
		if (day >= from7) add(row.d7);
		if (count(s.monitored) + count(s.blocked) > 0 && (!row.lastDay || day > row.lastDay)) row.lastDay = day;
		rows.set(key, row);
	}
	const order = (l: StatLayer) => STAT_LAYERS.indexOf(l);
	return {
		rows: Array.from(rows.values()).sort((a, b) => a.advisory.localeCompare(b.advisory) || a.asset.localeCompare(b.asset) || order(a.layer) - order(b.layer)),
		through: utcDay(now),
	};
}

/** The rows for one advisory and app, in layer order. */
export const attemptsFor = (view: AttemptsView | null | undefined, advisory: string, asset: string): AttemptRow[] => (view?.rows ?? []).filter((r) => r.advisory === advisory && r.asset === asset);
