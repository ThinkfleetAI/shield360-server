import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { emptyEdgeWaf, emptyRouteSettings, type EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { countEdgeInstances, groupWafRoutes, wafRouteStates } from "@/lib/platform/edge/waf-status";

// SHIELD: WAF & RASP — the status reads settings the way Edge applies them
// (cli/internal/edge/platform_waf.go effectiveWAF).

const instance = (over: Partial<EdgeInstanceRow>): EdgeInstanceRow =>
	({ id: "i", deviceId: "d", name: "edge", version: "1", health: "ok", policyVersion: "", routes: [], counters: {}, enrolledAt: "", lastSeenAt: null, revokedAt: null, status: "active", ...over }) as EdgeInstanceRow;

const waf = (over: Partial<EdgeWafSettings>): EdgeWafSettings => ({ ...emptyEdgeWaf(), ...over });

describe("wafRouteStates", () => {
	it("applies the defaults to a reported route without its own values", () => {
		const settings = waf({ defaults: { ...emptyRouteSettings(), enabled: true, mode: "block" } });
		expect(wafRouteStates(settings, [instance({ routes: [{ name: "web", ai: false }] })])).toEqual([{ route: "web", enabled: true, mode: "block" }]);
	});

	it("replaces the defaults whole for a route with a value of its own, as Edge does", () => {
		const settings = waf({ defaults: { ...emptyRouteSettings(), enabled: true, mode: "monitor" }, routes: { api: { ...emptyRouteSettings(), mode: "block" } } });
		// enabled does not come from the defaults: the instance's file decides.
		expect(wafRouteStates(settings, [])).toEqual([{ route: "api", enabled: null, mode: "block" }]);
	});

	it("treats a route entry with nothing set as no entry, since it never reaches Edge", () => {
		const settings = waf({ defaults: { ...emptyRouteSettings(), enabled: true, mode: "block" }, routes: { api: emptyRouteSettings() } });
		expect(wafRouteStates(settings, [])).toEqual([{ route: "api", enabled: true, mode: "block" }]);
	});

	it("leaves out AI routes and revoked instances, and sorts", () => {
		const instances = [
			instance({ routes: [{ name: "zeta", ai: false }, { name: "openai", ai: true, vendor: "openai" }] }),
			instance({ status: "revoked", routes: [{ name: "gone", ai: false }] }),
			instance({ routes: [{ name: "alpha", ai: false }] }),
		];
		expect(wafRouteStates(emptyEdgeWaf(), instances).map((s) => s.route)).toEqual(["alpha", "zeta"]);
	});
});

describe("groupWafRoutes", () => {
	it("says off before any mode, and calls a missing mode the instance's file", () => {
		expect(
			groupWafRoutes([
				{ route: "a", enabled: true, mode: "block" },
				{ route: "b", enabled: null, mode: "monitor" },
				{ route: "c", enabled: false, mode: "block" },
				{ route: "d", enabled: null, mode: null },
			])
		).toEqual({ block: ["a"], monitor: ["b"], off: ["c"], file: ["d"] });
	});
});

describe("countEdgeInstances", () => {
	const now = Date.parse("2026-11-22T12:00:00Z");
	const ago = (ms: number) => new Date(now - ms).toISOString();
	it("counts by status and leaves out revoked instances", () => {
		const statuses = ["active", "active", "stale", "never", "revoked"] as EdgeInstanceRow["status"][];
		expect(countEdgeInstances(statuses.map((status) => instance({ status, lastSeenAt: ago(60_000), enrolledAt: ago(60_000) })), now)).toEqual({ active: 2, stale: 1, never: 1, old: 0 });
	});

	// SHIELD: Edge instances page — dead pods from earlier restarts are old, not stale.
	it("counts instances silent for over an hour as old, so the summary reports what runs", () => {
		const dead = Array.from({ length: 91 }, () => instance({ status: "stale", lastSeenAt: ago(3 * 60 * 60_000) }));
		const rows = [instance({ status: "active", lastSeenAt: ago(60_000) }), instance({ status: "active", lastSeenAt: ago(60_000) }), ...dead, instance({ status: "revoked", revokedAt: ago(1) })];
		expect(countEdgeInstances(rows, now)).toEqual({ active: 2, stale: 0, never: 0, old: 91 });
	});
});
