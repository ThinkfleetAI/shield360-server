/**
 * @jest-environment node
 *
 * SHIELD: browser monitoring (RUM) — what the ingest keeps of a browser's
 * export: allow-listed records and attributes, cleaned URLs and text, a
 * rebuilt resource, and nothing of session replay.
 */
import { cleanUrl, maskPath, sanitizeBrowserRequest, scrubText, mayStoreReplay, MAX_ITEMS } from "@/lib/platform/browser-rum/sanitize";

const NOW = Date.UTC(2026, 10, 9, 12);
const ns = (ms: number) => `${ms}000000`;
const s = (v: string) => ({ stringValue: v });
const kv = (key: string, value: unknown) => ({ key, value });
const TRACE = "a".repeat(32);
const SPAN = "b".repeat(16);
const policy = { keyId: "key_1", queryParams: ["page"], now: NOW };

const attrsOf = (list: { key: string; value: Record<string, unknown> }[]) => Object.fromEntries(list.map((a) => [a.key, Object.values(a.value)[0]]));

function traces(spans: unknown[], resource: unknown[] = [kv("service.name", s("shop-web"))]) {
	return { resourceSpans: [{ resource: { attributes: resource }, scopeSpans: [{ scope: { name: "x" }, spans }] }] } as Record<string, any>;
}
function logs(records: unknown[]) {
	return { resourceLogs: [{ resource: { attributes: [kv("service.name", s("shop-web"))] }, scopeLogs: [{ logRecords: records }] }] } as Record<string, any>;
}
const span = (patch: Record<string, unknown> = {}) => ({ traceId: TRACE, spanId: SPAN, name: "HTTP GET", kind: 3, startTimeUnixNano: ns(NOW - 1000), endTimeUnixNano: ns(NOW - 900), attributes: [], ...patch });

describe("URLs and text", () => {
	it("strips query strings except allowed parameters, and fragments and credentials", () => {
		expect(cleanUrl("https://u:p@shop.example.com/a/b?page=2&token=SECRET#x", ["page"])).toBe("https://shop.example.com/a/b?page=2");
		expect(cleanUrl("https://shop.example.com/a?token=SECRET", [])).toBe("https://shop.example.com/a");
		expect(cleanUrl("javascript:alert(1)", [])).toBeNull();
	});

	it("masks id-like path segments", () => {
		expect(maskPath("/orders/1234/items/3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b")).toBe("/orders/:id/items/:id");
		expect(maskPath("/u/jane@example.com/settings")).toBe("/u/:id/settings");
		expect(maskPath("/reset/aB3dE5fG7hJ9kL1mN3pQ5rS?x=1")).toBe("/reset/:id");
		expect(maskPath("/app#/orders/42")).toBe("/app#/orders/:id");
		expect(maskPath("/pricing")).toBe("/pricing");
	});

	it("cleans URLs, emails and long numbers in error text", () => {
		const out = scrubText("Failed for jane@example.com order 98765432 at https://shop.example.com/pay/77?session=abc:3:9", [], 1000);
		expect(out).toBe("Failed for [email] order [number] at https://shop.example.com/pay/:id:3:9");
	});
});

describe("sanitizeBrowserRequest", () => {
	it("keeps browser spans with allow-listed attributes and cleaned URLs", () => {
		const req = traces([
			span({
				parentSpanId: "C".repeat(16),
				attributes: [
					kv("url.full", s("https://shop.example.com/orders/991?page=3&email=a%40b.com")),
					kv("browser.page.path", s("/orders/991")),
					kv("http.response.status_code", { intValue: "200" }),
					kv("http.request.body", s("card=on-file")),
					kv("user.email", s("jane@example.com")),
					kv("session.id", s("f".repeat(32))),
				],
				events: [{ name: "x" }],
				status: { code: 2, message: "secret text" },
			}),
		]);
		expect(sanitizeBrowserRequest("traces", req, policy)).toEqual({ kept: 1, dropped: 0 });
		const [kept] = req.resourceSpans[0].scopeSpans[0].spans;
		expect(attrsOf(kept.attributes)).toEqual({ "url.full": "https://shop.example.com/orders/:id?page=3", "browser.page.path": "/orders/:id", "http.response.status_code": "200", "session.id": "f".repeat(32) });
		expect(kept.parentSpanId).toBe("c".repeat(16));
		expect(kept.events).toBeUndefined();
		expect(kept.status).toEqual({ code: 2 });
	});

	it("rebuilds the resource: marks it browser, tags the key and drops anything else", () => {
		const req = traces([span()], [kv("service.name", s("shop-web")), kv("shield360.source", s("server")), kv("shield360.browser_key_id", s("forged")), kv("shield360.collector.id", s("c1")), kv("host.name", s("laptop-of-jane")), kv("browser.name", s("chrome"))]);
		sanitizeBrowserRequest("traces", req, policy);
		expect(attrsOf(req.resourceSpans[0].resource.attributes)).toEqual({ "service.name": "shop-web", "browser.name": "chrome", "shield360.source": "browser", "shield360.browser_key_id": "key_1" });
	});

	it("names a resource without a valid service", () => {
		const req = traces([span()], [kv("service.name", s("<script>"))]);
		sanitizeBrowserRequest("traces", req, policy);
		expect(attrsOf(req.resourceSpans[0].resource.attributes)["service.name"]).toBe("browser-app");
	});

	it("drops spans that are not browser spans, have bad ids, or stray times", () => {
		const req = traces([
			span({ name: "db.query" }),
			span({ traceId: "nothex" }),
			span({ startTimeUnixNano: ns(NOW - 30 * 86_400_000), endTimeUnixNano: ns(NOW - 30 * 86_400_000) }),
			span({ startTimeUnixNano: ns(NOW), endTimeUnixNano: ns(NOW - 10) }),
			span({ name: "browser.page_load", kind: 3 }),
		]);
		expect(sanitizeBrowserRequest("traces", req, policy)).toEqual({ kept: 1, dropped: 4 });
		expect(req.resourceSpans[0].scopeSpans[0].spans[0]).toMatchObject({ name: "browser.page_load", kind: 1 });
	});

	it("caps the records kept per request", () => {
		const req = traces(Array.from({ length: MAX_ITEMS + 5 }, () => span()));
		expect(sanitizeBrowserRequest("traces", req, policy)).toEqual({ kept: MAX_ITEMS, dropped: 5 });
	});

	it("keeps Web Vitals and errors, scrubbed, and drops other logs and session replay", () => {
		expect(mayStoreReplay()).toBe(false);
		const req = logs([
			{ timeUnixNano: ns(NOW), eventName: "browser.web_vital", attributes: [kv("web_vital.name", s("LCP")), kv("web_vital.value", { intValue: 2300 }), kv("web_vital.rating", s("good")), kv("browser.page.path", s("/p/123"))] },
			{ timeUnixNano: ns(NOW), eventName: "browser.web_vital", attributes: [kv("web_vital.name", s("BOGUS")), kv("web_vital.value", { intValue: 1 })] },
			{
				timeUnixNano: ns(NOW),
				eventName: "browser.error",
				body: s("raw body with jane@example.com"),
				attributes: [kv("exception.type", s("TypeError")), kv("exception.message", s("x for jane@example.com")), kv("exception.stacktrace", s("at https://shop.example.com/app.js?v=1:1:2")), kv("dom.value", s("typed password"))],
				traceId: TRACE,
				spanId: SPAN,
			},
			{ timeUnixNano: ns(NOW), eventName: "browser.replay", attributes: [kv("replay.chunk", s("{}"))] },
			{ timeUnixNano: ns(NOW), eventName: "app.log", body: s("anything") },
		]);
		expect(sanitizeBrowserRequest("logs", req, policy)).toEqual({ kept: 2, dropped: 3 });
		const [vital, error] = req.resourceLogs[0].scopeLogs[0].logRecords;
		expect(attrsOf(vital.attributes)).toEqual({ "event.name": "browser.web_vital", "web_vital.name": "LCP", "web_vital.value": "2300", "web_vital.rating": "good", "browser.page.path": "/p/:id" });
		expect(vital.body).toBeUndefined();
		expect(attrsOf(error.attributes)).toEqual({ "event.name": "browser.error", "exception.type": "TypeError", "exception.message": "x for [email]", "exception.stacktrace": "at https://shop.example.com/app.js:1:2" });
		expect(error.body).toEqual({ stringValue: "x for [email]" });
		expect(error).toMatchObject({ severityText: "ERROR", severityNumber: 17, traceId: TRACE, spanId: SPAN });
		expect(JSON.stringify(req)).not.toContain("jane@example.com");
		expect(JSON.stringify(req)).not.toContain("typed password");
	});

	it("leaves an empty request when nothing is allowed", () => {
		const req = logs([{ timeUnixNano: ns(NOW), eventName: "browser.replay" }]);
		sanitizeBrowserRequest("logs", req, policy);
		expect(req).toEqual({ resourceLogs: [] });
	});
});
