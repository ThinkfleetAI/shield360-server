/**
 * @jest-environment node
 *
 * SHIELD: web analytics — what the browser ingest keeps of the Web SDK's
 * engagement, acquisition and identity attributes: the page view summary
 * span, sections rebuilt from clean names, the referrer as an origin, UTM
 * values capped and dropped with an "@", and the visitor id (a UUID) and
 * fingerprint (short hex) only on records that carry analytics consent.
 */
import { cleanSections, MAX_SECTIONS, MAX_UTM, sanitizeBrowserRequest } from "@/lib/platform/browser-rum/sanitize";

const NOW = Date.UTC(2026, 10, 9, 12);
const ns = (ms: number) => `${ms}000000`;
const s = (v: string) => ({ stringValue: v });
const kv = (key: string, value: unknown) => ({ key, value });
const policy = { keyId: "key_1", queryParams: [], now: NOW };
const VISITOR = "3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b";
const FP = "0123456789abcdef";

const attrsOf = (list: { key: string; value: Record<string, unknown> }[]) => Object.fromEntries(list.map((a) => [a.key, Object.values(a.value)[0]]));

function traces(spans: unknown[]) {
	return { resourceSpans: [{ resource: { attributes: [kv("service.name", s("shop-web"))] }, scopeSpans: [{ spans }] }] } as Record<string, any>;
}
function logs(records: unknown[]) {
	return { resourceLogs: [{ resource: { attributes: [] }, scopeLogs: [{ logRecords: records }] }] } as Record<string, any>;
}
const span = (name: string, attributes: unknown[]) => ({ traceId: "a".repeat(32), spanId: "b".repeat(16), name, kind: 1, startTimeUnixNano: ns(NOW - 5000), endTimeUnixNano: ns(NOW), attributes });
const keptSpan = (req: Record<string, any>) => req.resourceSpans[0]?.scopeSpans[0].spans[0];

const COMMON = [kv("session.id", s("f".repeat(32))), kv("browser.page_view.id", s("c".repeat(16))), kv("browser.page.path", s("/pricing"))];

describe("the page view summary", () => {
	it("keeps browser.page_view with engagement, scroll depth and sections", () => {
		const req = traces([
			span("browser.page_view", [
				...COMMON,
				kv("browser.page_view.kind", s("page_load")),
				kv("browser.engagement.time_ms", { intValue: "42000" }),
				kv("browser.engagement.scroll_depth_pct", { intValue: 80 }),
				kv("browser.sections", s("hero:0:3000,pricing:1200:9000")),
				kv("browser.sections.viewed", { intValue: 2 }),
			]),
		]);
		expect(sanitizeBrowserRequest("traces", req, policy)).toEqual({ kept: 1, dropped: 0 });
		const a = attrsOf(keptSpan(req).attributes);
		expect(keptSpan(req).name).toBe("browser.page_view");
		expect(a).toMatchObject({ "browser.engagement.time_ms": "42000", "browser.engagement.scroll_depth_pct": "80", "browser.sections": "hero:0:3000,pricing:1200:9000", "browser.sections.viewed": "2" });
	});

	it("drops engagement values out of range", () => {
		const req = traces([span("browser.page_view", [...COMMON, kv("browser.engagement.time_ms", { intValue: -1 }), kv("browser.engagement.scroll_depth_pct", { intValue: 140 }), kv("browser.sections.viewed", { intValue: 900 })])]);
		sanitizeBrowserRequest("traces", req, policy);
		const a = attrsOf(keptSpan(req).attributes);
		expect(a["browser.engagement.time_ms"]).toBeUndefined();
		expect(a["browser.engagement.scroll_depth_pct"]).toBeUndefined();
		expect(a["browser.sections.viewed"]).toBeUndefined();
	});

	it("rebuilds sections from clean names and whole numbers only, capped", () => {
		expect(cleanSections("hero:0:10,pri<script>cing:5:6,bad:x:1,neg:-1:2,hero:9:9,toolong" + "x".repeat(60) + ":1:1")).toBe(`hero:0:10,pri_script_cing:5:6,toolong${"x".repeat(33)}:1:1`);
		expect(cleanSections("a:b:c,::,")).toBeNull();
		expect(cleanSections("x:1:1:1,y:99999999999:1")).toBeNull();
		const many = Array.from({ length: 80 }, (_, i) => `s${i}:${i}:1`).join(",");
		expect(cleanSections(many)?.split(",")).toHaveLength(MAX_SECTIONS);
	});
});

describe("acquisition", () => {
	it("keeps the referrer as an origin and UTM values without an @, capped", () => {
		const req = traces([
			span("browser.page_load", [
				...COMMON,
				kv("browser.referrer.origin", s("https://news.example.org/path?q=secret")),
				kv("browser.utm.source", s("newsletter")),
				kv("browser.utm.medium", s("x".repeat(300))),
				kv("browser.utm.campaign", s("jane@example.com")),
				kv("browser.utm.term", s("bad\u0007value")),
				kv("browser.utm.content", s("   ")),
			]),
		]);
		sanitizeBrowserRequest("traces", req, policy);
		const a = attrsOf(keptSpan(req).attributes);
		expect(a["browser.referrer.origin"]).toBe("https://news.example.org");
		expect(a["browser.utm.source"]).toBe("newsletter");
		expect(a["browser.utm.medium"]).toHaveLength(MAX_UTM);
		expect(a["browser.utm.campaign"]).toBeUndefined();
		expect(a["browser.utm.term"]).toBeUndefined();
		expect(a["browser.utm.content"]).toBeUndefined();
	});

	it("refuses a referrer that is not http(s)", () => {
		const req = traces([span("browser.page_load", [...COMMON, kv("browser.referrer.origin", s("javascript:alert(1)"))])]);
		sanitizeBrowserRequest("traces", req, policy);
		expect(attrsOf(keptSpan(req).attributes)["browser.referrer.origin"]).toBeUndefined();
	});
});

describe("consent and identity", () => {
	it("keeps the visitor id and fingerprint with consent, lower-cased", () => {
		const req = traces([span("browser.page_view", [...COMMON, kv("consent.analytics", { boolValue: true }), kv("consent.source", s("api")), kv("visitor.id", s(VISITOR.toUpperCase())), kv("browser.fingerprint", s(FP))])]);
		sanitizeBrowserRequest("traces", req, policy);
		expect(attrsOf(keptSpan(req).attributes)).toMatchObject({ "consent.analytics": true, "consent.source": "api", "visitor.id": VISITOR, "browser.fingerprint": FP });
	});

	it("drops them without consent, whatever the page sent", () => {
		for (const consent of [[kv("consent.analytics", { boolValue: false })], [], [kv("consent.analytics", s("true"))]]) {
			const req = traces([span("browser.page_view", [...COMMON, ...consent, kv("visitor.id", s(VISITOR)), kv("browser.fingerprint", s(FP))])]);
			sanitizeBrowserRequest("traces", req, policy);
			const a = attrsOf(keptSpan(req).attributes);
			expect(a["visitor.id"]).toBeUndefined();
			expect(a["browser.fingerprint"]).toBeUndefined();
		}
	});

	it("drops a visitor id that is not a UUID and a fingerprint that is not short hex", () => {
		const req = traces([span("browser.page_view", [...COMMON, kv("consent.analytics", { boolValue: true }), kv("visitor.id", s("jane@example.com")), kv("browser.fingerprint", s("z".repeat(16))), kv("consent.source", s("Robert'); DROP"))])]);
		sanitizeBrowserRequest("traces", req, policy);
		const a = attrsOf(keptSpan(req).attributes);
		expect(a["visitor.id"]).toBeUndefined();
		expect(a["browser.fingerprint"]).toBeUndefined();
		expect(a["consent.source"]).toBeUndefined();
		const long = traces([span("browser.page_view", [...COMMON, kv("consent.analytics", { boolValue: true }), kv("browser.fingerprint", s("a".repeat(64)))])]);
		sanitizeBrowserRequest("traces", long, policy);
		expect(attrsOf(keptSpan(long).attributes)["browser.fingerprint"]).toBeUndefined();
	});

	it("applies the same consent rule to log records", () => {
		const req = logs([
			{ timeUnixNano: ns(NOW - 10), eventName: "browser.web_vital", attributes: [...COMMON, kv("web_vital.name", s("LCP")), kv("web_vital.value", { doubleValue: 1200 }), kv("visitor.id", s(VISITOR))] },
			{ timeUnixNano: ns(NOW - 10), eventName: "browser.web_vital", attributes: [...COMMON, kv("web_vital.name", s("LCP")), kv("web_vital.value", { doubleValue: 1200 }), kv("consent.analytics", { boolValue: true }), kv("visitor.id", s(VISITOR))] },
		]);
		sanitizeBrowserRequest("logs", req, policy);
		const [without, withConsent] = req.resourceLogs[0].scopeLogs[0].logRecords.map((r: any) => attrsOf(r.attributes));
		expect(without["visitor.id"]).toBeUndefined();
		expect(withConsent["visitor.id"]).toBe(VISITOR);
	});
});
