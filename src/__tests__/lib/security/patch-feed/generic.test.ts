/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — generic protection, all pure: the CWE → attack
 * class map (only classes a layer really enforces, per ecosystem; every CRS
 * rule a paranoia level 1 rule of its group), coverage (patched / generic /
 * upgrade), each app's generic layer state (SDK only where the SDK reported
 * the package, Edge only behind Edge routes and not where the class is
 * excluded), the primary Protect choice, and the sdk_class protect, off and
 * retire plans: a class another record still needs for the same app is never
 * switched off, another app's records never count, and a mode changed by hand
 * is left alone.
 */
import crsCatalogue from "@/lib/security/runtime-events/crs-rules.json";
import type { Advisory } from "@/lib/security/rasp/advisories";
import { classExclusionCheck, crsClassRuleIds } from "@/lib/security/patch-feed/generic-edge";
import { coverageOf, coverageSummary, flowKey, matchExposures, withLayerState, type ComponentSighting, type FlowRecord, type LayerContext } from "@/lib/security/patch-feed/exposure";
import { cweNumber, GENERIC_MAPPINGS, genericClassesOf } from "@/lib/security/patch-feed/generic";
import { parseProtectInput, planSdkClass, planSdkClassOff, type ClassState } from "@/lib/security/patch-feed/protect";
import { protectChoice } from "@/lib/security/patch-feed/protect-choice";
import { classRetirement, type ActiveRecord } from "@/lib/security/patch-feed/retire";
import { cweOf } from "@/lib/security/patch-feed/imported";
import { validateFeedBody } from "@/lib/security/patch-feed/validate";
import { BUNDLED_CATALOG } from "@/lib/security/patch-feed/effective";
import type { LayerMode } from "@/lib/security/patch-feed/exposure";
import type { RaspAttackType } from "@/lib/security/rasp/types";

const CRS = (crsCatalogue as { rules: Record<string, { paranoia?: number }> }).rules;
const NOW = new Date("2026-11-20T12:00:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

describe("CWE → protection class", () => {
	it("maps the common injection classes to the SDK check and the CRS group", () => {
		expect(genericClassesOf(["CWE-89"], "npm")).toEqual({ sdk: ["sql_injection"], edge: [{ group: "942", rules: [] }] });
		expect(genericClassesOf(["CWE-78"], "pypi")).toEqual({ sdk: ["command_injection"], edge: [{ group: "932", rules: [] }] });
		expect(genericClassesOf(["CWE-22"], "maven")).toEqual({ sdk: ["path_traversal"], edge: [{ group: "930", rules: [] }] });
		expect(genericClassesOf(["CWE-918"], "npm")).toEqual({ sdk: ["ssrf"], edge: [{ group: "934", rules: [934110, 934190] }] });
		expect(genericClassesOf(["CWE-79"], "npm")).toEqual({ sdk: ["xss"], edge: [{ group: "941", rules: [] }] });
		expect(genericClassesOf(["CWE-943"], "npm")).toEqual({ sdk: ["nosql_injection"], edge: [] });
		expect(genericClassesOf(["CWE-611"], "pypi")).toEqual({ sdk: ["xxe"], edge: [] });
		expect(genericClassesOf(["CWE-434"], "go")).toEqual({ sdk: ["malicious_upload", "upload_backdoor"], edge: [] });
		expect(genericClassesOf(["CWE-113"], "go")).toEqual({ sdk: [], edge: [{ group: "921", rules: [921120, 921130, 921140, 921150, 921160, 921190] }] });
	});

	it("claims a class only in the ecosystems where the layer enforces it", () => {
		// Go and Rust have no runtime patching: no SDK claim; Edge still applies.
		expect(genericClassesOf(["CWE-89"], "go")).toEqual({ sdk: [], edge: [{ group: "942", rules: [] }] });
		// Prototype pollution: Edge for JavaScript only, never the SDK.
		expect(genericClassesOf(["CWE-1321"], "npm")).toEqual({ sdk: [], edge: [{ group: "934", rules: [934130] }] });
		expect(genericClassesOf(["CWE-1321"], "pypi")).toEqual({ sdk: [], edge: [] });
		// Code injection: the SDK in Node and Python; CRS 934100 for Node, 933 for PHP.
		expect(genericClassesOf(["CWE-94"], "npm")).toEqual({ sdk: ["code_injection"], edge: [{ group: "934", rules: [934100] }] });
		expect(genericClassesOf(["CWE-94"], "packagist")).toEqual({ sdk: [], edge: [{ group: "933", rules: [] }] });
		// Java deserialization is the only one CRS has.
		expect(genericClassesOf(["CWE-502"], "maven").edge).toEqual([{ group: "944", rules: [944100, 944110, 944120, 944130] }]);
		expect(genericClassesOf(["CWE-502"], "npm").edge).toEqual([]);
		// OS packages are not an app's code: nothing is claimed.
		expect(genericClassesOf(["CWE-89"], "debian:12")).toEqual({ sdk: [], edge: [] });
	});

	it("leaves memory safety, auth, crypto and info leaks uncovered", () => {
		for (const cwe of ["CWE-787", "CWE-125", "CWE-416", "CWE-287", "CWE-862", "CWE-327", "CWE-347", "CWE-200", "CWE-352", "CWE-601", "CWE-20", "CWE-74", "CWE-88"]) {
			expect(genericClassesOf([cwe], "npm")).toEqual({ sdk: [], edge: [] });
		}
	});

	// SHIELD: per-route request limits — ReDoS and resource exhaustion map to Edge request limits only, never to an SDK or CRS class.
	it("maps ReDoS and resource exhaustion to Edge request limits alone", () => {
		for (const cwe of ["CWE-1333", "CWE-400", "CWE-770"]) {
			const c = genericClassesOf([cwe], "npm");
			expect([c.sdk, c.edge]).toEqual([[], []]);
			expect(c.limits?.length).toBeGreaterThan(0);
		}
	});

	it("merges several CWE ids and ignores anything that is not a CWE id", () => {
		expect(genericClassesOf(["CWE-89", "CWE-79", "nonsense", "CWE-787"], "npm")).toEqual({ sdk: ["sql_injection", "xss"], edge: [{ group: "941", rules: [] }, { group: "942", rules: [] }] });
		expect(genericClassesOf(undefined, "npm")).toEqual({ sdk: [], edge: [] });
		expect(cweNumber("cwe-89")).toBe(89);
		expect(cweNumber("89")).toBeNull();
	});

	it("names only paranoia level 1 rules of each class's own group", () => {
		for (const m of GENERIC_MAPPINGS) {
			for (const e of m.edge ?? []) {
				for (const id of e.rules ?? []) {
					expect(String(id).startsWith(e.group)).toBe(true);
					expect(CRS[String(id)]?.paranoia).toBe(1);
				}
				expect(crsClassRuleIds({ group: e.group, rules: e.rules ?? [] }).length).toBeGreaterThan(0);
			}
		}
		expect(crsClassRuleIds({ group: "942", rules: [] }).every((id) => CRS[String(id)].paranoia === 1)).toBe(true);
	});

	it("keeps CWE ids from bundled and imported records, and the feed accepts a valid cwe only", () => {
		expect(cweOf(["cwe-89"], [{ cwe: ["CWE-79", "CWE-89", "bad"] } as never])).toEqual(["CWE-89", "CWE-79"]);
		const body = (cwe: unknown) => ({
			version: "2026-11-21.1",
			publishedAt: "2026-11-21T00:00:00Z",
			advisories: [{ id: "GHSA-test-0002", aliases: [], ecosystem: "npm", packages: ["x"], severity: "high", title: "x", ranges: [["1.0.0", "1.0.1"]], references: [], cwe }],
			edgePacks: [],
			sdkRules: [],
		});
		expect(validateFeedBody(body(["CWE-89"]), BUNDLED_CATALOG)).toMatchObject({ ok: true });
		expect(validateFeedBody(body(["SQLI"]), BUNDLED_CATALOG).ok).toBe(false);
	});
});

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
const seen = (app: string, source?: "code_scan"): ComponentSighting => ({ app, ecosystem: "npm", name: "orm", version: "1.1.0", firstSeen: ago(10), lastSeen: ago(1), ...(source ? { source } : {}) });

function ctx(over: Partial<LayerContext> = {}, modes: Record<string, Partial<Record<RaspAttackType, LayerMode>>> = {}): LayerContext {
	return {
		edge: { rulePacks: [], overrides: {}, appRoutes: { shop: ["shop"] }, routeMode: () => "monitor" },
		sdkMode: () => "monitor",
		sdkAttackMode: (app, t) => modes[app]?.[t] ?? "monitor",
		flows: new Map(),
		...over,
	};
}

describe("coverage", () => {
	it("is patched with a patch, generic when the CWE maps to a class, else upgrade", () => {
		const none = { edge: [], sdk: [] };
		expect(coverageOf({ ecosystem: "npm", protections: { edge: [{ id: "p", ruleIds: [], messages: [] }], sdk: [] }, cwe: ["CWE-89"] })).toBe("patched");
		expect(coverageOf({ ecosystem: "npm", protections: none, cwe: ["CWE-89"] })).toBe("generic");
		expect(coverageOf({ ecosystem: "npm", protections: none, cwe: ["CWE-787"] })).toBe("upgrade");
		expect(coverageOf({ ecosystem: "npm", protections: none })).toBe("upgrade");
	});

	it("counts open exposures by coverage", () => {
		const catalog = { advisories: [ADVISORY(["CWE-89"]), ADVISORY(["CWE-787"], { id: "CVE-2026-2000" }), ADVISORY(undefined, { id: "CVE-2026-3000" })], packs: [], sdkRules: [] };
		const out = matchExposures([seen("shop")], catalog, NOW);
		expect(out.map((e) => [e.advisory, e.coverage])).toEqual(expect.arrayContaining([["CVE-2026-1000", "generic"], ["CVE-2026-2000", "upgrade"], ["CVE-2026-3000", "upgrade"]]));
		expect(coverageSummary(out)).toEqual({ patched: 0, guarded: 0, generic: 1, upgrade: 2, total: 3 });
		expect(out.find((e) => e.advisory === "CVE-2026-1000")!.generic).toEqual({ sdk: ["sql_injection"], edge: [{ group: "942", rules: [] }] });
	});
});

const exposureOf = (cwe: string[], sightings = [seen("shop")]) => matchExposures(sightings, { advisories: [ADVISORY(cwe)], packs: [], sdkRules: [] }, NOW)[0];

describe("generic layer state", () => {
	it("offers the SDK class where the app's SDK reported the package, with the class's current mode", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"])], ctx({}, { shop: { sql_injection: "block" } }));
		expect(e.assets[0].generic!.sdk).toMatchObject({ available: true, mode: "block", sdkClasses: ["sql_injection"], viaFlow: false });
		expect(e.assets[0].sdk).toMatchObject({ available: false, reason: "no_patch" });
	});

	it("is not offered for a package only a code scan found, nor when RASP settings could not be read", () => {
		const [scan] = withLayerState([exposureOf(["CWE-89"], [seen("shop", "code_scan")])], ctx());
		expect(scan.assets[0].generic!.sdk).toMatchObject({ available: false, reason: "no_sdk" });
		const [unread] = withLayerState([exposureOf(["CWE-89"])], ctx({ sdkAttackMode: null }));
		expect(unread.assets[0].generic!.sdk).toMatchObject({ available: false, reason: "unknown" });
		const [noClass] = withLayerState([exposureOf(["CWE-1321"])], ctx());
		expect(noClass.assets[0].generic!.sdk).toMatchObject({ available: false, reason: "no_class" });
	});

	it("reports the weakest blocking class; XSS alone only reports", () => {
		const [both] = withLayerState([exposureOf(["CWE-89", "CWE-78"])], ctx({}, { shop: { sql_injection: "block", command_injection: "monitor" } }));
		expect(both.assets[0].generic!.sdk.mode).toBe("monitor");
		const [withXss] = withLayerState([exposureOf(["CWE-89", "CWE-79"])], ctx({}, { shop: { sql_injection: "block", xss: "monitor" } }));
		expect(withXss.assets[0].generic!.sdk.mode).toBe("block");
	});

	it("shows Edge's class as its routes' WAF mode, off where the class is wholly excluded, and needs Edge routes", () => {
		const [on] = withLayerState([exposureOf(["CWE-89"])], ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: { shop: ["shop"] }, routeMode: () => "block" } }));
		expect(on.assets[0].generic!.edge).toMatchObject({ available: true, mode: "block", viaFlow: false });
		const all942 = crsClassRuleIds({ group: "942", rules: [] });
		const excluded = classExclusionCheck([{ route: "shop", rules: all942.slice(0, 50) }, { route: "*", rules: all942.slice(50) }]);
		const [off] = withLayerState([exposureOf(["CWE-89"])], ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: { shop: ["shop"] }, routeMode: () => "block", classExcluded: excluded } }));
		expect(off.assets[0].generic!.edge.mode).toBe("off");
		const partly = classExclusionCheck([{ route: "shop", rules: all942.slice(1) }, { route: "shop", rules: [all942[0]], pathPrefix: "/api" }]);
		const [stillOn] = withLayerState([exposureOf(["CWE-89"])], ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: { shop: ["shop"] }, routeMode: () => "block", classExcluded: partly } }));
		expect(stillOn.assets[0].generic!.edge.mode).toBe("block");
		const [notBehind] = withLayerState([exposureOf(["CWE-89"])], ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: {}, routeMode: () => "block" } }));
		expect(notBehind.assets[0].generic!.edge).toMatchObject({ available: false, reason: "not_behind_edge" });
	});

	it("marks the SDK class viaFlow from this advisory's sdk_class record only", () => {
		const flows = new Map<string, FlowRecord>([[flowKey("CVE-2026-1000", "shop", "sdk_class"), { advisory: "CVE-2026-1000", asset: "shop", layer: "sdk_class", mode: "monitor", previous: {} }]]);
		const [e] = withLayerState([exposureOf(["CWE-89"], [seen("shop"), seen("cart")])], ctx({ flows }));
		expect(e.assets.find((a) => a.name === "shop")!.generic!.sdk.viaFlow).toBe(true);
		expect(e.assets.find((a) => a.name === "cart")!.generic!.sdk.viaFlow).toBe(false);
	});
});

describe("protectChoice", () => {
	const all = () => true;
	it("prefers a patch, then the SDK class, then shows Edge's class", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"])], ctx({}, { shop: { sql_injection: "off" } }));
		expect(protectChoice(e, e.assets[0], all)).toMatchObject({ kind: "act", layer: "sdk_class", mode: "monitor", allowed: true });
		const patched = { ...e.assets[0], sdk: { available: true, mode: "off" as const, viaFlow: false } };
		expect(protectChoice(e, patched, all)).toMatchObject({ kind: "act", layer: "sdk", mode: "monitor" });
		const [monitored] = withLayerState([exposureOf(["CWE-89"])], ctx());
		expect(protectChoice(monitored, monitored.assets[0], all)).toMatchObject({ kind: "act", layer: "sdk_class", mode: "block" });
		const [blocked] = withLayerState([exposureOf(["CWE-89"])], ctx({}, { shop: { sql_injection: "block" } }));
		expect(protectChoice(blocked, blocked.assets[0], all)).toEqual({ kind: "protected", layer: "sdk_class", mode: "block" });
	});

	it("never offers block for XSS alone, and falls back to Edge's class or nothing", () => {
		const [xss] = withLayerState([exposureOf(["CWE-79"])], ctx());
		expect(protectChoice(xss, xss.assets[0], all)).toEqual({ kind: "protected", layer: "sdk_class", mode: "monitor" });
		const [proto] = withLayerState([exposureOf(["CWE-1321"])], ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: { shop: ["shop"] }, routeMode: () => "off" } }));
		expect(protectChoice(proto, proto.assets[0], all)).toEqual({ kind: "edge_class_off" });
		const [mem] = withLayerState([exposureOf(["CWE-787"])], ctx());
		expect(protectChoice(mem, mem.assets[0], all)).toEqual({ kind: "none" });
	});

	it("says what to install when a class covers it but the app has neither the SDK nor Edge", () => {
		const noEdge = ctx({ edge: { rulePacks: [], overrides: {}, appRoutes: {}, routeMode: () => "monitor" } });
		const [scanOnly] = withLayerState([exposureOf(["CWE-94"], [seen("shop", "code_scan")])], noEdge);
		expect(protectChoice(scanOnly, scanOnly.assets[0], all)).toEqual({ kind: "needs_agent", sdk: true, edge: true, via: "generic" });
		const [mem] = withLayerState([exposureOf(["CWE-787"], [seen("shop", "code_scan")])], noEdge);
		expect(protectChoice(mem, mem.assets[0], all)).toEqual({ kind: "none" });
	});

	it("marks an action this user may not take", () => {
		const [e] = withLayerState([exposureOf(["CWE-89"])], ctx({}, { shop: { sql_injection: "off" } }));
		expect(protectChoice(e, e.assets[0], () => false)).toMatchObject({ kind: "act", allowed: false });
	});
});

describe("parseProtectInput (sdk_class)", () => {
	it("accepts the generic SDK layer and refuses unknown layers", () => {
		expect(parseProtectInput({ advisory: "CVE-2026-1000", asset: "shop", layer: "sdk_class", mode: "monitor" })).toMatchObject({ ok: true, input: { layer: "sdk_class" } });
		expect(parseProtectInput({ advisory: "CVE-2026-1000", asset: "shop", layer: "edge_class", mode: "monitor" })).toEqual({ ok: false, error: "layer" });
	});
});

function classState(over: Partial<ClassState> = {}): ClassState {
	const own: ClassState["own"] = over.own ?? {};
	return {
		classes: ["sql_injection"],
		reports: true,
		own,
		effective: (t) => own[t] ?? "monitor",
		off: false,
		record: null,
		others: [],
		...over,
	};
}

describe("planSdkClass", () => {
	it("switches the class on, recording the app's own mode before", () => {
		const plan = planSdkClass(classState({ own: { sql_injection: "off" } }), "monitor", false);
		expect(plan).toEqual({ kind: "write", write: { attacks: { sql_injection: "monitor" } }, mode: "monitor", record: { mode: "monitor", previous: { attacks: { sql_injection: "off" } } } });
	});

	it("needs confirmBlock to block, never writes block for XSS, and refuses without a class, an SDK report or RASP", () => {
		expect(planSdkClass(classState(), "block", false)).toEqual({ kind: "refuse", reason: "confirm_block" });
		expect(planSdkClass(classState({ classes: ["sql_injection", "xss"] }), "block", true)).toMatchObject({ kind: "write", write: { attacks: { sql_injection: "block" } } });
		expect(planSdkClass(classState({ classes: [] }), "monitor", false)).toEqual({ kind: "refuse", reason: "no_class" });
		expect(planSdkClass(classState({ reports: false }), "monitor", false)).toEqual({ kind: "refuse", reason: "no_sdk" });
		expect(planSdkClass(classState({ off: true }), "monitor", false)).toEqual({ kind: "refuse", reason: "sdk_off" });
	});

	it("writes nothing and records nothing where the class is at the mode by hand or by default", () => {
		expect(planSdkClass(classState({ own: { sql_injection: "block" } }), "monitor", false)).toEqual({ kind: "none", mode: "block" });
		expect(planSdkClass(classState(), "monitor", false)).toEqual({ kind: "none", mode: "monitor" });
	});

	it("joins another record that switched the class on: no write, the mode before inherited", () => {
		const others = [{ mode: "monitor" as const, previous: { attacks: { sql_injection: "off" } } }];
		const plan = planSdkClass(classState({ own: { sql_injection: "monitor" }, others }), "monitor", false);
		expect(plan).toEqual({ kind: "write", write: { attacks: {} }, mode: "monitor", record: { mode: "monitor", previous: { attacks: { sql_injection: "off" } } } });
	});

	it("never lowers below what another record needs", () => {
		const record = { mode: "block" as const, previous: { attacks: { sql_injection: null } } };
		const others = [{ mode: "block" as const, previous: { attacks: { sql_injection: null } } }];
		const plan = planSdkClass(classState({ own: { sql_injection: "block" }, record, others }), "monitor", false);
		expect(plan.kind === "write" ? plan.write.attacks : null).toEqual({});
		const alone = planSdkClass(classState({ own: { sql_injection: "block" }, record }), "monitor", false);
		expect(alone).toMatchObject({ kind: "write", write: { attacks: { sql_injection: "monitor" } } });
	});
});

describe("planSdkClassOff and retire", () => {
	const record = { mode: "monitor" as const, previous: { attacks: { sql_injection: null } } };
	it("puts the class back only while it is what this record wrote", () => {
		expect(planSdkClassOff(classState({ own: { sql_injection: "monitor" }, record }), new Map())).toMatchObject({ kind: "write", write: { attacks: { sql_injection: null } }, record: "retire" });
		expect(planSdkClassOff(classState({ own: { sql_injection: "block" }, record }), new Map())).toMatchObject({ kind: "none" });
		expect(planSdkClassOff(classState({ own: {} }), new Map())).toEqual({ kind: "refuse", reason: "not_flow_enabled" });
	});

	it("never switches off a class another record in force still needs; lowers block to what it needs", () => {
		const others = [{ mode: "monitor" as const, previous: { attacks: { sql_injection: null } } }];
		expect(planSdkClassOff(classState({ own: { sql_injection: "monitor" }, record, others }), new Map())).toMatchObject({ kind: "none" });
		const blocking = { mode: "block" as const, previous: { attacks: { sql_injection: null } } };
		expect(planSdkClassOff(classState({ own: { sql_injection: "block" }, record: blocking, others }), new Map())).toMatchObject({ kind: "write", write: { attacks: { sql_injection: "monitor" } } });
	});

	const rec = (id: string, asset: string, advisory: string, mode = "monitor", previous: unknown = { attacks: { sql_injection: null } }): ActiveRecord => ({ id, advisory, asset, layer: "sdk_class", mode, previous });

	it("retire keeps a class a staying record of the same app needs, and ignores other apps' records", () => {
		const retiring = rec("r1", "shop", "CVE-A");
		expect(classRetirement(retiring, { sql_injection: "monitor" }, [rec("r2", "shop", "CVE-B")])).toEqual({ write: false, attacks: {} });
		expect(classRetirement(retiring, { sql_injection: "monitor" }, [rec("r3", "cart", "CVE-B"), { ...rec("r4", "shop", "CVE-C"), layer: "sdk" }])).toEqual({ write: true, attacks: { sql_injection: null } });
	});

	it("retire leaves a class changed by hand since", () => {
		expect(classRetirement(rec("r1", "shop", "CVE-A"), { sql_injection: "off" }, [])).toEqual({ write: false, attacks: {} });
	});
});
