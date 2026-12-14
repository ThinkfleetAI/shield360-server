/**
 * @jest-environment node
 *
 * SHIELD: web analytics — every query builder is scoped to the database
 * config and project, bounded by a time range clamped to 90 days, LIMITed,
 * and takes what a person chose as bound parameters, never as SQL text.
 */
import {
	buildAudienceQuery,
	buildCampaignsQuery,
	buildDailyQuery,
	buildEdgeRequestsQuery,
	buildLinksQuery,
	buildLiveQuery,
	buildOverviewQuery,
	buildPageSessionsQuery,
	buildPageTotalsQuery,
	buildPagesQuery,
	buildRaspFindingsQuery,
	buildReferrersQuery,
	buildSectionsQuery,
	buildTimelineQuery,
	buildVisitorsQuery,
	clampWindow,
	type Query,
} from "@/lib/platform/web-analytics/sql";
import { WEB_ANALYTICS_DDL } from "@/lib/platform/web-analytics/schema";
import { WA_MAX_WINDOW_MS } from "@/lib/platform/web-analytics/shared";

const NOW = new Date(Date.UTC(2026, 10, 9, 12));
const scope = { databaseConfigId: "cfg_a", projectId: "proj_a" };
const w = { since: new Date(NOW.getTime() - 7 * 86_400_000), until: NOW };
const EVIL = "/x' OR 1=1 --";
const EVIL_ID = "'); DROP TABLE x; --";

const own: [string, Query][] = [
	["overview", buildOverviewQuery(scope, w)],
	["live", buildLiveQuery(scope, NOW)],
	["daily", buildDailyQuery(scope, w)],
	["pages", buildPagesQuery(scope, w)],
	["page totals", buildPageTotalsQuery(scope, w, EVIL)],
	["sections", buildSectionsQuery(scope, w, EVIL)],
	["page sessions", buildPageSessionsQuery(scope, w, EVIL, "network")],
	["referrers", buildReferrersQuery(scope, w)],
	["campaigns", buildCampaignsQuery(scope, w)],
	["audience", buildAudienceQuery(scope, w)],
	["visitors", buildVisitorsQuery(scope, w, "address")],
	["visitors filtered", buildVisitorsQuery(scope, w, "address", { referrer: EVIL, utm_campaign: EVIL_ID, country: "DE", device: EVIL, day: "2026-11-08", bounced: true })],
	["page sessions sorted", buildPageSessionsQuery(scope, w, EVIL, "network", "scroll")],
	["links", buildLinksQuery(scope, w, "visitor_id", [EVIL_ID])],
	["timeline sessions", buildTimelineQuery(scope, w, { by: "sessions", sessions: [EVIL_ID] }, "network")],
	["timeline fingerprint", buildTimelineQuery(scope, w, { by: "fingerprint", fp: EVIL_ID, ip: EVIL_ID, ipKind: "address" }, "address")],
	["timeline ip", buildTimelineQuery(scope, w, { by: "ip", ip: EVIL_ID, ipKind: "network" }, "network")],
];

describe("web analytics queries", () => {
	it.each(own)("%s is scoped by config and project as bound parameters", (_name, q) => {
		expect(q.sql).toMatch(/database_config_id = \{p\d+:String\} AND project_id = \{p\d+:String\}/);
		expect(Object.values(q.params)).toEqual(expect.arrayContaining(["cfg_a", "proj_a"]));
		expect(q.sql).not.toContain("cfg_a");
		expect(q.sql).not.toContain("proj_a");
	});

	it.each(own)("%s is bounded by time and LIMITed", (_name, q) => {
		expect(q.sql).toMatch(/started_at >= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\) AND started_at <= fromUnixTimestamp64Milli|day >= toDate\(\{p\d+:String\}\) AND day <= toDate/);
		expect(q.sql).toMatch(/LIMIT \d+\s*$/);
	});

	it.each(own)("%s never puts a person's value in the SQL text", (_name, q) => {
		expect(q.sql).not.toContain("OR 1=1");
		expect(q.sql).not.toContain("DROP TABLE");
	});

	it("binds the path, identifiers and addresses as parameters", () => {
		expect(Object.values(buildSectionsQuery(scope, w, EVIL).params)).toContain(EVIL);
		expect(Object.values(buildLinksQuery(scope, w, "visitor_id", [EVIL_ID]).params)).toContainEqual([EVIL_ID]);
		expect(buildTimelineQuery(scope, w, { by: "ip", ip: "203.0.113.0/24", ipKind: "network" }, "network").sql).toMatch(/client_network = \{p\d+:String\}/);
		expect(buildTimelineQuery(scope, w, { by: "ip", ip: "203.0.113.7", ipKind: "address" }, "address").sql).toMatch(/client_ip = \{p\d+:String\}/);
	});

	it("clamps every window to 90 days", () => {
		const year = { since: new Date(NOW.getTime() - 365 * 86_400_000), until: NOW };
		expect(clampWindow(year).since.getTime()).toBe(NOW.getTime() - WA_MAX_WINDOW_MS);
		const q = buildPagesQuery(scope, year);
		expect(Object.values(q.params)).toContain(NOW.getTime() - WA_MAX_WINDOW_MS);
		expect(Object.values(q.params)).not.toContain(year.since.getTime());
	});

	it("shows full addresses only when asked by the reader, networks otherwise", () => {
		expect(buildVisitorsQuery(scope, w, "network").sql).toContain("any(client_network) AS ipv");
		expect(buildVisitorsQuery(scope, w, "address").sql).toContain("if(client_ip != '', client_ip, client_network)");
	});

	it("takes the last summary of a page view (argMax), not the sum of its repeats", () => {
		expect(buildOverviewQuery(scope, w).sql).toContain("argMaxIf(engaged_ms, reported_at, record = 'view')");
		expect(buildOverviewQuery(scope, w).sql).toContain("GROUP BY page_view_id");
	});

	it("reads the daily trend from the rollup", () => {
		expect(buildDailyQuery(scope, w).sql).toContain("FROM __DAILY__");
		expect(buildDailyQuery(scope, w).sql).toContain("uniqMerge(views)");
		// SHIELD: prod 2026-11-22 — `toString(day) AS day` shadowed the Date column the
		// range compares (ClickHouse NO_COMMON_TYPE); the text goes out as day_text.
		expect(buildDailyQuery(scope, w).sql).not.toMatch(/AS day\b/);
		expect(buildDailyQuery(scope, w).sql).toContain("AS day_text");
	});
});

describe("drill filters on the visitors list", () => {
	const filtered = (f: Parameters<typeof buildVisitorsQuery>[3]) => buildVisitorsQuery(scope, w, "network", f);

	it("adds nothing without a filter", () => {
		const q = filtered({});
		expect(q.sql).not.toContain("session_id IN");
		expect(q.sql).not.toContain("HAVING");
		expect(q.sql).not.toContain("toDate(started_at)");
	});

	it("narrows to sessions whose page load matches, as bound parameters in a scoped, time-bounded subquery", () => {
		const q = filtered({ referrer: EVIL, utm_source: "", utm_medium: "cpc", utm_campaign: EVIL_ID, utm_term: "t", utm_content: "c" });
		const sub = q.sql.slice(q.sql.indexOf("session_id IN ("));
		expect(sub).toMatch(/^session_id IN \(SELECT session_id FROM __PV__ WHERE database_config_id = \{p\d+:String\} AND project_id = \{p\d+:String\} AND started_at >= fromUnixTimestamp64Milli/);
		expect(sub).toContain("record = 'start' AND view_kind = 'page_load'");
		for (const col of ["referrer_origin", "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content"]) expect(sub).toMatch(new RegExp(`\\b${col} = \\{p\\d+:String\\}`));
		expect(Object.values(q.params)).toEqual(expect.arrayContaining([EVIL, EVIL_ID, "", "cpc", "t", "c"]));
		expect(q.sql.match(/database_config_id = /g)).toHaveLength(2);
		expect(q.sql).not.toContain("OR 1=1");
		expect(q.sql).not.toContain("DROP TABLE");
	});

	it("counts audience slices on any start record, as the Audience tab does", () => {
		const q = filtered({ country: "DE", device: "mobile", browser: "firefox" });
		expect(q.sql).toMatch(/country = \{p\d+:String\} AND device = \{p\d+:String\} AND browser = \{p\d+:String\}/);
		expect(q.sql).not.toContain("view_kind = 'page_load'");
		expect(Object.values(q.params)).toEqual(expect.arrayContaining(["DE", "mobile", "firefox"]));
	});

	it("keeps one day's page views, inside the clamped window", () => {
		const q = filtered({ day: "2026-11-08" });
		expect(q.sql).toMatch(/toDate\(started_at\) = toDate\(\{p\d+:String\}\)/);
		expect(Object.values(q.params)).toContain("2026-11-08");
		expect(q.sql).toMatch(/started_at >= fromUnixTimestamp64Milli/);
	});

	it("keeps bounced sessions, or only those that did not bounce, as the overview counts them", () => {
		expect(filtered({ bounced: true }).sql).toContain("HAVING pv = 1 AND engagedSum < 10000");
		expect(filtered({ bounced: false }).sql).toContain("HAVING NOT (pv = 1 AND engagedSum < 10000)");
		expect(filtered({ bounced: true }).sql).toMatch(/LIMIT 100\s*$/);
	});
});

describe("page sessions order", () => {
	it("orders by the measure a tile drilled from, from a fixed list", () => {
		expect(buildPageSessionsQuery(scope, w, "/", "network").sql).toContain("ORDER BY startedAt DESC LIMIT 50");
		expect(buildPageSessionsQuery(scope, w, "/", "network", "views").sql).toContain("ORDER BY pageViews DESC, startedAt DESC LIMIT 50");
		expect(buildPageSessionsQuery(scope, w, "/", "network", "engaged").sql).toContain("ORDER BY engaged DESC, startedAt DESC LIMIT 50");
		expect(buildPageSessionsQuery(scope, w, "/", "network", "scroll").sql).toContain("ORDER BY scroll DESC, startedAt DESC LIMIT 50");
		expect(buildPageSessionsQuery(scope, w, "/", "network", "x; DROP TABLE t" as never).sql).toContain("ORDER BY startedAt DESC LIMIT 50");
	});
});

describe("security reads for an address", () => {
	it("reads Edge request spans by address or network, bounded and LIMITed", () => {
		const q = buildEdgeRequestsQuery(w, EVIL_ID, "address");
		expect(q.sql).toContain("SpanAttributes['shield360.edge.client.ip'] = {p");
		expect(buildEdgeRequestsQuery(w, "203.0.113.0/24", "network").sql).toContain("shield360.edge.client.network");
		expect(q.sql).toMatch(/Timestamp >= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		expect(q.sql).toMatch(/LIMIT \d+\s*$/);
		expect(q.sql).not.toContain("DROP TABLE");
	});

	it("reads RASP findings with the tenant filter, by trace, bounded and LIMITed", () => {
		const q = buildRaspFindingsQuery("cfg_a", w, [EVIL_ID]);
		expect(q.sql).toContain("database_config_id = 'cfg_a'");
		expect(q.sql).toContain("has({p");
		expect(q.sql).toMatch(/occurred_at >= fromUnixTimestamp64Milli/);
		expect(q.sql).toMatch(/LIMIT \d+\s*$/);
		expect(q.sql).not.toContain("DROP TABLE");
		expect(() => buildRaspFindingsQuery("bad id'", w, [])).toThrow();
	});
});

describe("schema", () => {
	it("creates tables keyed by config and project first, with TTLs, idempotently", () => {
		for (const ddl of WEB_ANALYTICS_DDL) expect(ddl).toMatch(/^CREATE (TABLE|MATERIALIZED VIEW) IF NOT EXISTS/);
		for (const ddl of WEB_ANALYTICS_DDL.slice(0, 3)) {
			expect(ddl).toMatch(/ORDER BY \(database_config_id, project_id,/);
			expect(ddl).toContain("TTL ");
		}
		expect(WEB_ANALYTICS_DDL[0]).toContain("ReplacingMergeTree(reported_at)");
	});
});
