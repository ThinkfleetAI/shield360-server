/**
 * @jest-environment node
 *
 * SHIELD: web analytics — page view rows and identity links from a cleaned
 * browser export: one `start` row per page load or route change (with the
 * page load's acquisition), one `view` row per summary, identifiers only
 * with consent, the address as retention allows, the country only from a
 * configured proxy header.
 */
import { extractPageViews } from "@/lib/platform/web-analytics/extract";
import { countryFrom } from "@/lib/platform/web-analytics/privacy";

const NOW = Date.UTC(2026, 10, 9, 12);
const ns = (ms: number) => `${ms}000000`;
const s = (v: string) => ({ stringValue: v });
const kv = (key: string, value: unknown) => ({ key, value });
const VISITOR = "3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b";
const SESSION = "f".repeat(32);
const ctx = { databaseConfigId: "cfg_a", projectId: "proj_a", address: "203.0.113.77", ipStorage: "network" as const, country: "DE" };

function request(spans: unknown[], resource: unknown[] = [kv("service.name", s("shop-web")), kv("browser.name", s("firefox")), kv("os.type", s("ios")), kv("browser.mobile", { boolValue: true })]) {
	return { resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ spans }] }] };
}
const span = (name: string, attributes: unknown[], end = NOW) => ({ name, startTimeUnixNano: ns(NOW - 60_000), endTimeUnixNano: ns(end), attributes });
const common = (extra: unknown[] = []) => [kv("session.id", s(SESSION)), kv("browser.page_view.id", s("c".repeat(16))), kv("browser.page.path", s("/pricing")), ...extra];

describe("extractPageViews", () => {
	it("makes a start row with acquisition and a view row with engagement", () => {
		const { views } = extractPageViews(
			request([
				span("browser.page_load", common([kv("browser.referrer.origin", s("https://news.example.org")), kv("browser.utm.campaign", s("spring"))])),
				span("browser.page_view", common([kv("browser.engagement.time_ms", { intValue: "42000" }), kv("browser.engagement.scroll_depth_pct", { intValue: "80" }), kv("browser.sections", s("hero:0:3000"))])),
				span("HTTP GET", common()),
			]),
			ctx
		);
		expect(views).toHaveLength(2);
		const [start, view] = views;
		expect(start).toMatchObject({ record: "start", view_kind: "page_load", referrer_origin: "https://news.example.org", utm_campaign: "spring", engaged_ms: 0, database_config_id: "cfg_a", project_id: "proj_a" });
		expect(view).toMatchObject({ record: "view", engaged_ms: 42000, scroll_depth: 80, sections: "hero:0:3000", referrer_origin: "", utm_campaign: "" });
		expect(view).toMatchObject({ device: "mobile", browser: "firefox", os: "ios", service: "shop-web", country: "DE", client_ip: "", client_network: "203.0.113.0/24", visitor_id: null, browser_fp: null, consent: 0 });
		expect(view.started_at).toBe(NOW - 60_000);
		expect(view.reported_at).toBe(NOW);
	});

	it("takes the visitor id and fingerprint only with consent, and links them", () => {
		const consented = extractPageViews(request([span("browser.page_view", common([kv("consent.analytics", { boolValue: true }), kv("visitor.id", s(VISITOR)), kv("browser.fingerprint", s("0123456789abcdef"))]))]), ctx);
		expect(consented.views[0]).toMatchObject({ visitor_id: VISITOR, browser_fp: "0123456789abcdef", consent: 1 });
		const conf = (a: string, b: string) => consented.links.find((l) => l.a_kind === a && l.b_kind === b)?.confidence;
		expect(conf("visitor_id", "session")).toBe("certain");
		expect(conf("browser_fp", "ip")).toBe("high");
		expect(conf("session", "ip")).toBe("low");

		const anonymous = extractPageViews(request([span("browser.page_view", common([kv("visitor.id", s(VISITOR))]))]), ctx);
		expect(anonymous.views[0].visitor_id).toBeNull();
		expect(anonymous.links.map((l) => `${l.a_kind}>${l.b_kind}`).sort()).toEqual(["ip>session", "session>ip"]);
		expect(anonymous.links[0]).toMatchObject({ day: "2026-11-09", database_config_id: "cfg_a", project_id: "proj_a", hits: 1 });
	});

	it("keeps the full address only when retention allows it", () => {
		const { views, links } = extractPageViews(request([span("browser.page_view", common())]), { ...ctx, ipStorage: "address" });
		expect(views[0]).toMatchObject({ client_ip: "203.0.113.77", client_network: "203.0.113.0/24" });
		expect(links.some((l) => l.a_kind === "ip" && l.a_value === "203.0.113.77")).toBe(true);
	});

	it("makes nothing from a request without page spans, or from malformed ids", () => {
		expect(extractPageViews(request([span("HTTP GET", common())]), ctx)).toEqual({ views: [], links: [] });
		expect(extractPageViews(request([span("browser.page_view", [kv("session.id", s("nope")), kv("browser.page_view.id", s("c".repeat(16))), kv("browser.page.path", s("/"))])]), ctx).views).toEqual([]);
		expect(extractPageViews({}, ctx)).toEqual({ views: [], links: [] });
	});

	it("de-duplicates links seen twice in one request", () => {
		const { links } = extractPageViews(request([span("browser.page_load", common()), span("browser.page_view", common(), NOW + 5)]), ctx);
		expect(links).toHaveLength(2);
		expect(links[0]).toMatchObject({ hits: 2, first_seen: NOW, last_seen: NOW + 5 });
	});
});

describe("countryFrom", () => {
	it("believes only the header the deployment names", () => {
		const headers = new Headers({ "cloudfront-viewer-country": "fr", "cf-ipcountry": "US" });
		expect(countryFrom(headers, {})).toBeNull();
		expect(countryFrom(headers, { SHIELD360_GEO_COUNTRY_HEADER: "CloudFront-Viewer-Country" })).toBe("FR");
		expect(countryFrom(new Headers({ "cf-ipcountry": "XX" }), { SHIELD360_GEO_COUNTRY_HEADER: "cf-ipcountry" })).toBeNull();
		expect(countryFrom(new Headers({ "cf-ipcountry": "<script>" }), { SHIELD360_GEO_COUNTRY_HEADER: "cf-ipcountry" })).toBeNull();
	});
});
