/**
 * @jest-environment node
 *
 * SHIELD: drill-down (drill3) — the Security reads and links behind the last
 * dead ends: a RASP group's own events, Edge events by client kind and
 * country, a window-held Investigate chip, and the request around a Defend
 * event. Every filter is validated and bound; the tenant filter stays.
 */
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { intelligenceDataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { getRaspAttacks, raspAttackQueries } from "@/lib/security/rasp/attacks";
import { raspAttackFilters, raspGroupEventsHref, RASP_GROUP_EVENTS_LIMIT } from "@/lib/security/rasp/attacks-shared";
import { isValidAppName } from "@/lib/security/app-identity";
import { buildWafQueries, parseRuntimeFilters } from "@/lib/security/runtime-events/shared";
import { appRequestsAroundHref, wafWindowHref } from "@/lib/security/drill/record-links";
import { sandboxDecisionHref } from "@/lib/detections/unified";
import { ttbBin } from "@/lib/security/overview/shared";


const WINDOW = { start: new Date("2026-11-19T00:00:00Z"), end: new Date("2026-11-20T00:00:00Z") };
const collector = intelligenceDataCollector as jest.Mock;

describe("a RASP group's events (#20)", () => {
	it("are asked for only with the whole group: app, attack and route (which may be empty)", () => {
		expect(raspAttackFilters({ app: "shop", attack: "sql_injection", route: "/login", events: true }, isValidAppName)).toEqual({ app: "shop", attack: "sql_injection", route: "/login", events: true });
		expect(raspAttackFilters({ app: "shop", attack: "sql_injection", route: "", events: true }, isValidAppName).events).toBe(true);
		expect(raspAttackFilters({ app: "shop", route: "/login", events: true }, isValidAppName).events).toBeUndefined();
		expect(raspAttackFilters({ app: "shop", attack: "sql_injection", events: true }, isValidAppName).events).toBeUndefined();
		expect(raspAttackFilters({ app: "shop", attack: "sql_injection", route: "/a\u0000b", events: true }, isValidAppName).route).toBeUndefined();
		expect(raspAttackFilters({ route: "x".repeat(513) }, isValidAppName).route).toBeUndefined();
	});

	it("bind the route, keep the tenant filter, and never read an input or a snippet", () => {
		const q = raspAttackQueries("cfg_a", WINDOW, { app: "shop", attack: "sql_injection", route: "/login'--", events: true });
		expect(q.events).toContain(tenantPredicate("cfg_a"));
		expect(q.events).toContain("route = {route:String}");
		expect(q.events).not.toContain("'--");
		expect(q.events).not.toMatch(/snippet|input_key/);
		expect(q.events).toContain(`LIMIT ${RASP_GROUP_EVENTS_LIMIT + 1}`);
		expect(q.params.route).toBe("/login'--");
	});

	it("come back newest first, at most the limit, and say when there are more", async () => {
		collector.mockReset();
		const rows = Array.from({ length: RASP_GROUP_EVENTS_LIMIT + 1 }, (_, i) => ({ event_id: `e${i}`, at: "2026-11-19 10:00:00", decision: "blocked", method: "POST", rule: "sqli", sink: "db", count: 1, trace_id: "" }));
		collector.mockImplementation(({ query }: { query: string }) => Promise.resolve({ data: query.includes("ORDER BY occurred_at DESC") ? rows : [] }));
		const out = await getRaspAttacks("cfg_a", WINDOW, { app: "shop", attack: "sql_injection", route: "", events: true });
		expect(out.group?.events).toHaveLength(RASP_GROUP_EVENTS_LIMIT);
		expect(out.group?.truncated).toBe(true);
		const plain = await getRaspAttacks("cfg_a", WINDOW, { app: "shop" });
		expect(plain.group).toBeUndefined();
	});

	it("open from a row's link", () => {
		expect(raspGroupEventsHref({ app: "shop", route: "", attack: "sql_injection" }, "24h")).toBe("/security/rasp?app=shop&attack=sql_injection&route=&events=1&window=24h");
	});
});

describe("Edge events by client kind and country (#30, #32, #34)", () => {
	it("keeps only well-formed kinds and countries", () => {
		expect(parseRuntimeFilters(new URLSearchParams("kind=bot,scanner,tool&country=de"))).toMatchObject({ kind: "bot,scanner,tool", country: "DE" });
		const bad = parseRuntimeFilters(new URLSearchParams("kind=bot;drop&country=DEU"));
		expect(bad.kind).toBeUndefined();
		expect(bad.country).toBeUndefined();
	});

	it("binds them as parameters", () => {
		const q = buildWafQueries("otel_traces", WINDOW, { kind: "bot,scanner", country: "DE" }, 50);
		expect(q.list.sql).toContain("has({kinds:Array(String)}");
		expect(q.list.sql).toContain("{country:String}");
		expect(q.list.params).toMatchObject({ kinds: ["bot", "scanner"], country: "DE" });
	});
});

describe("links to the record", () => {
	it("a Defend event opens the app's requests in the minute around it (#26)", () => {
		const href = appRequestsAroundHref("shop", "2026-11-19T10:00:00.000Z")!;
		expect(href.startsWith("/logs/traces?")).toBe(true);
		const q = new URLSearchParams(href.split("?")[1]);
		expect(q.get("services")).toBe("shop");
		expect(q.get("ts")).toBe("2026-11-19T09:59:00.000Z");
		expect(q.get("te")).toBe("2026-11-19T10:01:00.000Z");
		expect(appRequestsAroundHref("", "2026-11-19T10:00:00Z")).toBeNull();
		expect(appRequestsAroundHref("shop", "not a time")).toBeNull();
	});

	it("a sandbox detection opens its decision: sandbox, decision, destination and time (#19)", () => {
		expect(sandboxDecisionHref({ sandboxId: "sb-1", decision: "deny", destinationHost: "evil.example", time: "2026-11-19T10:00:00Z" })).toBe(
			"/detections/sandbox?sandbox=sb-1&decision=deny&destination=evil.example&at=2026-11-19T10%3A00%3A00Z"
		);
		expect(sandboxDecisionHref({ sandboxId: "", decision: "", destinationHost: "", time: "" })).toBe("/detections/sandbox");
	});

	it("a block falls in the time-to-block bin it is drawn in", () => {
		expect(ttbBin(0)).toBe(0);
		expect(ttbBin(1e9)).toBeGreaterThan(0);
	});
	it("the security-events chip keeps its window and each network (#22)", () => {
		const span = { from: Date.parse("2026-11-19T00:00:00Z"), to: Date.parse("2026-11-19T06:00:00Z") };
		expect(wafWindowHref(span)).toBe("/security/waf?from=2026-11-19T00%3A00%3A00.000Z&to=2026-11-19T06%3A00%3A00.000Z");
		expect(wafWindowHref(span, { client: "203.0.113.0/24" })).toContain("client=203.0.113.0%2F24");
		expect(wafWindowHref({ from: 0, to: 40 * 86_400_000 })).toBe("/security/waf");
	});
});
