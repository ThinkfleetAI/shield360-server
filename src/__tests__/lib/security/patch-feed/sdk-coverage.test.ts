/**
 * @jest-environment node
 *
 * SHIELD: Known CVEs — which apps run the SDK and which run at all. All pure.
 *
 * Covers: a code-scan sighting of an app whose SDK reports at runtime gets
 * the SDK layers (class, patch, guard), an app with no SDK keeps no_sdk; a
 * code-scan target no running app matches is "code_only" and every layer says
 * not_running (never "not behind Edge" / "no SDK"); a service Edge serves
 * through a linked route is running and behind Edge; deployment is unknown
 * when which apps run could not be read; the Protect choice never contradicts
 * the coverage badge (needs_agent names a virtual patch, not_running,
 * unavailable); and splitCodeOnly takes code-only assets out without touching
 * the rest.
 */
import type { Advisory } from "@/lib/security/rasp/advisories";
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import { deploymentOf, matchExposures, sdkCovers, splitCodeOnly, withLayerState, type ComponentSighting, type LayerContext } from "@/lib/security/patch-feed/exposure";
import { protectChoice } from "@/lib/security/patch-feed/protect-choice";
import { promoteBlocker } from "@/lib/security/patch-feed/promote";

const NOW = new Date("2026-11-20T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();
const all = () => true;

const ADVISORY = (cwe?: string[], extra: Partial<Advisory> = {}): Advisory => ({
	id: "CVE-2026-1000",
	aliases: [],
	ecosystem: "npm",
	packages: ["orm"],
	severity: "high",
	title: "SQL injection in orm",
	ranges: [["1.0.0", "1.2.0"]],
	references: [],
	...(cwe ? { cwe } : {}),
	...extra,
});
const PACK: EdgeRulePack = { id: "orm-sqli", cve: "CVE-2026-1000", rules: ["SecRule ARGS \"@rx x\" \"id:88000001,phase:2,deny,msg:'orm'\""] } as EdgeRulePack;
const seen = (app: string, source?: "code_scan"): ComponentSighting => ({ app, ecosystem: "npm", name: "orm", version: "1.1.0", firstSeen: ago(10), lastSeen: ago(1), ...(source ? { source } : {}) });
const exposureOf = (cwe: string[] | undefined, sightings: ComponentSighting[], packs: EdgeRulePack[] = []) => matchExposures(sightings, { advisories: [ADVISORY(cwe)], packs, sdkRules: [] }, NOW)[0];

function ctx(over: Partial<LayerContext> = {}): LayerContext {
	return {
		edge: { rulePacks: [], overrides: {}, appRoutes: { "base316-api": ["base316-api"] }, routeMode: () => "block" },
		sdkMode: () => "block",
		sdkAttackMode: () => "block",
		flows: new Map(),
		sdkApps: new Set(["base316-api", "demo-api"]),
		runningApps: new Set(["base316-api", "demo-api", "base316"]),
		...over,
	};
}

describe("sdkCovers", () => {
	it("is a runtime report of the package, or the app's SDK reporting at all", () => {
		expect(sdkCovers({ sources: ["runtime"] })).toBe(true);
		expect(sdkCovers({})).toBe(true);
		expect(sdkCovers({ sources: ["code_scan"] })).toBe(false);
		expect(sdkCovers({ sources: ["code_scan"], sdkRunning: true })).toBe(true);
		expect(sdkCovers({ sources: ["code_scan"], sdkRunning: false })).toBe(false);
	});
});

describe("a code-scan sighting of an app that runs the SDK", () => {
	it("gets the SDK class layer in the app's mode, and the row is protected", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("base316-api", "code_scan")])], ctx());
		const a = e.assets[0];
		expect(a.sdkRunning).toBe(true);
		expect(a.deployment).toBe("running");
		expect(a.generic!.sdk).toMatchObject({ available: true, mode: "block" });
		expect(a.generic!.edge).toMatchObject({ available: true, mode: "block" });
		expect(protectChoice(e, a, all)).toEqual({ kind: "protected", layer: "sdk_class", mode: "block" });
	});

	it("lets promotion count the SDK as running for it", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("base316-api", "code_scan")])], ctx());
		const record = { id: "r1", advisory: e.advisory, asset: "base316-api", layer: "edge", mode: "monitor", modeSince: new Date(NOW.getTime() - 30 * 86_400_000), demotedAt: null } as unknown as Parameters<typeof promoteBlocker>[0];
		const reason = promoteBlocker(record, { ...e, kev: { dateAdded: null } }, { appRoutes: { "base316-api": ["base316-api"] }, stats: new Map(), decisions: [], excludedRuleIds: new Set() } as unknown as Parameters<typeof promoteBlocker>[2], NOW);
		expect(reason).not.toBe("no_sdk");
	});

	it("keeps no_sdk for an app that runs no SDK, and then says what to install", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("base316-saas", "code_scan")])], ctx({ runningApps: new Set(["base316-saas"]) }));
		const a = e.assets[0];
		expect(a.sdkRunning).toBe(false);
		expect(a.deployment).toBe("running");
		expect(a.generic!.sdk).toMatchObject({ available: false, reason: "no_sdk" });
		expect(a.generic!.edge).toMatchObject({ available: false, reason: "not_behind_edge" });
		expect(protectChoice(e, a, all)).toEqual({ kind: "needs_agent", sdk: true, edge: true, via: "generic" });
	});
});

describe("a code-scan target no running app matches", () => {
	it("is code only, and every layer says not running", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("servflo-automation", "code_scan")], [PACK])], ctx());
		const a = e.assets[0];
		expect(a.deployment).toBe("code_only");
		expect(a.edge).toMatchObject({ available: false, reason: "not_running" });
		expect(a.generic!.sdk).toMatchObject({ available: false, reason: "not_running" });
		expect(a.generic!.edge).toMatchObject({ available: false, reason: "not_running" });
		expect(protectChoice(e, a, all)).toEqual({ kind: "not_running" });
	});

	it("is not called code only when which apps run is unknown", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("servflo-automation", "code_scan")])], ctx({ runningApps: null, sdkApps: null }));
		expect(e.assets[0].deployment).toBeUndefined();
		expect(e.assets[0].generic!.sdk).toMatchObject({ available: false, reason: "no_sdk" });
	});

	it("is running when Edge serves it (a linked route) even without the SDK", () => {
		expect(deploymentOf({ name: "servflo-saas", kind: "app", sources: ["code_scan"] }, { edge: ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: { "servflo-saas": ["servflo-app"] }, routeMode: () => "block" } }).edge, runningApps: new Set() })).toBe("running");
		expect(deploymentOf({ name: "host-1", kind: "host", sources: ["runtime"] }, ctx())).toBeUndefined();
	});
});

describe("Protect never contradicts the coverage badge", () => {
	it("names the virtual patch when one exists but the app is not behind Edge and runs no SDK", () => {
		const [e] = withLayerState([exposureOf(undefined, [seen("base316-saas", "code_scan")], [PACK])], ctx({ runningApps: new Set(["base316-saas"]) }));
		expect(e.coverage).toBe("patched");
		expect(protectChoice(e, e.assets[0], all)).toEqual({ kind: "needs_agent", sdk: false, edge: true, via: "patch" });
	});

	it("offers the Edge pack on a service behind Edge", () => {
		const [e] = withLayerState([exposureOf(undefined, [seen("base316-api", "code_scan")], [PACK])], ctx());
		expect(e.assets[0].edge).toMatchObject({ available: true, mode: "off" });
		expect(protectChoice(e, e.assets[0], all)).toMatchObject({ kind: "act", layer: "edge", mode: "monitor" });
	});

	it("says the settings could not be read rather than that nothing protects it", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("base316-api")])], ctx({ edge: null, sdkAttackMode: null }));
		expect(e.coverage).toBe("generic");
		expect(protectChoice(e, e.assets[0], all)).toEqual({ kind: "unavailable", reason: "unknown" });
	});
});

describe("splitCodeOnly", () => {
	it("takes code-only assets out, drops exposures left empty and works out resolved again", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("base316-api", "code_scan"), seen("servflo-automation", "code_scan")])], ctx());
		const [only] = withLayerState([exposureOf(["CWE-89"], [seen("thinkfleetai/servflo", "code_scan")])], ctx());
		const { running, codeOnly } = splitCodeOnly([e, only]);
		expect(running).toHaveLength(1);
		expect(running[0].assets.map((a) => a.name)).toEqual(["base316-api"]);
		expect(codeOnly.map((c) => c.asset.name).sort()).toEqual(["servflo-automation", "thinkfleetai/servflo"]);
		expect(splitCodeOnly([e]).running[0].resolved).toBe(false);
	});
});
