/**
 * @jest-environment jsdom
 *
 * SHIELD: drill-down (drill3) — where the last Security figures open: a
 * client-type segment, a country, a trap column, a malicious-attack figure,
 * a live-map facet, a violation by its feed id and a violation by its feed id.
 */
import { clientTypeHref } from "@/components/(playground)/security/ai-defense/panels";
import { requestMatches } from "@/components/(playground)/security/live/live-detail";
import { countryHref, trapBucketHref } from "@/components/(playground)/security/overview/security-overview";
import { attackEventsHref } from "@/components/(playground)/security/command-center/malicious-panel";
import { parseViolationRef } from "@/components/(playground)/compliance/violations-feed";
import type { DetailRequest } from "@/lib/security/live/detail";

describe("Security drill targets", () => {
	it("a client-type segment opens the Edge kinds it counts, or the inbound agents (#30)", () => {
		expect(clientTypeHref("human")).toBe("/security/waf?kind=browser");
		expect(clientTypeHref("unverified_automation")).toBe("/security/waf?kind=bot%2Cscanner%2Ctool");
		expect(clientTypeHref("verified_agent")).toBe("/agent-authorization?view=inbound");
	});

	it("a country opens its events; an unknown one opens nothing (#34)", () => {
		expect(countryHref("de")).toBe("/security/waf?country=DE&window=24h");
		expect(countryHref("unknown")).toBeNull();
	});

	it("a trap column opens that column's decoy events (#34)", () => {
		const buckets = [{ at: "2026-11-19T10:00:00.000Z" }, { at: "2026-11-19T10:05:00.000Z" }];
		expect(trapBucketHref(buckets, buckets[0].at)).toBe("/security/waf?from=2026-11-19T10%3A00%3A00.000Z&to=2026-11-19T10%3A05%3A00.000Z&category=decoy");
		expect(trapBucketHref(buckets, "2026-01-01T00:00:00Z")).toBeNull();
	});

	it("a malicious-attack figure opens that attack's events over the panel's window", () => {
		expect(attackEventsHref({ attack: "sqli", from: "2026-11-19T00:00:00Z", to: "2026-11-20T00:00:00Z" }, "blocked")).toBe("/security/waf?attack=sqli&decision=blocked&from=2026-11-19T00%3A00%3A00Z&to=2026-11-20T00%3A00%3A00Z");
		expect(attackEventsHref({ attack: null, from: "a", to: "b" })).toBe("/security/waf?from=a&to=b");
	});

	it("a live-map facet narrows the newest requests to those with its value", () => {
		const r = { route: "/login", attacks: ["sqli"], wafRules: ["942100"], status: 403, method: "POST", country: "DE", kind: "bot", userAgent: "curl", path: "/login", client: "203.0.113.0/24" } as unknown as DetailRequest;
		expect(requestMatches(r, "route", "/login\u0001shop")).toBe(true);
		expect(requestMatches(r, "attack", "sqli")).toBe(true);
		expect(requestMatches(r, "wafRule", "942100")).toBe(true);
		expect(requestMatches(r, "status", "403")).toBe(true);
		expect(requestMatches(r, "method", "GET")).toBe(false);
	});

	it("a violation link names its record by feed id (#19)", () => {
		expect(parseViolationRef("guard:ev_1")).toEqual({ kind: "guard", id: "ev_1" });
		expect(parseViolationRef("injection:ev_2")).toEqual({ kind: "injection", id: "ev_2" });
		expect(parseViolationRef("a".repeat(32))).toEqual({ kind: "sequence", id: "a".repeat(32) });
		expect(parseViolationRef("guard:../x")).toBeNull();
		expect(parseViolationRef("")).toBeNull();
	});

});
