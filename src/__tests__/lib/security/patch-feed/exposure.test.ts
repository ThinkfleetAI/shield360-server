/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — exposure matching, the protect plans and
 * auto-retire, all pure: which advisories apply to what apps reported
 * (range boundaries, fixed and stale, aliases and the explicit edgePack link),
 * the layer state per app, block gating, "off" only undoing what this flow
 * did, and retire turning off only flow-enabled protections that nobody
 * changed since.
 */
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import type { Advisory } from "@/lib/security/rasp/advisories";
import { BUNDLED_CATALOG } from "@/lib/security/patch-feed/effective";
import { edgePacksFor, flowKey, matchExposures, routesMode, sdkRulesFor, withLayerState, type ComponentSighting, type Exposure, type LayerContext } from "@/lib/security/patch-feed/exposure";
import { edgeWriteChanges, parseProtectInput, planEdge, planEdgeOff, planSdk, planSdkOff, type EdgeState, type SdkState } from "@/lib/security/patch-feed/protect";
import { edgeRetirement, recordsToRetire, sdkRetirement, type ActiveRecord } from "@/lib/security/patch-feed/retire";
import { validateFeedBody } from "@/lib/security/patch-feed/validate";
import type { SdkPatchRule } from "@/lib/security/patch-feed/types";

const NOW = new Date("2026-11-20T12:00:00Z");
const HOUR = 3_600_000;
const ago = (hours: number) => new Date(NOW.getTime() - hours * HOUR).toISOString();

const ADVISORY: Advisory = {
	id: "CVE-2025-29927",
	aliases: ["GHSA-f82v-jwr5-mffw"],
	ecosystem: "npm",
	packages: ["next"],
	severity: "critical",
	title: "Next.js middleware bypass",
	ranges: [
		["14.0.0", "14.2.25"],
		["15.0.0", "15.2.3"],
	],
	references: ["https://example.com/a"],
	virtualPatch: "vp.next-middleware-bypass",
};
const PACK: EdgeRulePack = { id: "next-middleware-subrequest", cve: "CVE-2025-29927", rules: ["SecRule REQUEST_HEADERS:x-middleware-subrequest \"@rx .\" \"id:88000001,phase:1,deny,log,msg:'bypass header'\""] };
const RULE: SdkPatchRule = { id: "vp.next-middleware-bypass", title: "Next middleware bypass", cves: ["CVE-2025-29927"], severity: "critical", match: [{ target: "header:x-middleware-subrequest", op: "present" }] };
const CATALOG = { advisories: [ADVISORY], packs: [PACK], sdkRules: [RULE] };

const seen = (app: string, version: string, firstHoursAgo: number, lastHoursAgo: number, name = "next"): ComponentSighting => ({ app, ecosystem: "npm", name, version, firstSeen: ago(firstHoursAgo), lastSeen: ago(lastHoursAgo) });

describe("matchExposures", () => {
	it("matches the half-open range: introduced is affected, fixed is not", () => {
		const out = matchExposures([seen("a", "14.0.0", 10, 1), seen("b", "14.2.25", 10, 1), seen("c", "14.2.24", 10, 1), seen("d", "13.9.9", 10, 1)], CATALOG, NOW);
		expect(out).toHaveLength(1);
		expect(out[0].assets.map((a) => [a.name, a.version, a.fixed, a.status])).toEqual([
			["a", "14.0.0", "14.2.25", "affected"],
			["c", "14.2.24", "14.2.25", "affected"],
		]);
		expect(out[0].resolved).toBe(false);
	});

	it("returns nothing for apps that never reported a vulnerable version", () => {
		expect(matchExposures([seen("a", "15.2.3", 10, 1), seen("a", "16.0.0", 10, 1)], CATALOG, NOW)).toEqual([]);
	});

	it("compares package names the ecosystem's way", () => {
		const py: Advisory = { ...ADVISORY, id: "CVE-2020-14343", ecosystem: "pypi", packages: ["PyYAML"], ranges: [["0.0.0", "5.4"]] };
		const out = matchExposures([{ app: "svc", ecosystem: "pypi", name: "pyyaml", version: "5.3.1", firstSeen: ago(5), lastSeen: ago(1) }], { ...CATALOG, advisories: [py] }, NOW);
		expect(out[0].assets[0]).toMatchObject({ name: "svc", package: "pyyaml", version: "5.3.1", fixed: "5.4" });
	});

	it("is fixed once a safe version reported a full day after the vulnerable one was last seen", () => {
		const overlap = matchExposures([seen("a", "14.2.0", 100, 30), seen("a", "14.2.25", 40, 10)], CATALOG, NOW);
		expect(overlap[0].assets[0].status).toBe("affected");
		const fixed = matchExposures([seen("a", "14.2.0", 100, 40), seen("a", "14.2.25", 40, 10)], CATALOG, NOW);
		expect(fixed[0].assets[0]).toMatchObject({ status: "fixed", reportedFixed: "14.2.25" });
		expect(fixed[0].resolved).toBe(true);
	});

	it("is not seen after 7 days without the vulnerable version, and resolved only when every app is", () => {
		const out = matchExposures([seen("old", "14.1.0", 400, 7 * 24 + 1), seen("live", "15.1.0", 10, 1)], CATALOG, NOW);
		expect(out[0].assets.map((a) => [a.name, a.status])).toEqual([
			["live", "affected"],
			["old", "not_seen"],
		]);
		expect(out[0].resolved).toBe(false);
		expect(matchExposures([seen("old", "14.1.0", 400, 7 * 24 + 1)], CATALOG, NOW)[0].resolved).toBe(true);
	});

	it("links Edge packs by CVE id or alias, or the advisory's explicit edgePack, and SDK rules by virtualPatch or CVE", () => {
		const byAlias: EdgeRulePack = { id: "alias-pack", cve: "GHSA-F82V-JWR5-MFFW", rules: [] };
		const other: EdgeRulePack = { id: "log4shell", cve: "CVE-2021-44228", rules: [] };
		const explicit: EdgeRulePack = { id: "custom-pack", cve: "", rules: [] };
		expect(edgePacksFor(ADVISORY, [PACK, byAlias, other, explicit]).map((p) => p.id)).toEqual(["next-middleware-subrequest", "alias-pack"]);
		expect(edgePacksFor({ ...ADVISORY, id: "GHSA-x", aliases: [], edgePack: "custom-pack" }, [PACK, explicit]).map((p) => p.id)).toEqual(["custom-pack"]);
		const example: SdkPatchRule = { ...RULE, id: "vp.example", example: true };
		const byCve: SdkPatchRule = { ...RULE, id: "vp.other", cves: ["GHSA-f82v-jwr5-mffw"] };
		expect(sdkRulesFor({ ...ADVISORY, virtualPatch: undefined }, [RULE, example, byCve]).map((r) => r.id)).toEqual(["vp.next-middleware-bypass", "vp.other"]);
	});

	it("carries the rule ids and messages of each pack and what each SDK rule matches", () => {
		const [e] = matchExposures([seen("a", "14.0.0", 10, 1)], CATALOG, NOW);
		expect(e.protections.edge).toEqual([{ id: PACK.id, ruleIds: [88000001], messages: ["bypass header"] }]);
		expect(e.protections.sdk[0].matches).toEqual(["header:x-middleware-subrequest present"]);
	});

	it("keeps the bundled catalog valid with the explicit edgePack link, and refuses an edgePack not in force", () => {
		expect(BUNDLED_CATALOG.advisories.find((a) => a.id === "CVE-2025-29927")?.edgePack).toBe("next-middleware-subrequest");
		const empty = { ...BUNDLED_CATALOG };
		const body = (edgePack: string) => ({ version: "2026-11-21.1", publishedAt: "2026-11-21T00:00:00Z", advisories: [{ ...ADVISORY, id: "GHSA-test-0001", aliases: [], edgePack }], edgePacks: [], sdkRules: [] });
		expect(validateFeedBody(body("next-middleware-subrequest"), empty).ok).toBe(true);
		expect(validateFeedBody(body("no-such-pack"), empty)).toMatchObject({ ok: false, reason: "unknown_edge_pack" });
	});
});

describe("withLayerState", () => {
	const base = (): Exposure => matchExposures([seen("shop", "14.0.0", 10, 1), seen("internal", "14.0.0", 10, 1)], CATALOG, NOW)[0];
	const ctx = (over: Partial<LayerContext> = {}): LayerContext => ({
		edge: { rulePacks: [], overrides: {}, appRoutes: { shop: ["web"] }, routeMode: (r) => (r === "web" ? "monitor" : null) },
		sdkMode: (app) => (app === "shop" ? "block" : "monitor"),
		flows: new Map(),
		...over,
	});

	it("is off until a pack is on, then the app's routes' WAF mode; an app not behind Edge says so", () => {
		const [internal, shop] = withLayerState([base()], ctx())[0].assets;
		expect(shop.edge).toEqual({ available: true, mode: "off", viaFlow: false });
		expect(internal.edge).toMatchObject({ available: false, reason: "not_behind_edge" });
		const on = withLayerState([base()], ctx({ edge: { rulePacks: [], overrides: { [PACK.id]: true }, appRoutes: { shop: ["web", "api"] }, routeMode: (r) => (r === "api" ? "block" : "monitor") } }))[0];
		expect(on.assets[1].edge.mode).toBe("block");
		// The override wins over the WAF settings both ways.
		const off = withLayerState([base()], ctx({ edge: { rulePacks: [PACK.id], overrides: { [PACK.id]: false }, appRoutes: { shop: ["web"] }, routeMode: () => "block" } }))[0];
		expect(off.assets[1].edge.mode).toBe("off");
	});

	// SHIELD: virtual patching — pack modes: a monitor pack on blocking routes monitors.
	it("shows a pack in monitor as monitor where the routes block", () => {
		const edge = { rulePacks: [], overrides: { [PACK.id]: true }, appRoutes: { shop: ["web"] }, routeMode: () => "block" as const };
		expect(withLayerState([base()], ctx({ edge: { ...edge, packModes: { [PACK.id]: "monitor" } } }))[0].assets[1].edge.mode).toBe("monitor");
		expect(withLayerState([base()], ctx({ edge: { ...edge, packModes: { [PACK.id]: "block" } } }))[0].assets[1].edge.mode).toBe("block");
		expect(withLayerState([base()], ctx({ edge: { ...edge, routeMode: () => "monitor" as const, packModes: { [PACK.id]: "block" } } }))[0].assets[1].edge.mode).toBe("monitor");
	});

	// SHIELD: virtual patching — "our virtual patch doesn't appear to be set": a route with no console WAF mode is the instance's, which runs monitor unless its file says block.
	it("counts a route whose WAF mode the instance decides as monitor, never off", () => {
		expect(routesMode(["web"], () => null)).toBe("monitor");
		expect(routesMode(["web", "api"], (r) => (r === "api" ? "block" : null))).toBe("block");
		expect(routesMode(["web"], () => "off")).toBe("off");
		const on = withLayerState([base()], ctx({ edge: { rulePacks: [], overrides: { [PACK.id]: true }, appRoutes: { shop: ["local"] }, routeMode: () => null } }))[0];
		expect(on.assets[1].edge).toEqual({ available: true, mode: "monitor", viaFlow: false });
	});

	it("reads the SDK mode per app, unknown when settings could not be read, and marks what this flow set", () => {
		const flows = new Map([[flowKey(ADVISORY.id, "shop", "sdk"), { advisory: ADVISORY.id, asset: "shop", layer: "sdk" as const, mode: "block" as const, previous: {} }]]);
		const [internal, shop] = withLayerState([base()], ctx({ flows }))[0].assets;
		expect(shop.sdk).toEqual({ available: true, mode: "block", viaFlow: true });
		expect(internal.sdk).toEqual({ available: true, mode: "monitor", viaFlow: false });
		expect(withLayerState([base()], ctx({ sdkMode: null, edge: null }))[0].assets[1]).toMatchObject({ sdk: { available: false, reason: "unknown" }, edge: { available: false, reason: "unknown" } });
	});
});

describe("parseProtectInput", () => {
	const ok = { advisory: "CVE-2025-29927", asset: "shop", layer: "sdk", mode: "monitor" };
	it("accepts a well-formed request and refuses anything else", () => {
		expect(parseProtectInput(ok)).toEqual({ ok: true, input: { ...ok, confirmBlock: false, comment: undefined } });
		expect(parseProtectInput({ ...ok, confirmBlock: true, changeComment: "x" })).toMatchObject({ ok: true, input: { confirmBlock: true, comment: "x" } });
		expect(parseProtectInput(null)).toEqual({ ok: false, error: "fields" });
		expect(parseProtectInput([ok])).toEqual({ ok: false, error: "fields" });
		expect(parseProtectInput({ ...ok, extra: 1 })).toEqual({ ok: false, error: "fields" });
		expect(parseProtectInput({ ...ok, advisory: "x y" })).toEqual({ ok: false, error: "advisory" });
		expect(parseProtectInput({ ...ok, asset: " shop" })).toEqual({ ok: false, error: "asset" });
		expect(parseProtectInput({ ...ok, asset: "a\"b" })).toEqual({ ok: false, error: "asset" });
		expect(parseProtectInput({ ...ok, layer: "host" })).toEqual({ ok: false, error: "layer" });
		expect(parseProtectInput({ ...ok, mode: "on" })).toEqual({ ok: false, error: "mode" });
		expect(parseProtectInput({ ...ok, confirmBlock: "yes" })).toEqual({ ok: false, error: "confirm" });
	});
});

describe("planEdge", () => {
	const state = (over: Partial<EdgeState> = {}): EdgeState => ({ packIds: [PACK.id], rulePacks: [], overrides: {}, routesMode: "monitor", record: null, others: [], ...over });

	it("turns the packs on in monitor where the routes monitor, recording the override before", () => {
		expect(planEdge(state(), "monitor", false)).toEqual({
			kind: "write",
			write: { overrides: { [PACK.id]: true }, modes: { [PACK.id]: "monitor" } },
			mode: "monitor",
			record: { mode: "monitor", previous: { packs: { [PACK.id]: null }, modes: { [PACK.id]: null } } },
		});
	});

	// SHIELD: virtual patching — pack modes: monitor never blocks, so it needs no confirmation where the routes block.
	it("turns a pack on in monitor where the routes block, without confirmBlock; block needs it", () => {
		expect(planEdge(state({ routesMode: "block" }), "monitor", false)).toMatchObject({ kind: "write", write: { modes: { [PACK.id]: "monitor" } }, mode: "monitor", record: { mode: "monitor" } });
		expect(planEdge(state({ routesMode: "block" }), "block", false)).toEqual({ kind: "refuse", reason: "confirm_block" });
		expect(planEdge(state({ routesMode: "block" }), "block", true)).toMatchObject({ kind: "write", write: { modes: { [PACK.id]: "block" } }, mode: "block", record: { mode: "block" } });
		// Block where the routes only monitor: the pack reports, so no confirmation either.
		expect(planEdge(state(), "block", false)).toMatchObject({ kind: "write", mode: "monitor", record: { mode: "block" } });
	});

	it("raises its own monitor pack to block, and never lowers a pack on by hand", () => {
		const record = { mode: "monitor" as const, previous: { packs: { [PACK.id]: null }, modes: { [PACK.id]: null } } };
		const on = { overrides: { [PACK.id]: true }, modes: { [PACK.id]: "monitor" as const }, routesMode: "block" as const, record };
		expect(planEdge(state(on), "block", true)).toEqual({
			kind: "write",
			write: { overrides: { [PACK.id]: true }, modes: { [PACK.id]: "block" } },
			mode: "block",
			record: { mode: "block", previous: { packs: { [PACK.id]: null }, modes: { [PACK.id]: null } } },
		});
		expect(planEdge(state(on), "monitor", false)).toEqual({ kind: "none", mode: "monitor" });
		// On by hand, following its blocking routes: monitor asks for less, so nothing changes.
		expect(planEdge(state({ rulePacks: [PACK.id], routesMode: "block" }), "monitor", false)).toEqual({ kind: "none", mode: "block" });
		// On by hand in monitor: block raises it, remembering the monitor before.
		expect(planEdge(state({ rulePacks: [PACK.id], modes: { [PACK.id]: "monitor" }, routesMode: "block" }), "block", true)).toMatchObject({
			kind: "write",
			write: { modes: { [PACK.id]: "block" } },
			record: { previous: { packs: {}, modes: { [PACK.id]: "monitor" } } },
		});
	});

	it("joins a pack another protection in force switched on: only the record, no rule set change", () => {
		const other = { previous: { packs: { [PACK.id]: null }, modes: { [PACK.id]: null } } };
		const s = state({ overrides: { [PACK.id]: true }, modes: { [PACK.id]: "monitor" }, others: [other] });
		const plan = planEdge(s, "monitor", false);
		expect(plan).toEqual({ kind: "write", write: { overrides: { [PACK.id]: true }, modes: { [PACK.id]: "monitor" } }, mode: "monitor", record: { mode: "monitor", previous: other.previous } });
		expect(plan.kind === "write" && edgeWriteChanges(s, plan.write)).toBe(false);
		expect(planEdge({ ...s, record: { mode: "monitor", previous: other.previous } }, "monitor", false)).toEqual({ kind: "none", mode: "monitor" });
	});

	it("off puts the pack mode back with the pack, only while it is still what this flow wrote", () => {
		const record = { mode: "monitor" as const, previous: { packs: { [PACK.id]: null }, modes: { [PACK.id]: null } } };
		expect(planEdgeOff(state({ overrides: { [PACK.id]: true }, modes: { [PACK.id]: "monitor" }, record }), new Set())).toEqual({ kind: "write", write: { overrides: {}, modes: {} }, mode: "off", record: "retire" });
		// Someone set the pack to block since: the mode is theirs now, the pack still goes back.
		expect(planEdgeOff(state({ overrides: { [PACK.id]: true }, modes: { [PACK.id]: "block" }, record }), new Set())).toEqual({ kind: "write", write: { overrides: {}, modes: { [PACK.id]: "block" } }, mode: "off", record: "retire" });
	});

	it("writes nothing when the pack is already on (by hand), and refuses apps not behind Edge or without a pack", () => {
		expect(planEdge(state({ rulePacks: [PACK.id] }), "monitor", false)).toEqual({ kind: "none", mode: "monitor" });
		expect(planEdge(state({ routesMode: null }), "monitor", false)).toEqual({ kind: "refuse", reason: "not_behind_edge" });
		expect(planEdge(state({ packIds: [] }), "monitor", false)).toEqual({ kind: "refuse", reason: "no_patch" });
	});

	it("off only undoes what this flow did, and only while the override is still its own", () => {
		expect(planEdge(state(), "off", false)).toEqual({ kind: "refuse", reason: "not_flow_enabled" });
		const record = { mode: "monitor" as const, previous: { packs: { [PACK.id]: null } } };
		expect(planEdge(state({ overrides: { [PACK.id]: true }, record }), "off", false)).toEqual({ kind: "write", write: { overrides: {}, modes: {} }, mode: "off", record: "retire" });
		// Someone turned it off (or changed it) by hand since: left alone.
		expect(planEdge(state({ overrides: { [PACK.id]: false }, record }), "off", false)).toMatchObject({ kind: "none" });
		// Another protection in force switched on the same pack: it stays on.
		expect(planEdge(state({ overrides: { [PACK.id]: true }, record, others: [{ previous: { packs: { [PACK.id]: null } } }] }), "off", false)).toMatchObject({ kind: "none" });
	});

	it("inherits what was there before from another record that turned the same pack on", () => {
		const plan = planEdge(state({ overrides: { other: true }, packIds: [PACK.id], others: [{ previous: { packs: { [PACK.id]: false } } }] }), "monitor", false);
		expect(plan).toMatchObject({ kind: "write", record: { previous: { packs: { [PACK.id]: false } } } });
	});
});

describe("planSdk", () => {
	const state = (over: Partial<SdkState> = {}): SdkState => ({ hasPatch: true, own: null, effective: "off", off: false, record: null, ...over });

	it("sets the app's own virtual_patch mode to monitor, keeping its own mode before", () => {
		expect(planSdk(state({ own: "off" }), "monitor", false)).toEqual({ kind: "write", write: { attack: "monitor" }, mode: "monitor", record: { mode: "monitor", previous: { attack: "off" } } });
	});

	it("refuses block without confirmBlock, and blocks with it", () => {
		expect(planSdk(state(), "block", false)).toEqual({ kind: "refuse", reason: "confirm_block" });
		const record = { mode: "monitor" as const, previous: { attack: null } };
		expect(planSdk(state({ own: "monitor", effective: "monitor", record }), "block", true)).toEqual({ kind: "write", write: { attack: "block" }, mode: "block", record: { mode: "block", previous: { attack: null } } });
	});

	it("never lowers a mode set elsewhere, and refuses when RASP is off for the app or there is no patch", () => {
		expect(planSdk(state({ own: "block", effective: "block" }), "monitor", false)).toEqual({ kind: "none", mode: "block" });
		expect(planSdk(state({ off: true }), "monitor", false)).toEqual({ kind: "refuse", reason: "sdk_off" });
		expect(planSdk(state({ hasPatch: false }), "monitor", false)).toEqual({ kind: "refuse", reason: "no_patch" });
	});

	it("off puts back the mode before, only while it is still what this flow wrote", () => {
		expect(planSdk(state(), "off", false)).toEqual({ kind: "refuse", reason: "not_flow_enabled" });
		const record = { mode: "monitor" as const, previous: { attack: null } };
		expect(planSdkOff(state({ own: "monitor", effective: "monitor", record }))).toMatchObject({ kind: "write", write: { attack: null }, record: "retire" });
		expect(planSdkOff(state({ own: "block", effective: "block", record }))).toMatchObject({ kind: "none" });
	});
});

describe("auto-retire", () => {
	const exposure = (resolved: boolean): Exposure => ({ ...matchExposures([seen("shop", "14.0.0", 10, 1)], CATALOG, NOW)[0], resolved });
	const rec = (over: Partial<ActiveRecord>): ActiveRecord => ({ id: "r1", advisory: ADVISORY.id, asset: "shop", layer: "edge", mode: "monitor", previous: { packs: { [PACK.id]: null } }, ...over });

	it("retires records whose exposure is resolved or no longer matched, and keeps the rest", () => {
		const open = rec({ id: "open" });
		const gone = rec({ id: "gone", advisory: "CVE-2017-5941" });
		expect(recordsToRetire([exposure(false)], [open, gone]).map((r) => r.id)).toEqual(["gone"]);
		expect(recordsToRetire([exposure(true)], [open]).map((r) => r.id)).toEqual(["open"]);
	});

	it("turns a flow-enabled pack back off, but not one another protection still needs or one changed by hand", () => {
		const mine = rec({ id: "mine" });
		expect(edgeRetirement({ [PACK.id]: true }, [], [mine], [])).toEqual({ overrides: {}, modes: {}, changed: true, turnedOff: { mine: true } });
		const staying = rec({ id: "other", advisory: "CVE-other", asset: "api" });
		expect(edgeRetirement({ [PACK.id]: true }, [], [mine], [staying])).toEqual({ overrides: { [PACK.id]: true }, modes: {}, changed: false, turnedOff: { mine: false } });
		expect(edgeRetirement({ [PACK.id]: false }, [], [mine], [])).toEqual({ overrides: { [PACK.id]: false }, modes: {}, changed: false, turnedOff: { mine: false } });
	});

	// SHIELD: virtual patching — pack modes go back with the packs; one another record holds stays.
	it("puts a pack mode this flow set back on retire, unless another record still holds the pack", () => {
		const mine = rec({ id: "mine", previous: { packs: { [PACK.id]: null }, modes: { [PACK.id]: null } } });
		expect(edgeRetirement({ [PACK.id]: true }, [], [mine], [], { [PACK.id]: "monitor" })).toEqual({ overrides: {}, modes: {}, changed: true, turnedOff: { mine: true } });
		const staying = rec({ id: "other", asset: "api", previous: { packs: {}, modes: { [PACK.id]: null } } });
		expect(edgeRetirement({ [PACK.id]: true }, [], [mine], [staying], { [PACK.id]: "monitor" })).toEqual({ overrides: { [PACK.id]: true }, modes: { [PACK.id]: "monitor" }, changed: false, turnedOff: { mine: false } });
	});

	it("never touches a pack this flow did not switch on (no record for it)", () => {
		const mine = rec({ id: "mine", previous: { packs: { "log4shell-x": null } } });
		expect(edgeRetirement({ [PACK.id]: true, "log4shell-x": true }, [PACK.id], [mine], []).overrides).toEqual({ [PACK.id]: true });
	});

	it("puts the SDK mode back only while it is still what this flow wrote", () => {
		const sdk = rec({ id: "s", layer: "sdk", mode: "monitor", previous: { attack: "off" } });
		expect(sdkRetirement(sdk, "monitor")).toEqual({ write: true, attack: "off" });
		expect(sdkRetirement(sdk, "block")).toEqual({ write: false, attack: "block" });
	});
});
