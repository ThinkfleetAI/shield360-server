/**
 * @jest-environment node
 *
 * SHIELD: protection setup — a step is done only when a report proves it,
 * never because a setting says so, and unknown (not "to do") when the role
 * or a failed read hides the evidence.
 */
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { raspSetup, setupDone, wafSetup } from "@/lib/security/protection/setup";
import type { ProtectionApp, ProtectionOverview, ProtectionRoute } from "@/lib/security/protection/shared";

const route = (over: Partial<ProtectionRoute>): ProtectionRoute => ({ route: "shop", mode: "monitor", source: "environment", apply: "applied", lastReported: null, ...over });
const app = (over: Partial<ProtectionApp>): ProtectionApp => ({ app: "shop", overall: "monitor", waf: null, rasp: null, blocked24h: 0, wouldBlock24h: 0, ...over });
const waf = (routes: ProtectionRoute[]) => ({ effective: "monitor" as const, source: null, apply: null, lastReported: null, routes });
const rasp = (effective: "block" | "partial" | "monitor" | "off" | "none", apply: "applied" | "not_reachable" | null = "applied") => ({ status: "monitor" as never, effective, source: null, apply, lastReported: null });
const overview = (apps: ProtectionApp[], over: Partial<ProtectionOverview> = {}): ProtectionOverview => ({
	apps,
	totals: { protected: 0, monitor: 0, block: 0, notReporting: 0, unprotected: 0, blocks24h: 0 },
	unenrolled: [],
	restricted: [],
	unavailable: [],
	activityRead: true,
	generatedAt: "2026-11-16T00:00:00Z",
	...over,
});
const instance = (status: EdgeInstanceRow["status"]) => ({ status }) as EdgeInstanceRow;

describe("WAF setup", () => {
	it("is all to do with no Edge and no routes", () => {
		expect(wafSetup(overview([]), [])).toMatchObject({ install: "todo", monitor: "todo", block: "todo" });
	});

	it("counts Edge as installed only when an instance is active or a route reports", () => {
		expect(wafSetup(overview([]), [instance("revoked"), instance("never")]).install).toBe("todo");
		expect(wafSetup(overview([]), [instance("active")]).install).toBe("done");
		expect(wafSetup(overview([app({ waf: waf([route({})]) })]), null).install).toBe("done");
	});

	it("does not count a route that is set to block but not reaching Edge", () => {
		const s = wafSetup(overview([app({ waf: waf([route({ mode: "block", apply: "not_reachable" }), route({ mode: "block", apply: "not_enrolled" })]) })]), [instance("active")]);
		expect(s).toMatchObject({ install: "done", monitor: "todo", block: "todo" });
	});

	it("is done step by step as routes report in monitor, then block", () => {
		expect(wafSetup(overview([app({ waf: waf([route({ mode: "monitor" })]) })]), [instance("active")])).toMatchObject({ monitor: "done", block: "todo" });
		expect(wafSetup(overview([app({ waf: waf([route({ mode: "block" })]) })]), [instance("active")])).toMatchObject({ monitor: "done", block: "done" });
		expect(wafSetup(overview([app({ waf: waf([route({ mode: "off" })]) })]), [instance("active")]).monitor).toBe("todo");
	});

	it("says unknown, not to do, when the role cannot read the firewall", () => {
		expect(wafSetup(overview([], { restricted: ["waf"] }), null)).toMatchObject({ install: "unknown", monitor: "unknown", block: "unknown" });
		expect(wafSetup(null, [instance("active")])).toMatchObject({ install: "done", monitor: "unknown", block: "unknown" });
	});

	it("names Edge seen but never enrolled", () => {
		expect(wafSetup(overview([], { unenrolled: [{ name: "edge-1", routes: [], lastSeen: "" }] }), []).unenrolled).toEqual(["edge-1"]);
	});
});

describe("RASP setup", () => {
	it("is all to do when no app reports", () => {
		expect(raspSetup(overview([app({ rasp: rasp("monitor", "not_reachable") }), app({ rasp: rasp("none", null) })]))).toMatchObject({ sdk: "todo", monitor: "todo", block: "todo", blockApp: null });
	});

	it("needs protection on, not just the SDK, for monitor", () => {
		expect(raspSetup(overview([app({ rasp: rasp("off") })]))).toMatchObject({ sdk: "done", monitor: "todo", block: "todo" });
	});

	it("names the app monitor let the most through as the one to switch first", () => {
		const s = raspSetup(overview([app({ app: "a", rasp: rasp("monitor"), wouldBlock24h: 1 }), app({ app: "b", rasp: rasp("monitor"), wouldBlock24h: 5 })]));
		expect(s).toMatchObject({ sdk: "done", monitor: "done", block: "todo", blockApp: "b" });
	});

	it("counts blocking one attack type as blocking", () => {
		expect(raspSetup(overview([app({ rasp: rasp("partial") })])).block).toBe("done");
		expect(raspSetup(overview([app({ rasp: rasp("block") })])).blockApp).toBeNull();
	});

	it("says unknown when runtime protection cannot be read", () => {
		expect(raspSetup(overview([], { unavailable: ["runtime"] }))).toMatchObject({ sdk: "unknown", monitor: "unknown", block: "unknown" });
		expect(raspSetup(null).sdk).toBe("unknown");
	});
});

it("counts the steps done", () => {
	expect(setupDone(["done", "todo", "unknown", "done"])).toBe(2);
});
