/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — CVE function guards beyond the generator:
 * coverage "guarded" (between patched and generic), the sdk_guard layer
 * (planned in monitor only, needs the SDK's runtime report, raises an off
 * virtual_patch mode and puts it back only when nothing else needs it),
 * automatic protection (guards on, reached CVEs first), retire, promotion
 * (guards wait for per-rule SDK modes), delivery (only records in force,
 * checked, at most 256, after the sink rules) and reachability (reports
 * checked strictly; "not called" never resolves a CVE).
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { virtualPatchProtection: { findMany: jest.fn() } } }));

import prisma from "@/lib/prisma";
import { coverageOf, coverageSummary, flowKey, guardStateOf, matchExposures, withReach, type Exposure, type ExposureAsset, type FlowRecord, type LayerContext, type LayerMode } from "@/lib/security/patch-feed/exposure";
import { guardsForAdvisory, MAX_GUARDS, type CveGuardRule } from "@/lib/security/patch-feed/guards";
import { guardPreviousOf, planSdkGuard, planSdkGuardOff, parseProtectInput, type GuardState } from "@/lib/security/patch-feed/protect";
import { autoProtectOrder, planAutoProtect } from "@/lib/security/patch-feed/auto-protect";
import { guardRetirement, type ActiveRecord } from "@/lib/security/patch-feed/retire";
import { promoteBlocker } from "@/lib/security/patch-feed/promote";
import { cveGuardsFor, guardsOfRecords } from "@/lib/security/patch-feed/guard-delivery";
import { guardState, parseGuardReport, reachOf, type GuardReachRow } from "@/lib/security/patch-feed/guard-reach";
import { guardReachQuery, guardReachRows } from "@/lib/security/patch-feed/guard-reach-store";
import { raspConfigBody, withGuards } from "@/lib/security/rasp/config";
import { DEFAULT_SINKS } from "@/lib/security/rasp/sinks";
import { defaultRaspSettings } from "@/lib/security/rasp/types";

const NOW = new Date("2026-12-01T12:00:00Z");
const DAY = 86_400_000;

const LODASH = {
	id: "CVE-2021-23337",
	aliases: ["GHSA-35jh-r3h4-6jhm"],
	ecosystem: "npm" as const,
	packages: ["lodash"],
	severity: "high",
	title: "Command Injection in lodash",
	ranges: [["0", "4.17.21"]] as [string, string | null][],
	references: [],
	cwe: ["CWE-94"],
};
const sighting = (app: string, version: string) => ({ app, ecosystem: "npm", name: "lodash", version, firstSeen: "2026-11-20 00:00:00", lastSeen: "2026-11-30 00:00:00" });
const matched = (advisories = [LODASH]) => matchExposures([sighting("shop", "4.17.20")], { advisories, packs: [], sdkRules: [] }, NOW);
const ctx = (flows: FlowRecord[] = [], sdk: LayerMode | null = "monitor"): LayerContext => ({
	edge: null,
	sdkMode: sdk === null ? null : () => sdk,
	flows: new Map(flows.map((f) => [flowKey(f.advisory, f.asset, f.layer), f])),
});

describe("coverage", () => {
	it("is guarded when a function guard exists and no virtual patch does, between patched and generic", () => {
		const [e] = matched();
		expect(e.coverage).toBe("guarded");
		expect(e.guards?.map((g) => g.rule.id)).toEqual(["guard.cve_2021_23337.lodash_template"]);
		expect(coverageOf({ ...e, protections: { edge: [], sdk: [{ id: "vp.x", title: "", severity: "high", matches: [] }] } })).toBe("patched");
		expect(coverageOf({ ...e, guards: [] })).toBe("generic");
		expect(coverageOf({ ...e, guards: [], cwe: [] })).toBe("upgrade");
		expect(coverageSummary([e])).toEqual({ patched: 0, guarded: 1, generic: 0, upgrade: 0, total: 1 });
	});
});

describe("guard layer state", () => {
	const [e] = matched();
	const asset = e.assets[0];
	it("is off until a record is in force, then monitor at most", () => {
		expect(guardStateOf(e, asset, ctx())).toMatchObject({ available: true, mode: "off", viaFlow: false, guards: ["guard.cve_2021_23337.lodash_template"] });
		const guards = guardsForAdvisory(LODASH).map((g) => g.rule);
		const flow: FlowRecord = { advisory: e.advisory, asset: "shop", layer: "sdk_guard", mode: "monitor", previous: { attack: null, raised: false, guards } };
		expect(guardStateOf(e, asset, ctx([flow], "block"))).toEqual({ available: true, mode: "monitor", viaFlow: true, guards: ["guard.cve_2021_23337.lodash_template"] });
		expect(guardStateOf(e, asset, ctx([{ ...flow, previous: { guards: [] } }]))?.stale).toBe(true);
	});
	it("needs the runtime report and readable settings, and is absent without a guard", () => {
		expect(guardStateOf(e, { ...asset, sources: ["code_scan"] }, ctx())).toMatchObject({ available: false, reason: "no_sdk" });
		expect(guardStateOf(e, asset, ctx([], null))).toMatchObject({ available: false, reason: "unknown" });
		expect(guardStateOf({ ...e, guards: [] }, asset, ctx())).toBeUndefined();
	});
});

const guards = guardsForAdvisory(LODASH).map((g) => g.rule);
const gstate = (over: Partial<GuardState> = {}): GuardState => ({ guards, reports: true, own: null, effective: "monitor", off: false, record: null, othersNeedMode: false, ...over });

describe("planSdkGuard", () => {
	it("keeps a record holding the guards; raises an off virtual_patch mode to monitor", () => {
		expect(planSdkGuard(gstate(), "monitor")).toEqual({ kind: "write", write: { attack: undefined }, mode: "monitor", record: { mode: "monitor", previous: { attack: null, raised: false, guards } } });
		expect(planSdkGuard(gstate({ effective: "off", own: "off" }), "monitor")).toMatchObject({ write: { attack: "monitor" }, record: { previous: { attack: "off", raised: true } } });
	});
	it("refuses block, no guard, no runtime report, RASP off", () => {
		expect(planSdkGuard(gstate(), "block")).toEqual({ kind: "refuse", reason: "monitor_only" });
		expect(planSdkGuard(gstate({ guards: [] }), "monitor")).toEqual({ kind: "refuse", reason: "no_patch" });
		expect(planSdkGuard(gstate({ reports: false }), "monitor")).toEqual({ kind: "refuse", reason: "no_sdk" });
		expect(planSdkGuard(gstate({ off: true }), "monitor")).toEqual({ kind: "refuse", reason: "sdk_off" });
	});
	it("does nothing for a record in force with the same guards, and rewrites a stale one", () => {
		const record = { mode: "monitor" as const, previous: { attack: null, raised: false, guards } };
		expect(planSdkGuard(gstate({ record }), "monitor")).toEqual({ kind: "none", mode: "monitor" });
		expect(planSdkGuard(gstate({ record: { mode: "monitor", previous: { attack: null, raised: false, guards: [] } } }), "monitor")).toMatchObject({ kind: "write", record: { previous: { guards } } });
	});
	it("inherits what was there before from the record that raised the mode", () => {
		expect(planSdkGuard(gstate({ inherited: { attack: "off" } }), "monitor")).toMatchObject({ record: { previous: { attack: "off", raised: true } } });
	});
	it("off: puts the mode back only when it raised it, it is still monitor and nothing else needs it", () => {
		const record = { mode: "monitor" as const, previous: { attack: "off", raised: true, guards } };
		expect(planSdkGuardOff({ own: "monitor", effective: "monitor", record, othersNeedMode: false })).toMatchObject({ write: { attack: "off" }, record: "retire" });
		expect(planSdkGuardOff({ own: "monitor", effective: "monitor", record, othersNeedMode: true })).toMatchObject({ write: { attack: undefined }, record: "retire" });
		expect(planSdkGuardOff({ own: "block", effective: "block", record, othersNeedMode: false })).toMatchObject({ write: { attack: undefined } });
		expect(planSdkGuardOff({ own: "monitor", effective: "monitor", record: null, othersNeedMode: false })).toEqual({ kind: "refuse", reason: "not_flow_enabled" });
	});
	it("accepts the layer in a protect request", () => {
		expect(parseProtectInput({ advisory: "CVE-2021-23337", asset: "shop", layer: "sdk_guard", mode: "monitor" })).toMatchObject({ ok: true, input: { layer: "sdk_guard" } });
	});
	it("drops stored guards that no longer pass the check", () => {
		expect(guardPreviousOf({ attack: "monitor", raised: true, guards: [guards[0], { id: "bad" }] })).toEqual({ attack: "monitor", raised: true, guards: [guards[0]] });
		expect(guardPreviousOf(null)).toEqual({ attack: null, raised: false, guards: [] });
	});
});

const OFF = { available: false, mode: "off" as LayerMode, viaFlow: false };
function asset(name: string, guard: ExposureAsset["guard"], runtime = true): ExposureAsset {
	return { kind: "app", name, ecosystem: "npm", package: "lodash", version: "4.17.20", fixed: "4.17.21", reportedFixed: null, firstSeen: "", lastSeen: "", status: "affected", sources: runtime ? ["runtime"] : ["code_scan"], edge: OFF, sdk: OFF, guard };
}
const exposure = (advisory: string, assets: ExposureAsset[], extra: Partial<Exposure> = {}): Exposure => ({
	advisory, aliases: [], title: advisory, severity: "medium", ecosystem: "npm", packages: ["lodash"], ranges: [], references: [], protections: { edge: [], sdk: [] }, assets, resolved: false, firstSeen: "", lastSeen: "", origins: [], osv: [], cvss: null, kev: null, epss: null, coverage: "guarded", ...extra,
});

describe("automatic protection", () => {
	const on = { available: true, mode: "off" as LayerMode, viaFlow: false, guards: ["g.a"] };
	it("switches guards on in monitor for apps whose SDK reports the package, and names those that do not", () => {
		const plan = planAutoProtect([exposure("CVE-1", [asset("shop", on), asset("api", { ...on, available: false, reason: "no_sdk" }, false)])], {});
		expect(plan.items).toEqual([{ advisory: "CVE-1", asset: "shop", layer: "sdk_guard" }]);
		expect(plan.missing.noSdk).toEqual(["api"]);
	});
	it("leaves guards in force alone, rewrites stale ones, never re-raises one a person set off", () => {
		expect(planAutoProtect([exposure("CVE-1", [asset("shop", { ...on, mode: "monitor", viaFlow: true })])], {}).items).toEqual([]);
		expect(planAutoProtect([exposure("CVE-1", [asset("shop", { ...on, mode: "monitor", viaFlow: true, stale: true })])], {}).items).toHaveLength(1);
		expect(planAutoProtect([exposure("CVE-1", [asset("shop", { ...on, viaFlow: true })])], {}).items).toEqual([]);
	});
	it("takes reached CVEs first, loaded-not-called ones after the unknown", () => {
		const list = [
			exposure("CVE-LOADED", [asset("a", on)], { reach: "loaded", kev: { dateAdded: null } }),
			exposure("CVE-NONE", [asset("b", on)], { severity: "critical" }),
			exposure("CVE-REACHED", [asset("c", on)], { reach: "reached", severity: "low" }),
		];
		expect([...list].sort(autoProtectOrder).map((e) => e.advisory)).toEqual(["CVE-REACHED", "CVE-NONE", "CVE-LOADED"]);
		expect(planAutoProtect(list, {}, 1).items).toEqual([{ advisory: "CVE-REACHED", asset: "c", layer: "sdk_guard" }]);
	});
});

describe("retire and promote", () => {
	const rec = (id: string, layer: string, asset = "shop", previous: unknown = { attack: "off", raised: true, guards }): ActiveRecord => ({ id, advisory: `CVE-${id}`, asset, layer, mode: "monitor", previous });
	it("puts the mode back when the last guard record of the app goes", () => {
		expect(guardRetirement(rec("1", "sdk_guard"), "monitor", [])).toEqual({ write: true, attack: "off" });
		expect(guardRetirement(rec("1", "sdk_guard"), "monitor", [rec("2", "sdk_guard", "shop", { guards })])).toEqual({ write: false, attack: "monitor" });
		expect(guardRetirement(rec("1", "sdk_guard"), "monitor", [rec("2", "sdk")])).toEqual({ write: false, attack: "monitor" });
		expect(guardRetirement(rec("1", "sdk_guard"), "monitor", [rec("2", "sdk_guard", "other-app")])).toEqual({ write: true, attack: "off" });
		expect(guardRetirement(rec("1", "sdk_guard", "shop", { attack: null, raised: false, guards }), "monitor", [])).toEqual({ write: false, attack: "monitor" });
	});
	it("never promotes a guard", () => {
		const record = { id: "r", advisory: "CVE-1", asset: "shop", layer: "sdk_guard", mode: "monitor", createdAt: new Date(0), modeSince: new Date(0), demotedAt: null };
		expect(promoteBlocker(record, undefined, { appRoutes: {}, stats: new Map(), decisions: [], excludedRuleIds: new Set() } as never, NOW)).toBe("sdk_waits_for_per_rule_modes");
	});
});

describe("delivery", () => {
	const g = (n: number): CveGuardRule => ({ ...guards[0], id: `guard.cve_2021_23337.f${n}` });
	it("hands out the guards of monitor records, checked, one per id, at most 256", () => {
		const rows = [
			{ mode: "monitor", previous: { guards: [g(1), g(2), { id: "Bad" }] } },
			{ mode: "block", previous: { guards: [g(3)] } },
			{ mode: "monitor", previous: { guards: [g(2), g(4)] } },
		];
		expect(guardsOfRecords(rows).map((r) => r.id)).toEqual([g(1).id, g(2).id, g(4).id]);
		const many = [{ mode: "monitor", previous: { guards: Array.from({ length: 300 }, (_, i) => g(i)) } }];
		expect(guardsOfRecords(many)).toHaveLength(MAX_GUARDS);
	});
	it("reads only this app's sdk_guard records in force in this environment", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([{ mode: "monitor", previous: { guards: [g(1)] } }]);
		expect((await cveGuardsFor("cfg-1", "shop")).map((r) => r.id)).toEqual([g(1).id]);
		expect((prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg-1", asset: "shop", layer: "sdk_guard", retiredAt: null });
	});
	it("puts guards after the sink rules in the signed config, never displacing one", () => {
		const settings = { ...defaultRaspSettings("shop"), guards: [g(1), { ...g(2), id: DEFAULT_SINKS.sinks[0]?.id ?? "x" }] };
		const body = raspConfigBody(settings, { managed: true, storesContent: false });
		expect(body.sinks?.slice(0, DEFAULT_SINKS.sinks.length)).toEqual(DEFAULT_SINKS.sinks);
		expect(body.sinks?.slice(DEFAULT_SINKS.sinks.length).map((s) => s.id)).toEqual(DEFAULT_SINKS.sinks.length ? [g(1).id] : [g(1).id, "x"]);
		expect(withGuards([], undefined)).toEqual([]);
		expect(raspConfigBody(settings, { managed: false, storesContent: false }).sinks).toBeNull();
	});
});

describe("reachability", () => {
	const entry = { id: "guard.cve_2021_23337.lodash_template", wrapped: true, version: "4.17.20", calls: 12, inputCalls: 3, firstCallAt: "2026-12-01T10:00:00.000Z" };
	it("accepts the contract's report", () => {
		expect(parseGuardReport([entry], NOW)).toEqual({ ok: true, guards: [entry], rejected: 0 });
		expect(parseGuardReport(undefined, NOW)).toEqual({ ok: true, guards: [], rejected: 0 });
	});
	it.each([
		["bad id", { id: "Guard.X" }],
		["long id", { id: `g.${"a".repeat(60)}` }],
		["negative calls", { calls: -1 }],
		["fractional calls", { calls: 1.5 }],
		["huge calls", { calls: 1e13 }],
		["input calls above calls", { inputCalls: 13 }],
		["calls while not wrapped", { wrapped: false }],
		["wrapped not boolean", { wrapped: "yes" }],
		["future first call", { firstCallAt: "2027-12-01T00:00:00Z" }],
		["first call not a time", { firstCallAt: "yesterday" }],
		["calls without a first call", { firstCallAt: null }],
		["bad version", { version: "1.0 beta" }],
	])("drops an entry with %s, keeps the rest", (_, patch) => {
		expect(parseGuardReport([{ ...entry, ...patch }, { ...entry, id: "guard.x.y" }], NOW)).toEqual({ ok: true, guards: [{ ...entry, id: "guard.x.y" }], rejected: 1 });
	});
	it("refuses a report that is not an array of at most 256, and never throws", () => {
		expect(parseGuardReport("x", NOW)).toEqual({ ok: false });
		expect(parseGuardReport({}, NOW)).toEqual({ ok: false });
		expect(parseGuardReport(Array.from({ length: 257 }, () => entry), NOW)).toEqual({ ok: false });
		expect(parseGuardReport([null, 1, "x", []], NOW)).toEqual({ ok: true, guards: [], rejected: 4 });
		expect(parseGuardReport([entry, entry], NOW)).toMatchObject({ guards: [entry], rejected: 1 });
	});

	const row = (over: Partial<GuardReachRow> = {}): GuardReachRow => ({ app: "shop", guard: entry.id, wrapped: true, calls: 0, inputCalls: 0, firstCallAt: null, firstReport: "2026-11-29 00:00:00.000", firstWrapped: "2026-11-29 00:00:00.000", lastReport: "2026-12-01 00:00:00.000", ...over });
	it("says reached, called, loaded, not loaded, or unknown before a full interval", () => {
		expect(guardState(row({ calls: 5, inputCalls: 1 }), NOW, DAY)).toBe("reached");
		expect(guardState(row({ calls: 5 }), NOW, DAY)).toBe("called");
		expect(guardState(row(), NOW, DAY)).toBe("loaded");
		expect(guardState(row({ firstWrapped: "2026-12-01 06:00:00.000" }), NOW, DAY)).toBe("unknown");
		expect(guardState(row({ wrapped: false, firstWrapped: null }), NOW, DAY)).toBe("not_loaded");
		expect(guardState(row({ wrapped: false, firstWrapped: null, firstReport: "2026-12-01 06:00:00.000" }), NOW, DAY)).toBe("unknown");
		expect(reachOf([row({ calls: 2 }), row({ guard: "guard.other.f", calls: 9, inputCalls: 9 })], "shop", [entry.id], NOW, DAY)).toMatchObject({ state: "called", calls: 2 });
		expect(reachOf([row()], "other", [entry.id], NOW, DAY)).toBeNull();
	});
	it("ranks the exposure by its strongest app and never resolves it", () => {
		const [e] = matched();
		const [out] = withReach([e], [row()], NOW);
		expect(out.reach).toBe("loaded");
		expect(out.assets[0].reach?.state).toBe("loaded");
		expect(out.resolved).toBe(false);
		expect(out.assets[0].status).toBe("affected");
		expect(withReach([e], [], NOW)).toEqual([e]);
	});
	it("writes rows under the caller's tenant and reads with its predicate", () => {
		const rows = guardReachRows("cfg-1", "shop", [entry], NOW);
		expect(rows).toEqual([{ app: "shop", guard_id: entry.id, wrapped: 1, version: "4.17.20", calls: 12, input_calls: 3, first_call_at: "2026-12-01 10:00:00.000", reported_at: "2026-12-01 12:00:00.000", database_config_id: "cfg-1" }]);
		expect(guardReachRows("bad tenant!", "shop", [entry], NOW)).toEqual([]);
		expect(guardReachQuery("cfg-1", NOW)).toContain("database_config_id = 'cfg-1'");
		expect(() => guardReachQuery("x' OR 1=1", NOW)).toThrow();
	});
});
