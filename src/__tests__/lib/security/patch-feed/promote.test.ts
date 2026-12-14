/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — automatic promotion monitor -> block. The plan
 * promotes only a protection 14 days in monitor, of a KEV CVE, at an Edge
 * rule pack (never sdk: one SDK mode per app; never sdk_class), never XSS, on an app behind Edge and
 * running the SDK, with real traffic, no false-positive decision and no WAF
 * exclusion touching its rules, not stepped back in the last 30 days,
 * riskiest first, at most 20. The run promotes through the Protect action
 * with confirmBlock and audits it, does nothing when off, unlicensed or under
 * change control, and steps promoted protections back to monitor on a
 * decision or a spike, with an audit record and an alert. SDK protections the
 * old app-wide rule promoted are stepped back (sdk_auto_promotion_retired),
 * unless a person holds a block on the app's SDK patches.
 */
jest.mock("@/lib/platform/change-control/settings", () => ({ getChangeControl: jest.fn() }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: jest.fn() }));
jest.mock("@/lib/security/rasp/defaults", () => ({ getAutoPromote: jest.fn() }));
jest.mock("@/lib/security/patch-feed/protect-store", () => ({ applyProtect: jest.fn() }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposuresWithLayers: jest.fn(), componentsUnavailable: (u: string[]) => u.includes("components") }));
jest.mock("@/lib/security/patch-feed/effectiveness-run", () => ({ edgeRows: jest.fn() }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/alerts/place", () => ({ alertPlaceOfTenant: jest.fn(async () => ({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
// SHIELD: virtual patching — the verification gate's read (red-team/cve/store.ts).
jest.mock("@/lib/red-team/cve/store", () => ({ currentVerifiedKeys: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findMany: jest.fn(), findUnique: jest.fn() },
		virtualPatchProtection: { findMany: jest.fn(), update: jest.fn(async () => ({})) },
		virtualPatchProtectionStat: { findMany: jest.fn() },
		raspQueueDecision: { findMany: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { recordAuditEvent } from "@/lib/audit/route";
import { moduleJobGate } from "@/lib/modules/jobs";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { getAutoPromote } from "@/lib/security/rasp/defaults";
import { applyProtect } from "@/lib/security/patch-feed/protect-store";
import { readExposuresWithLayers } from "@/lib/security/patch-feed/exposure-read";
import { edgeRows } from "@/lib/security/patch-feed/effectiveness-run";
import { currentVerifiedKeys } from "@/lib/red-team/cve/store";
import { decisionMatches, excludedRuleIdsOf, planPromotions, promoteBlocker, spikedProtections, spikeQuery, statSignals, type PromoteRecord, type PromoteSignals } from "@/lib/security/patch-feed/promote";
import { demoteOnDecision, promoteForEnvironment } from "@/lib/security/patch-feed/promote-run";
import type { Exposure, ExposureAsset, LayerMode } from "@/lib/security/patch-feed/exposure";

const NOW = new Date("2026-11-25T12:00:00.000Z");
const DAY = 86_400_000;
const daysAgo = (n: number) => new Date(NOW.getTime() - n * DAY);
const OFF = { available: false, mode: "off" as LayerMode, viaFlow: false };

function asset(name: string, opts: { runtime?: boolean } = {}): ExposureAsset {
	return {
		kind: "app",
		name,
		ecosystem: "npm",
		package: "pkg",
		version: "1.0.0",
		fixed: "1.0.1",
		reportedFixed: null,
		firstSeen: "2026-10-01T00:00:00.000Z",
		lastSeen: "2026-11-25T00:00:00.000Z",
		status: "affected",
		sources: opts.runtime === false ? ["code_scan"] : ["runtime"],
		edge: { available: true, mode: "monitor", viaFlow: true },
		sdk: { available: true, mode: "monitor", viaFlow: true },
		generic: { sdk: { ...OFF, sdkClasses: [], edgeClasses: [] }, edge: { ...OFF, sdkClasses: [], edgeClasses: [] } },
	};
}

function exposure(advisory: string, extra: Partial<Exposure> = {}, assets: ExposureAsset[] = [asset("shop")]): Exposure {
	return {
		advisory,
		aliases: [],
		title: advisory,
		severity: "critical",
		ecosystem: "npm",
		packages: ["pkg"],
		ranges: [],
		references: [],
		protections: { edge: [{ id: "pack-1", ruleIds: [88000001, 88000002], messages: [] }], sdk: [{ id: "vp-1", title: "", severity: "critical", matches: [] }] },
		assets,
		resolved: false,
		firstSeen: "",
		lastSeen: "",
		origins: [],
		osv: [],
		cvss: 9.8,
		kev: { dateAdded: "2026-01-01" },
		epss: null,
		coverage: "patched",
		generic: { sdk: ["sql_injection"], edge: [] },
		...extra,
	};
}

const record = (over: Partial<PromoteRecord> = {}): PromoteRecord => ({ id: "r1", advisory: "CVE-1", asset: "shop", layer: "edge", mode: "monitor", createdAt: daysAgo(20), modeSince: daysAgo(15), demotedAt: null, ...over });

const signals = (over: Partial<PromoteSignals> = {}): PromoteSignals => ({
	appRoutes: { shop: ["web"] },
	stats: new Map([
		["r1", { days: 14, monitored: 3 }],
		["r2", { days: 14, monitored: 3 }],
	]),
	decisions: [],
	excludedRuleIds: new Set(),
	// SHIELD: virtual patching — a current verification of every Edge pack the tests use.
	verified: new Set(["CVE-1", "CVE-A", "CVE-B", "CVE-LOW", "CVE-HIGH", "CVE-NOKEV"].map((a) => `${a}|shop|edge`)),
	...over,
});

describe("promoteBlocker: every candidate rule", () => {
	const cases: [string, Partial<PromoteRecord>, Partial<Exposure>, Partial<PromoteSignals>, ExposureAsset[] | null, string | null][] = [
		["clean edge protection", {}, {}, {}, null, null],
		["sdk: one SDK mode per app, so never promoted", { layer: "sdk" }, {}, {}, null, "sdk_waits_for_per_rule_modes"],
		["already blocking", { mode: "block" }, {}, {}, null, "not_monitor"],
		["sdk_class: a whole attack class", { layer: "sdk_class" }, {}, {}, null, "layer"],
		["not KEV", {}, { kev: null }, {}, null, "not_kev"],
		["XSS by SDK class", {}, { generic: { sdk: ["xss"], edge: [] } }, {}, null, "xss"],
		["XSS by CRS 941", {}, { generic: { sdk: [], edge: [{ group: "941", rules: [] }] } }, {}, null, "xss"],
		["resolved", {}, { resolved: true }, {}, null, "no_exposure"],
		["too young (13 days)", { modeSince: daysAgo(13) }, {}, {}, null, "too_young"],
		["stepped back 10 days ago", { demotedAt: daysAgo(10) }, {}, {}, null, "recently_demoted"],
		["stepped back 31 days ago", { demotedAt: daysAgo(31) }, {}, {}, null, null],
		["SDK-only app (no Edge routes)", {}, {}, { appRoutes: {} }, null, "not_behind_edge"],
		["Edge without the SDK's runtime report", {}, {}, {}, [asset("shop", { runtime: false })], "no_sdk"],
		["no monitored attempt", {}, {}, { stats: new Map([["r1", { days: 14, monitored: 0 }]]) }, null, "no_traffic"],
		["counting gaps", {}, {}, { stats: new Map([["r1", { days: 10, monitored: 5 }]]) }, null, "no_traffic"],
		["no stats at all", {}, {}, { stats: new Map() }, null, "no_traffic"],
		["WAF exclusion on a pack rule", {}, {}, { excludedRuleIds: new Set([88000002]) }, null, "waf_exclusion"],
		// SHIELD: virtual patching — never proven to see its own exploit, or proven on another app or layer only.
		["not verified", {}, {}, { verified: new Set() }, null, "not_verified"],
		["no verification signal at all", {}, {}, { verified: undefined }, null, "not_verified"],
		["verified on another app only", {}, {}, { verified: new Set(["CVE-1|api|edge"]) }, null, "not_verified"],
		["verified in the SDK only", {}, {}, { verified: new Set(["CVE-1|shop|sdk"]) }, null, "not_verified"],
	];
	it.each(cases)("%s", (_name, r, e, s, assets, expected) => {
		expect(promoteBlocker(record(r), exposure("CVE-1", e, assets ?? undefined), signals(s), NOW)).toBe(expected);
	});

	it("counts a false-positive decision only for the app's sdk records, since they were created", () => {
		const fp = { app: "shop", attack: "virtual_patch", rule: "vp-1", action: "allow", createdAt: daysAgo(2) };
		expect(decisionMatches(fp, record({ layer: "sdk" }))).toBe(true);
		expect(decisionMatches({ ...fp, action: "block" }, record({ layer: "sdk" }))).toBe(false);
		expect(decisionMatches({ ...fp, app: "api" }, record({ layer: "sdk" }))).toBe(false);
		expect(decisionMatches({ ...fp, createdAt: daysAgo(30) }, record({ layer: "sdk" }))).toBe(false);
	});

	it("refuses a record whose advisory is not exposed", () => {
		expect(promoteBlocker(record(), undefined, signals(), NOW)).toBe("no_exposure");
	});
});

describe("planPromotions", () => {
	it("goes riskiest first, caps the run and says why the rest were skipped", () => {
		const records = [record({ id: "r1", advisory: "CVE-LOW", layer: "edge" }), record({ id: "r2", advisory: "CVE-HIGH", layer: "edge" }), record({ id: "r3", advisory: "CVE-NOKEV", layer: "edge" })];
		const exposures = [exposure("CVE-LOW", { severity: "medium", cvss: 5 }), exposure("CVE-HIGH", { epss: { score: 0.9, percentile: 0.99 } }), exposure("CVE-NOKEV", { kev: null })];
		const plan = planPromotions(records, exposures, signals(), NOW, 1);
		expect(plan.items).toEqual([{ id: "r2", advisory: "CVE-HIGH", asset: "shop", layer: "edge" }]);
		expect(plan.deferred).toBe(1);
		expect(plan.skipped).toEqual([{ id: "r3", reason: "not_kev" }]);
	});
});

// SHIELD: virtual patching — the SDK patch mode is one per app, so only Edge packs (a mode per pack) are promoted.
describe("planPromotions: Edge packs only", () => {
	const stats = (ids: string[]) => new Map(ids.map((id) => [id, { days: 14, monitored: 2 }]));
	const exposures = [exposure("CVE-A"), exposure("CVE-B")];

	it("never promotes an sdk protection, however clean, and still promotes a clean Edge pack", () => {
		const records = [record({ id: "s1", advisory: "CVE-A", layer: "sdk" }), record({ id: "s2", advisory: "CVE-B", layer: "sdk" }), record({ id: "e1", advisory: "CVE-A" })];
		const plan = planPromotions(records, exposures, signals({ stats: stats(["s1", "s2", "e1"]) }), NOW);
		expect(plan.items).toEqual([{ id: "e1", advisory: "CVE-A", asset: "shop", layer: "edge" }]);
		expect(plan.skipped).toEqual([
			{ id: "s1", reason: "sdk_waits_for_per_rule_modes" },
			{ id: "s2", reason: "sdk_waits_for_per_rule_modes" },
		]);
		expect(plan.deferred).toBe(0);
	});

	it("judges Edge packs one by one: a young pack does not hold another back", () => {
		const plan = planPromotions([record({ id: "e1", advisory: "CVE-A" }), record({ id: "e2", advisory: "CVE-B", modeSince: daysAgo(3) })], exposures, signals({ stats: stats(["e1", "e2"]) }), NOW);
		expect(plan.items.map((i) => i.id)).toEqual(["e1"]);
		expect(plan.skipped).toEqual([{ id: "e2", reason: "too_young" }]);
	});
});

describe("signals", () => {
	it("counts distinct stored days and monitored attempts over the last 14 days", () => {
		const rows = [
			{ protectionId: "r1", day: "2026-11-25", monitored: 2 },
			{ protectionId: "r1", day: new Date("2026-11-12T00:00:00Z"), monitored: 1 },
			{ protectionId: "r1", day: "2026-11-11", monitored: 50 },
		];
		expect(statSignals(rows, NOW).get("r1")).toEqual({ days: 2, monitored: 3 });
	});

	it("collects excluded rule ids from WAF exclusions and enabled disable/allow managed rules only", () => {
		const rules = [
			{ enabled: true, threat: { kind: "managed_rule", ruleId: 942100 }, action: { type: "disable" } },
			{ enabled: false, threat: { kind: "managed_rule", ruleId: 942200 }, action: { type: "allow" } },
			{ enabled: true, threat: { kind: "managed_rule", ruleId: 942300 }, action: { type: "block" } },
		];
		expect(Array.from(excludedRuleIdsOf([{ rules: [88000001] }], rules)).sort()).toEqual([88000001, 942100]);
	});

	it("builds a bounded, parameterized spike read and reads the spiked protections back", () => {
		const targets = [{ protectionId: "r1", advisory: "CVE-1", asset: "shop", layer: "edge" as const, basis: "rule" as const, keys: ["88000001"] }];
		const q = spikeQuery("otel_traces", targets, daysAgo(1), NOW)!;
		expect(q.sql).toContain("HAVING clients > {threshold:UInt32}");
		expect(q.sql).toContain("LIMIT 8");
		expect(q.params).toMatchObject({ apps: ["shop"], keys: [["88000001"]], threshold: 20 });
		expect(spikeQuery("t", [{ ...targets[0], layer: "sdk" }], daysAgo(1), NOW)).toBeNull();
		expect(spikedProtections(targets, [{ p: 1, clients: 21 }, { p: 2, clients: 99 }])).toEqual(["r1"]);
		expect(spikedProtections(targets, [{ p: 1, clients: 20 }])).toEqual([]);
	});
});

const noControl = { requireApproval: false, commentMode: "off", freeze: { enabled: false, startsAt: null, endsAt: null, reason: "", exceptionUserIds: [] } };
const layers = { appRoutes: { shop: ["web"] }, waf: { exclusions: [] }, stored: { set: { rules: [] } }, rasp: {} };

describe("promoteForEnvironment", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getAutoPromote as jest.Mock).mockResolvedValue({ mode: "kev", updatedAt: null });
		(moduleJobGate as jest.Mock).mockReturnValue({ allowsConfig: jest.fn(async () => true) });
		(getChangeControl as jest.Mock).mockResolvedValue(noControl);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({ list: { exposures: [exposure("CVE-1")], unavailable: [] }, layers });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { mode: string } }) => (where.mode === "block" ? [] : [record()]));
		(prisma.virtualPatchProtectionStat.findMany as jest.Mock).mockResolvedValue(Array.from({ length: 14 }, (_, i) => ({ protectionId: "r1", day: daysAgo(i), monitored: 1 })));
		(prisma.raspQueueDecision.findMany as jest.Mock).mockResolvedValue([]);
		(applyProtect as jest.Mock).mockResolvedValue({ kind: "done", changed: true, mode: "block", viaFlow: true });
		(currentVerifiedKeys as jest.Mock).mockResolvedValue(new Set(["CVE-1|shop|edge"]));
	});

	// SHIELD: virtual patching — verification is a condition of promotion.
	it("does not promote a clean pack no verification run proved, and reads this environment's verifications only", async () => {
		(currentVerifiedKeys as jest.Mock).mockResolvedValue(new Set());
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).promoted).toBe(0);
		expect(applyProtect).not.toHaveBeenCalled();
		expect((currentVerifiedKeys as jest.Mock).mock.calls[0][0]).toBe("cfg_a");
	});

	it("promotes a clean KEV protection through the Protect action with confirmBlock, marks it and audits it", async () => {
		const result = await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW);
		expect(result).toMatchObject({ promoted: 1, demoted: 0 });
		expect(applyProtect).toHaveBeenCalledWith(
			{ databaseConfigId: "cfg_a", projectId: "proj_a", userId: null, rulesCaller: null, automatic: "promote" },
			{ advisory: "CVE-1", asset: "shop", layer: "edge", mode: "block", confirmBlock: true },
			NOW
		);
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { promotedAt: NOW } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.promote", targetId: "shop", metadata: expect.objectContaining({ tenantId: "cfg_a", advisory: "CVE-1", from: "monitor", to: "block" }) }));
		// Only the caller's environment is read.
		expect((prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls.every(([q]) => q.where.databaseConfigId === "cfg_a")).toBe(true);
		expect((prisma.raspQueueDecision.findMany as jest.Mock).mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", action: { in: ["allow", "dismiss"] }, undoneAt: null });
	});

	it("reads only Edge packs in monitor as candidates", async () => {
		await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW);
		const query = (prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls.find(([q]) => q.where.mode === "monitor")[0];
		expect(query.where).toEqual({ databaseConfigId: "cfg_a", retiredAt: null, layer: "edge", mode: "monitor" });
	});

	it("does not promote a pack whose rules a WAF exclusion touches", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({ list: { exposures: [exposure("CVE-1")], unavailable: [] }, layers: { ...layers, waf: { exclusions: [{ rules: [88000001] }] } } });
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).promoted).toBe(0);
		expect(applyProtect).not.toHaveBeenCalled();
	});

	it("does not promote a record stepped back within 30 days", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { mode: string } }) => (where.mode === "block" ? [] : [record({ demotedAt: daysAgo(5) })]));
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).promoted).toBe(0);
		expect(applyProtect).not.toHaveBeenCalled();
	});

	it("does nothing when off (the default), unlicensed, under change control (freeze or approval) or when reports cannot be read", async () => {
		(getAutoPromote as jest.Mock).mockResolvedValueOnce({ mode: "off", updatedAt: null });
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).skipped).toBe("off");
		(moduleJobGate as jest.Mock).mockReturnValueOnce({ allowsConfig: jest.fn(async () => false) });
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).skipped).toBe("not_licensed");
		(getChangeControl as jest.Mock).mockResolvedValueOnce({ ...noControl, freeze: { ...noControl.freeze, enabled: true } });
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).skipped).toBe("change_control");
		(getChangeControl as jest.Mock).mockResolvedValueOnce({ ...noControl, requireApproval: true });
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).skipped).toBe("change_control");
		(readExposuresWithLayers as jest.Mock).mockResolvedValueOnce({ list: { exposures: [], unavailable: ["components"] }, layers });
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).skipped).toBe("components_unavailable");
		expect(applyProtect).not.toHaveBeenCalled();
	});

	it("steps a promoted Edge protection back on a spike, also where promotion is now off, with an audit record and an alert", async () => {
		(getAutoPromote as jest.Mock).mockResolvedValue({ mode: "off", updatedAt: null });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { mode: string; layer: string } }) => (where.mode === "block" && where.layer === "edge" ? [{ id: "r9", advisory: "CVE-1", asset: "shop", layer: "edge" }] : []));
		(edgeRows as jest.Mock).mockImplementation(async (_id: string, build: (t: string) => { sql: string } | null) => (build("otel_traces") ? [{ hour: "2026-11-25 11:00:00", p: 1, clients: 35 }] : []));
		(applyProtect as jest.Mock).mockResolvedValue({ kind: "done", changed: true, mode: "monitor", viaFlow: true });
		const result = await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW);
		expect(result).toMatchObject({ demoted: 1, skipped: "off" });
		expect(applyProtect).toHaveBeenCalledWith(expect.objectContaining({ automatic: "promote" }), { advisory: "CVE-1", asset: "shop", layer: "edge", mode: "monitor", confirmBlock: false }, NOW);
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "r9" }, data: { promotedAt: null, demotedAt: NOW, demotedReason: "spike" } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.demote", metadata: expect.objectContaining({ reason: "spike", from: "block", to: "monitor" }) }));
		expect(emitAlertEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "virtual_patch.demoted", organisationId: "org_a", databaseConfigId: "cfg_a", attributes: expect.objectContaining({ reason: "spike" }) }));
	});

	it("steps nothing back when the spike read fails or stays under the threshold", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { mode: string; layer: string } }) => (where.mode === "block" && where.layer === "edge" ? [{ id: "r9", advisory: "CVE-1", asset: "shop", layer: "edge" }] : []));
		(edgeRows as jest.Mock).mockRejectedValueOnce(new Error("down"));
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).demoted).toBe(0);
		(edgeRows as jest.Mock).mockResolvedValueOnce([]);
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).demoted).toBe(0);
		expect(applyProtect).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode: "monitor" }), expect.anything());
	});
});

// SHIELD: virtual patching — SDK groups the old app-wide rule promoted are stepped back; a person's block is not.
describe("promoteForEnvironment: retiring old SDK promotions", () => {
	const sdkRow = (id: string, advisory: string, promotedAt: Date | null) => ({ id, advisory, asset: "shop", layer: "sdk", promotedAt });
	const mockBlocking = (rows: ReturnType<typeof sdkRow>[]) =>
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { mode: string; layer: string } }) => (where.mode === "block" && where.layer === "sdk" ? rows : []));

	beforeEach(() => {
		jest.clearAllMocks();
		(getAutoPromote as jest.Mock).mockResolvedValue({ mode: "kev", updatedAt: null });
		(moduleJobGate as jest.Mock).mockReturnValue({ allowsConfig: jest.fn(async () => true) });
		(getChangeControl as jest.Mock).mockResolvedValue(noControl);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({ list: { exposures: [exposure("CVE-1"), exposure("CVE-2")], unavailable: [] }, layers });
	});

	it("steps an auto-promoted app's SDK patches back to monitor with sdk_auto_promotion_retired, also where promotion is off", async () => {
		(getAutoPromote as jest.Mock).mockResolvedValue({ mode: "off", updatedAt: null });
		mockBlocking([sdkRow("s1", "CVE-1", daysAgo(20)), sdkRow("s2", "CVE-2", daysAgo(20))]);
		// The first lowers the app's mode; the second finds it lowered already.
		(applyProtect as jest.Mock).mockResolvedValueOnce({ kind: "done", changed: true, mode: "monitor", viaFlow: true }).mockResolvedValueOnce({ kind: "done", changed: false, mode: "monitor", viaFlow: true });
		const result = await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW);
		expect(result).toMatchObject({ demoted: 2, skipped: "off" });
		expect(applyProtect).toHaveBeenCalledWith(expect.objectContaining({ automatic: "promote" }), { advisory: "CVE-1", asset: "shop", layer: "sdk", mode: "monitor", confirmBlock: false }, NOW);
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "s1" }, data: { promotedAt: null, demotedAt: NOW, demotedReason: "sdk_auto_promotion_retired" } });
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "s2" }, data: { promotedAt: null, demotedAt: NOW, demotedReason: "sdk_auto_promotion_retired", mode: "monitor", modeSince: NOW } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.demote", targetId: "shop", metadata: expect.objectContaining({ reason: "sdk_auto_promotion_retired", from: "block", to: "monitor", layer: "sdk" }) }));
		const query = (prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls.find(([q]) => q.where.layer === "sdk")[0];
		expect(query.where).toEqual({ databaseConfigId: "cfg_a", layer: "sdk", mode: "block", retiredAt: null });
	});

	it("leaves an app alone where a person set a block on an SDK patch", async () => {
		mockBlocking([sdkRow("s1", "CVE-1", daysAgo(20)), sdkRow("s3", "CVE-2", null)]);
		const result = await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW);
		expect(result.demoted).toBe(0);
		expect(applyProtect).not.toHaveBeenCalled();
		expect(prisma.virtualPatchProtection.update).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.demote" }));
	});

	it("leaves a person-set SDK block with no promotion untouched", async () => {
		mockBlocking([sdkRow("s3", "CVE-2", null)]);
		expect((await promoteForEnvironment("cfg_a", "org_a", "proj_a", NOW)).demoted).toBe(0);
		expect(applyProtect).not.toHaveBeenCalled();
	});
});

describe("demoteOnDecision", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(prisma.databaseConfig.findUnique as jest.Mock).mockResolvedValue({ projectId: "proj_a" });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([{ id: "r1", advisory: "CVE-1", asset: "shop", layer: "sdk" }]);
		(applyProtect as jest.Mock).mockResolvedValue({ kind: "done", changed: true, mode: "monitor", viaFlow: true });
	});

	it("steps the app's promoted SDK protections back on an allow or dismiss of its virtual patches", async () => {
		expect(await demoteOnDecision("cfg_a", { app: "shop", attack: "virtual_patch", action: "dismiss" }, NOW)).toBe(1);
		expect((prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a", asset: "shop", layer: "sdk", mode: "block", retiredAt: null, promotedAt: { not: null } });
		expect(applyProtect).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "cfg_a", automatic: "promote" }), { advisory: "CVE-1", asset: "shop", layer: "sdk", mode: "monitor", confirmBlock: false }, NOW);
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "r1" }, data: { promotedAt: null, demotedAt: NOW, demotedReason: "decision" } });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.demote", metadata: expect.objectContaining({ reason: "decision" }) }));
		expect(emitAlertEvent).toHaveBeenCalledWith(expect.objectContaining({ kind: "virtual_patch.demoted", severity: "warning" }));
	});

	it("ignores other decisions and other attacks", async () => {
		expect(await demoteOnDecision("cfg_a", { app: "shop", attack: "virtual_patch", action: "block" }, NOW)).toBe(0);
		expect(await demoteOnDecision("cfg_a", { app: "shop", attack: "sql_injection", action: "allow" }, NOW)).toBe(0);
		expect(prisma.virtualPatchProtection.findMany).not.toHaveBeenCalled();
	});

	it("never throws", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockRejectedValueOnce(new Error("db"));
		await expect(demoteOnDecision("cfg_a", { app: "shop", attack: "virtual_patch", action: "allow" }, NOW)).resolves.toBe(0);
	});
});
