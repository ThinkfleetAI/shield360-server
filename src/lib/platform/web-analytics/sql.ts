import { Params } from "@/lib/infrastructure/sql";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { EDGE_SERVICE } from "@/lib/security/edge-traffic/shared";
import { WA_STRING_FILTERS, type WaFilter, type WaStringFilter } from "./filters";
import { VISITOR_KEY } from "./schema";
import { WA_BOUNCE_ENGAGED_MS, WA_LIMITS, WA_LIVE_WINDOW_MS, WA_MAX_WINDOW_MS, type IdentifierKind, type WaSessionSort } from "./shared";

// SHIELD: web analytics — SQL over the environment's page views, identity
// links and daily rollup. Pure: tables are passed in as placeholders
// (__PV__, __LINKS__, __DAILY__, __TRACES__) that the reader replaces with the
// data source's own references.
//
// Every read
//   - filters the database config and project first (the sort key's prefix),
//   - names a time range (the partition key), clamped to 90 days,
//   - ends in a LIMIT,
//   - takes every value a person chose as a bound parameter, never text in
//     the SQL. The only text built in is chosen here (column names), never
//     from a request.

export type Window = { since: Date; until: Date };
export type Scope = { databaseConfigId: string; projectId: string };
export type Query = { sql: string; params: Record<string, unknown> };

export function clampWindow(w: Window): Window {
	return { since: new Date(Math.max(w.since.getTime(), w.until.getTime() - WA_MAX_WINDOW_MS)), until: w.until };
}

function scoped(s: Scope, p: Params): string {
	return `database_config_id = ${p.add("String", s.databaseConfigId)} AND project_id = ${p.add("String", s.projectId)}`;
}

function viewTime(w: Window, p: Params): string {
	const c = clampWindow(w);
	return `started_at >= fromUnixTimestamp64Milli(${p.add("Int64", c.since.getTime())}) AND started_at <= fromUnixTimestamp64Milli(${p.add("Int64", c.until.getTime())})`;
}

function dayRange(w: Window, p: Params): string {
	const c = clampWindow(w);
	const day = (d: Date) => d.toISOString().slice(0, 10);
	return `day >= toDate(${p.add("String", day(c.since))}) AND day <= toDate(${p.add("String", day(c.until))})`;
}

/** Which address column a read groups and shows: the full address only for callers who may see one. */
export type IpColumn = "address" | "network";
const ipExpr = (col: IpColumn) => (col === "address" ? "if(client_ip != '', client_ip, client_network)" : "client_network");

/**
 * One row per page view: the last summary's engagement (argMax over
 * reported_at, whatever merges have run), the page load's acquisition, and
 * the identifiers seen on any of its records.
 */
function views(s: Scope, w: Window, p: Params, ip: IpColumn, extra = ""): string {
	return [
		"SELECT page_view_id, any(session_id) AS session,",
		"  maxIf(assumeNotNull(visitor_id), visitor_id IS NOT NULL) AS visitor, maxIf(assumeNotNull(browser_fp), browser_fp IS NOT NULL) AS fp,",
		`  any(path) AS page, toUnixTimestamp64Milli(min(started_at)) AS started, any(${ipExpr(ip)}) AS ipv,`,
		"  any(country) AS geo, any(device) AS dev, any(browser) AS agent,",
		"  countIf(record = 'view') > 0 AS summarized,",
		"  argMaxIf(engaged_ms, reported_at, record = 'view') AS engaged, argMaxIf(scroll_depth, reported_at, record = 'view') AS scroll,",
		"  argMaxIf(sections, reported_at, record = 'view') AS secs,",
		"  anyIf(referrer_origin, record = 'start') AS referrer, anyIf(utm_campaign, record = 'start') AS campaign",
		`FROM __PV__ WHERE ${scoped(s, p)} AND ${viewTime(w, p)}${extra}`,
		"GROUP BY page_view_id",
	].join("\n");
}

/** Visitors, sessions, page views, engaged time and bounces in one pass. */
export function buildOverviewQuery(s: Scope, w: Window): Query {
	const p = new Params();
	const sql = [
		"SELECT sum(pv) AS views, uniqIf(visitor, visitor != '') AS identified, countIf(visitor = '') AS anonymous, count() AS sessions,",
		"  sum(engagedSum) AS engaged, sum(withSummary) AS summarized,",
		`  countIf(pv = 1 AND engagedSum < ${WA_BOUNCE_ENGAGED_MS}) AS bounces`,
		"FROM (",
		"  SELECT session, max(visitor) AS visitor, count() AS pv, sumIf(engaged, summarized) AS engagedSum, countIf(summarized) AS withSummary",
		`  FROM (${views(s, w, p, "network")})`,
		"  GROUP BY session",
		")",
		"LIMIT 1",
	].join("\n");
	return { sql, params: p.values };
}

/** Visitors with a page view started in the last five minutes. */
export function buildLiveQuery(s: Scope, now: Date): Query {
	const p = new Params();
	const sql = [
		`SELECT uniq(${VISITOR_KEY}) AS live FROM __PV__`,
		`WHERE ${scoped(s, p)} AND ${viewTime({ since: new Date(now.getTime() - WA_LIVE_WINDOW_MS), until: now }, p)} AND record = 'start'`,
		"LIMIT 1",
	].join("\n");
	return { sql, params: p.values };
}

/** Page views and visitors per day, from the daily rollup. */
export function buildDailyQuery(s: Scope, w: Window): Query {
	const p = new Params();
	const sql = [
		// SHIELD: the text alias must not shadow the Date column the range compares.
		"SELECT toString(day) AS day_text, uniqMerge(views) AS views, uniqMerge(visitors) AS visitors",
		`FROM __DAILY__ WHERE ${scoped(s, p)} AND ${dayRange(w, p)}`,
		`GROUP BY day ORDER BY day LIMIT ${WA_LIMITS.days + 1}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Pages by views: visitors, engaged time, scroll depth and the share of views that ended their session. */
export function buildPagesQuery(s: Scope, w: Window): Query {
	const p = new Params();
	const sql = [
		"SELECT page AS path, count() AS views, uniq(vkey) AS visitors, avgIf(engaged, summarized) AS avgEngaged, avgIf(scroll, summarized) AS avgScroll,",
		"  countIf(isExit) / count() AS exitRate",
		"FROM (",
		"  SELECT page, engaged, scroll, summarized, if(visitor != '', concat('v:', visitor), concat('s:', session)) AS vkey,",
		"    (started = max(started) OVER (PARTITION BY session)) AS isExit",
		`  FROM (${views(s, w, p, "network")})`,
		")",
		`GROUP BY page ORDER BY views DESC LIMIT ${WA_LIMITS.pages}`,
	].join("\n");
	return { sql, params: p.values };
}

const pathIs = (path: string, p: Params) => ` AND path = ${p.add("String", path)}`;

/** One page's totals. */
export function buildPageTotalsQuery(s: Scope, w: Window, path: string): Query {
	const p = new Params();
	const sql = [
		"SELECT count() AS views, uniq(if(visitor != '', concat('v:', visitor), concat('s:', session))) AS visitors,",
		"  avgIf(engaged, summarized) AS avgEngaged, avgIf(scroll, summarized) AS avgScroll, countIf(summarized) AS summarized",
		`FROM (${views(s, w, p, "network", pathIs(path, p))})`,
		"LIMIT 1",
	].join("\n");
	return { sql, params: p.values };
}

/** One page's sections: how many of its page views saw each, engaged time on it, in page order. */
export function buildSectionsQuery(s: Scope, w: Window, path: string): Query {
	const p = new Params();
	const sql = [
		"SELECT name, count() AS views, avg(engagedMs) AS avgEngaged, avg(firstMs) AS avgFirst",
		"FROM (",
		"  SELECT splitByChar(':', arrayJoin(splitByChar(',', secs))) AS f, f[1] AS name, toUInt32OrZero(f[2]) AS firstMs, toUInt32OrZero(f[3]) AS engagedMs",
		`  FROM (${views(s, w, p, "network", pathIs(path, p))}) WHERE secs != ''`,
		")",
		`WHERE name != '' GROUP BY name ORDER BY avgFirst ASC, views DESC LIMIT ${WA_LIMITS.sections}`,
	].join("\n");
	return { sql, params: p.values };
}

/** How a page's sessions list may be ordered: chosen here, never text from a request. */
const SESSION_ORDER: Record<WaSessionSort, string> = {
	recent: "startedAt DESC",
	views: "pageViews DESC, startedAt DESC",
	engaged: "engaged DESC, startedAt DESC",
	scroll: "scroll DESC, startedAt DESC",
};

/** The sessions that viewed one page, newest first (or by the measure a tile drilled from), with who they belong to. */
export function buildPageSessionsQuery(s: Scope, w: Window, path: string, ip: IpColumn, sort: WaSessionSort = "recent"): Query {
	const p = new Params();
	const sql = [
		"SELECT session, max(visitor) AS visitor, max(fp) AS fp, any(ipv) AS ip, min(started) AS startedAt, count() AS pageViews, sumIf(engaged, summarized) AS engaged,",
		"  maxIf(scroll, summarized) AS scroll, countIf(summarized) AS withSummary, any(geo) AS country, any(dev) AS device, any(agent) AS browser",
		`FROM (${views(s, w, p, ip, pathIs(path, p))})`,
		`GROUP BY session ORDER BY ${SESSION_ORDER[sort] ?? SESSION_ORDER.recent} LIMIT ${WA_LIMITS.sessionsPerPage}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Referrer origins and UTM campaigns of page loads (where visits came from). */
export function buildReferrersQuery(s: Scope, w: Window): Query {
	const p = new Params();
	const sql = [
		"SELECT referrer_origin AS name, uniq(session_id) AS sessions, uniq(page_view_id) AS views",
		`FROM __PV__ WHERE ${scoped(s, p)} AND ${viewTime(w, p)} AND record = 'start' AND view_kind = 'page_load'`,
		`GROUP BY name ORDER BY sessions DESC LIMIT ${WA_LIMITS.referrers}`,
	].join("\n");
	return { sql, params: p.values };
}

export function buildCampaignsQuery(s: Scope, w: Window): Query {
	const p = new Params();
	const sql = [
		"SELECT utm_source AS source, utm_medium AS medium, utm_campaign AS campaign, uniq(session_id) AS sessions, uniq(page_view_id) AS views",
		`FROM __PV__ WHERE ${scoped(s, p)} AND ${viewTime(w, p)} AND record = 'start' AND view_kind = 'page_load' AND (utm_source != '' OR utm_medium != '' OR utm_campaign != '')`,
		`GROUP BY source, medium, campaign ORDER BY sessions DESC LIMIT ${WA_LIMITS.campaigns}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Countries, devices and browsers in one pass, the top of each. */
export function buildAudienceQuery(s: Scope, w: Window): Query {
	const p = new Params();
	const sql = [
		"SELECT t.1 AS dimension, t.2 AS name, uniq(session_id) AS sessions, uniq(page_view_id) AS views",
		"FROM (",
		"  SELECT session_id, page_view_id, arrayJoin([('country', country), ('device', device), ('browser', browser)]) AS t",
		`  FROM __PV__ WHERE ${scoped(s, p)} AND ${viewTime(w, p)} AND record = 'start'`,
		")",
		`GROUP BY dimension, name ORDER BY sessions DESC LIMIT ${WA_LIMITS.audience} BY dimension LIMIT ${WA_LIMITS.audience * 3}`,
	].join("\n");
	return { sql, params: p.values };
}

/** The page-load record's column behind each string filter: chosen here, never text from a request. */
const FILTER_COLUMN: Record<WaStringFilter, string> = {
	referrer: "referrer_origin",
	utm_source: "utm_source",
	utm_medium: "utm_medium",
	utm_campaign: "utm_campaign",
	utm_term: "utm_term",
	utm_content: "utm_content",
	country: "country",
	device: "device",
	browser: "browser",
};
const ACQUISITION_FILTERS: readonly WaStringFilter[] = ["referrer", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"];

/**
 * The page-view predicate for a drill filter: sessions with a start record
 * matching every string filter (a page load, as the Acquisition tab counts,
 * when an acquisition field is asked for), scoped and time-bounded like the
 * outer read; and, for a day, only page views started on it. Values are bound
 * parameters; the empty string matches the empty value.
 */
export function filterPredicate(s: Scope, w: Window, f: WaFilter, p: Params): string {
	let out = "";
	const keys = WA_STRING_FILTERS.filter((k) => f[k] !== undefined);
	if (keys.length) {
		const loads = keys.some((k) => ACQUISITION_FILTERS.includes(k)) ? " AND view_kind = 'page_load'" : "";
		const match = keys.map((k) => `${FILTER_COLUMN[k]} = ${p.add("String", f[k] as string)}`).join(" AND ");
		out += ` AND session_id IN (SELECT session_id FROM __PV__ WHERE ${scoped(s, p)} AND ${viewTime(w, p)} AND record = 'start'${loads} AND ${match})`;
	}
	if (f.day) out += ` AND toDate(started_at) = toDate(${p.add("String", f.day)})`;
	return out;
}

/** Keeps only sessions that bounced (one page view under WA_BOUNCE_ENGAGED_MS engaged, as the overview counts them), or only those that did not. */
function bounceHaving(bounced: boolean | undefined): string[] {
	if (bounced === undefined) return [];
	const bounce = `pv = 1 AND engagedSum < ${WA_BOUNCE_ENGAGED_MS}`;
	return [bounced ? `    HAVING ${bounce}` : `    HAVING NOT (${bounce})`];
}

/**
 * Visitors: sessions grouped by the strongest identifier they carry — the
 * visitor id (consented), else fingerprint and address together, else the
 * address alone, else the session itself. A drill filter narrows the
 * sessions first (filterPredicate, bounceHaving).
 */
export function buildVisitorsQuery(s: Scope, w: Window, ip: IpColumn, filter: WaFilter = {}): Query {
	const p = new Params();
	const sql = [
		"SELECT key, any(kind) AS kind, any(visitor) AS visitor, any(fp) AS fp, any(ip) AS ip, count() AS sessions, sum(pv) AS pageViews, sum(engagedSum) AS engaged,",
		"  min(first) AS firstSeen, max(last) AS lastSeen, argMax(country, last) AS country, argMax(device, last) AS device, argMax(browser, last) AS browser",
		"FROM (",
		"  SELECT *, multiIf(visitor != '', 'visitor', fp != '' AND ip != '', 'fingerprint', ip != '', 'ip', 'session') AS kind,",
		"    multiIf(visitor != '', visitor, fp != '' AND ip != '', concat(fp, '|', ip), ip != '', ip, session) AS key",
		"  FROM (",
		"    SELECT session, max(visitor) AS visitor, max(fp) AS fp, any(ipv) AS ip, count() AS pv, sumIf(engaged, summarized) AS engagedSum,",
		"      min(started) AS first, max(started) AS last, any(geo) AS country, any(dev) AS device, any(agent) AS browser",
		`    FROM (${views(s, w, p, ip, filterPredicate(s, w, filter, p))})`,
		"    GROUP BY session",
		...bounceHaving(filter.bounced),
		"  )",
		")",
		`GROUP BY key ORDER BY lastSeen DESC LIMIT ${WA_LIMITS.visitors}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Identifiers linked to any of `values` (all of kind `kind`) in the range, strongest first. */
export function buildLinksQuery(s: Scope, w: Window, kind: IdentifierKind, values: string[]): Query {
	const p = new Params();
	const sql = [
		"SELECT b_kind AS kind, b_value AS value, max(multiIf(confidence = 'certain', 3, confidence = 'high', 2, 1)) AS rank,",
		"  toUnixTimestamp64Milli(min(first_seen)) AS firstSeen, toUnixTimestamp64Milli(max(last_seen)) AS lastSeen",
		`FROM __LINKS__ WHERE ${scoped(s, p)} AND ${dayRange(w, p)} AND a_kind = ${p.add("String", kind)} AND has(${p.add("Array(String)", values.slice(0, WA_LIMITS.links))}, a_value)`,
		`GROUP BY kind, value ORDER BY rank DESC, lastSeen DESC LIMIT ${WA_LIMITS.links}`,
	].join("\n");
	return { sql, params: p.values };
}

export type TimelineFilter =
	| { by: "sessions"; sessions: string[] }
	| { by: "fingerprint"; fp: string; ip: string; ipKind: "address" | "network" }
	| { by: "ip"; ip: string; ipKind: "address" | "network" };

/** A subject's page views with their sections, newest TIMELINE rows. */
export function buildTimelineQuery(s: Scope, w: Window, f: TimelineFilter, ip: IpColumn): Query {
	const p = new Params();
	const ipMatch = (value: string, kind: "address" | "network") => (kind === "address" ? `client_ip = ${p.add("String", value)}` : `client_network = ${p.add("String", value)}`);
	let extra: string;
	if (f.by === "sessions") extra = ` AND has(${p.add("Array(String)", f.sessions.slice(0, WA_LIMITS.links))}, session_id)`;
	else if (f.by === "fingerprint") extra = ` AND browser_fp = ${p.add("String", f.fp)} AND ${ipMatch(f.ip, f.ipKind)}`;
	else extra = ` AND ${ipMatch(f.ip, f.ipKind)}`;
	const sql = [
		"SELECT page_view_id AS pageViewId, session, started AS at, page AS path, engaged, scroll, secs AS sections, referrer, campaign, geo AS country, dev AS device, agent AS browser, ipv AS ip",
		`FROM (${views(s, w, p, ip, extra)})`,
		`ORDER BY started DESC LIMIT ${WA_LIMITS.timeline}`,
	].join("\n");
	return { sql, params: p.values };
}

/** Edge requests from one address or network in the range, newest first (read-only, from the traces table). */
export function buildEdgeRequestsQuery(w: Window, ip: string, ipKind: "address" | "network"): Query {
	const p = new Params();
	const c = clampWindow(w);
	const column = ipKind === "address" ? "SpanAttributes['shield360.edge.client.ip']" : "SpanAttributes['shield360.edge.client.network']";
	const sql = [
		"SELECT toUnixTimestamp64Milli(Timestamp) AS at, TraceId AS traceId, SpanAttributes['http.request.method'] AS method, SpanAttributes['shield360.edge.route'] AS route,",
		"  toUInt16OrZero(SpanAttributes['http.response.status_code']) AS status,",
		"  arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.rule'], Events.Attributes)) AS findings,",
		"  arrayFilter(x -> x != '', arrayMap(a -> a['shield360.edge.waf.attacks'], Events.Attributes)) AS attacks,",
		"  SpanAttributes['shield360.edge.client.kind'] AS kind, SpanAttributes['shield360.edge.geo.country'] AS country",
		`FROM __TRACES__ WHERE Timestamp >= fromUnixTimestamp64Milli(${p.add("Int64", c.since.getTime())}) AND Timestamp <= fromUnixTimestamp64Milli(${p.add("Int64", c.until.getTime())})`,
		`  AND ServiceName = ${p.add("String", EDGE_SERVICE)} AND SpanKind IN ('Server', 'SPAN_KIND_SERVER') AND ${column} = ${p.add("String", ip)}`,
		`ORDER BY Timestamp DESC LIMIT ${WA_LIMITS.edge}`,
	].join("\n");
	return { sql, params: p.values };
}

/** RASP findings in those requests' traces, in the range (read-only, the tenant's collector rows). */
export function buildRaspFindingsQuery(databaseConfigId: string, w: Window, traces: string[]): Query {
	const p = new Params();
	const c = clampWindow(w);
	const sql = [
		"SELECT toUnixTimestamp64Milli(toDateTime64(occurred_at, 3)) AS at, app, route, attack, rule, decision, count, trace_id AS traceId",
		`FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)}`,
		`  AND occurred_at >= fromUnixTimestamp64Milli(${p.add("Int64", c.since.getTime())}) AND occurred_at <= fromUnixTimestamp64Milli(${p.add("Int64", c.until.getTime())})`,
		`  AND attack != 'baseline' AND has(${p.add("Array(String)", traces.slice(0, WA_LIMITS.edge))}, trace_id)`,
		`ORDER BY occurred_at DESC LIMIT ${WA_LIMITS.rasp}`,
	].join("\n");
	return { sql, params: p.values };
}
