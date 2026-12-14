/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — automatic protection. The plan protects exposed
 * CVEs' SDK layers on apps whose SDK reported the package (also without
 * Edge) and their Edge layer only behind Edge, only layers
 * that are off, riskiest first, one SDK patch mode per app and one record per
 * app and class set, capped per run; it says which apps miss Edge or the SDK.
 * The run goes through the Protect action in monitor (never block), and does
 * nothing when switched off, unlicensed, held by change control or when the
 * reports cannot be read.
 */
jest.mock("@/lib/platform/change-control/settings", () => ({ getChangeControl: jest.fn() }));
jest.mock("@/lib/modules/jobs", () => ({ moduleJobGate: jest.fn() }));
jest.mock("@/lib/security/rasp/defaults", () => ({ getAutoPatch: jest.fn() }));
jest.mock("@/lib/security/patch-feed/protect-store", () => ({ applyProtect: jest.fn(), recordSdkBlockFound: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposuresWithLayers: jest.fn(), componentsUnavailable: (u: string[]) => u.includes("components") }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { databaseConfig: { findMany: jest.fn() }, virtualPatchProtection: { findMany: jest.fn(async () => []) } } }));

import { getChangeControl } from "@/lib/platform/change-control/settings";
import { moduleJobGate } from "@/lib/modules/jobs";
import { getAutoPatch } from "@/lib/security/rasp/defaults";
import prisma from "@/lib/prisma";
import { applyProtect, recordSdkBlockFound } from "@/lib/security/patch-feed/protect-store";
import { readExposuresWithLayers } from "@/lib/security/patch-feed/exposure-read";
import { planAutoProtect, riskOrder } from "@/lib/security/patch-feed/auto-protect";
import { autoProtectForEnvironment } from "@/lib/security/patch-feed/auto-protect-run";
import type { Exposure, ExposureAsset, LayerMode } from "@/lib/security/patch-feed/exposure";
import type { RaspAttackType } from "@/lib/security/rasp/types";

const OFF = { available: false, mode: "off" as LayerMode, viaFlow: false };

function asset(name: string, opts: { edge?: LayerMode | null; sdk?: LayerMode | null; classes?: RaspAttackType[]; classMode?: LayerMode; runtime?: boolean; status?: ExposureAsset["status"] } = {}): ExposureAsset {
	const classes = opts.classes ?? [];
	const runtime = opts.runtime ?? true;
	return {
		kind: "app",
		name,
		ecosystem: "npm",
		package: "pkg",
		version: "1.0.0",
		fixed: "1.0.1",
		reportedFixed: null,
		firstSeen: "2026-11-01T00:00:00.000Z",
		lastSeen: "2026-11-25T00:00:00.000Z",
		status: opts.status ?? "affected",
		sources: runtime ? ["runtime"] : ["code_scan"],
		edge: opts.edge ? { available: true, mode: opts.edge, viaFlow: false } : OFF,
		sdk: opts.sdk ? { available: true, mode: opts.sdk, viaFlow: false } : OFF,
		generic: {
			sdk: classes.length && runtime ? { available: true, mode: opts.classMode ?? "off", viaFlow: false, sdkClasses: classes, edgeClasses: [] } : { ...OFF, sdkClasses: classes, edgeClasses: [] },
			edge: { ...OFF, sdkClasses: [], edgeClasses: [] },
		},
	};
}

function exposure(advisory: string, assets: ExposureAsset[], extra: Partial<Exposure> = {}): Exposure {
	return {
		advisory,
		aliases: [],
		title: advisory,
		severity: "high",
		ecosystem: "npm",
		packages: ["pkg"],
		ranges: [],
		references: [],
		protections: { edge: [], sdk: [] },
		assets,
		resolved: false,
		firstSeen: "",
		lastSeen: "",
		origins: [],
		osv: [],
		cvss: null,
		kev: null,
		epss: null,
		coverage: "generic",
		generic: { sdk: assets[0]?.generic?.sdk.sdkClasses ?? [], edge: [] },
		...extra,
	};
}

const ROUTES = { shop: ["shop"], api: ["api"] };

describe("planAutoProtect", () => {
	it("protects the classes of an exposed CVE on an app behind Edge whose SDK reports it", () => {
		const plan = planAutoProtect([exposure("CVE-1", [asset("shop", { classes: ["path_traversal"] })])], ROUTES);
		expect(plan.items).toEqual([{ advisory: "CVE-1", asset: "shop", layer: "sdk_class" }]);
		expect(plan.missing).toEqual({ notBehindEdge: [], noSdk: [] });
	});

	// SHIELD: virtual patching — SDK-only apps get the SDK layers in monitor; Edge still needs Edge routes.
	it("protects an SDK-only app's SDK layers in monitor, and counts an app whose SDK did not report the package", () => {
		const plan = planAutoProtect([exposure("CVE-1", [asset("servflo", { sdk: "off", classes: ["path_traversal"] }), asset("api", { classes: ["path_traversal"], runtime: false })])], ROUTES);
		expect(plan.items).toEqual([
			{ advisory: "CVE-1", asset: "servflo", layer: "sdk" },
			{ advisory: "CVE-1", asset: "servflo", layer: "sdk_class" },
		]);
		expect(plan.missing).toEqual({ notBehindEdge: [], noSdk: ["api"] });
	});

	it("reports per layer: an SDK-only app gets its SDK layer and is named for the Edge layer it cannot get", () => {
		const edge = { id: "pack-1", ruleIds: [88000001], messages: [] };
		const servflo = { ...asset("servflo", { sdk: "off" }), edge: { available: false, reason: "not_behind_edge" as const, mode: "off" as LayerMode, viaFlow: false } };
		const plan = planAutoProtect([exposure("CVE-1", [servflo], { protections: { edge: [edge], sdk: [{ id: "vp-1", title: "", severity: "high", matches: [] }] } })], ROUTES);
		expect(plan.items).toEqual([{ advisory: "CVE-1", asset: "servflo", layer: "sdk" }]);
		expect(plan.missing).toEqual({ notBehindEdge: ["servflo"], noSdk: [] });
	});

	it("leaves a layer that is already on, and fixed or resolved exposures, alone", () => {
		const plan = planAutoProtect(
			[
				exposure("CVE-1", [asset("shop", { classes: ["sql_injection"], classMode: "block" })]),
				exposure("CVE-2", [asset("shop", { classes: ["ssrf"], status: "fixed" })]),
				exposure("CVE-3", [asset("shop", { classes: ["code_injection"] })], { resolved: true }),
			],
			ROUTES
		);
		expect(plan.items).toEqual([]);
	});

	it("switches the SDK patch mode once per app and a class set once per app", () => {
		const plan = planAutoProtect(
			[
				exposure("CVE-A", [asset("shop", { sdk: "off", classes: ["path_traversal"] })]),
				exposure("CVE-B", [asset("shop", { sdk: "off", classes: ["path_traversal"] })]),
				exposure("CVE-C", [asset("shop", { classes: ["ssrf"] })]),
			],
			ROUTES
		);
		expect(plan.items).toEqual([
			{ advisory: "CVE-A", asset: "shop", layer: "sdk" },
			{ advisory: "CVE-A", asset: "shop", layer: "sdk_class" },
			{ advisory: "CVE-C", asset: "shop", layer: "sdk_class" },
		]);
	});

	// SHIELD: virtual patching — Edge rule packs too, in monitor (a monitor pack never blocks).
	it("switches an off Edge layer on for an app behind Edge whose SDK reports the package, and leaves an Edge layer on alone", () => {
		const plan = planAutoProtect(
			[
				exposure("CVE-E", [asset("shop", { edge: "off" }), asset("api", { edge: "off", runtime: false }), asset("servflo", { edge: "off" })]),
				exposure("CVE-ON", [asset("shop", { edge: "block" })]),
			],
			ROUTES
		);
		expect(plan.items).toEqual([{ advisory: "CVE-E", asset: "shop", layer: "edge" }]);
		expect(plan.missing).toEqual({ notBehindEdge: ["servflo"], noSdk: ["api"] });
	});

	it("goes riskiest first (known exploited, EPSS, severity) and defers past the cap", () => {
		const low = exposure("CVE-LOW", [asset("shop", { classes: ["xss"] })], { severity: "low" });
		const epss = exposure("CVE-EPSS", [asset("shop", { classes: ["ssrf"] })], { epss: { score: 0.4, percentile: 0.9 } });
		const kev = exposure("CVE-KEV", [asset("shop", { classes: ["command_injection"] })], { kev: { dateAdded: "2026-01-01" } });
		expect([low, epss, kev].sort(riskOrder).map((e) => e.advisory)).toEqual(["CVE-KEV", "CVE-EPSS", "CVE-LOW"]);
		const plan = planAutoProtect([low, epss, kev], ROUTES, 2);
		expect(plan.items.map((i) => i.advisory)).toEqual(["CVE-KEV", "CVE-EPSS"]);
		expect(plan.deferred).toBe(1);
	});
});

const noControl = { requireApproval: false, commentMode: "off", freeze: { enabled: false, startsAt: null, endsAt: null, reason: "", exceptionUserIds: [] } };
const rasp = { own: jest.fn(), effective: jest.fn(), apply: jest.fn() };

describe("autoProtectForEnvironment", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(getAutoPatch as jest.Mock).mockResolvedValue({ mode: "monitor", updatedAt: null });
		(moduleJobGate as jest.Mock).mockReturnValue({ allowsConfig: jest.fn(async () => true) });
		(getChangeControl as jest.Mock).mockResolvedValue(noControl);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({
			list: { exposures: [exposure("CVE-1", [asset("shop", { classes: ["path_traversal"] }), asset("servflo", { classes: ["path_traversal"] })])], unavailable: [] },
			layers: { appRoutes: ROUTES, rasp },
		});
		(applyProtect as jest.Mock).mockResolvedValue({ kind: "done", changed: true, mode: "monitor", viaFlow: true });
	});

	it("protects through the Protect action, in monitor, with no user, also on an SDK-only app", async () => {
		const result = await autoProtectForEnvironment("cfg_a", "org_a", "proj_a");
		expect(applyProtect).toHaveBeenCalledTimes(2);
		const [ctx, input] = (applyProtect as jest.Mock).mock.calls[0];
		expect(ctx).toEqual({ databaseConfigId: "cfg_a", projectId: "proj_a", userId: null, rulesCaller: null });
		expect(input).toEqual({ advisory: "CVE-1", asset: "shop", layer: "sdk_class", mode: "monitor", confirmBlock: false });
		expect((applyProtect as jest.Mock).mock.calls[1][1]).toEqual({ advisory: "CVE-1", asset: "servflo", layer: "sdk_class", mode: "monitor", confirmBlock: false });
		expect(result).toMatchObject({ protected: 2, missing: { notBehindEdge: 0, noSdk: 0 } });
	});

	it("switches Edge packs on through the Protect action in monitor, never block", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValueOnce({ list: { exposures: [exposure("CVE-E", [asset("shop", { edge: "off" })])], unavailable: [] }, layers: { appRoutes: ROUTES, rasp } });
		await autoProtectForEnvironment("cfg_a", "org_a", "proj_a");
		expect(applyProtect).toHaveBeenCalledWith({ databaseConfigId: "cfg_a", projectId: "proj_a", userId: null, rulesCaller: null }, { advisory: "CVE-E", asset: "shop", layer: "edge", mode: "monitor", confirmBlock: false }, expect.any(Date));
	});

	it("does nothing when switched off, unlicensed, held by change control or when the reports cannot be read", async () => {
		(getAutoPatch as jest.Mock).mockResolvedValueOnce({ mode: "off", updatedAt: null });
		expect((await autoProtectForEnvironment("cfg_a", "org_a", "proj_a")).skipped).toBe("off");

		(moduleJobGate as jest.Mock).mockReturnValueOnce({ allowsConfig: jest.fn(async () => false) });
		expect((await autoProtectForEnvironment("cfg_a", "org_a", "proj_a")).skipped).toBe("not_licensed");

		(getChangeControl as jest.Mock).mockResolvedValueOnce({ ...noControl, requireApproval: true });
		expect((await autoProtectForEnvironment("cfg_a", "org_a", "proj_a")).skipped).toBe("change_control");

		(readExposuresWithLayers as jest.Mock).mockResolvedValueOnce({ list: { exposures: [], unavailable: ["components"] }, layers: { appRoutes: {}, rasp } });
		expect((await autoProtectForEnvironment("cfg_a", "org_a", "proj_a")).skipped).toBe("components_unavailable");

		expect(applyProtect).not.toHaveBeenCalled();
	});
});

// SHIELD: virtual patching — an SDK patch on an app whose SDK mode a person set to block blocks at once: recorded as block, never lowered.
describe("autoProtectForEnvironment: an app already in SDK block", () => {
	const sdkPatch = { sdk: [{ id: "vp-1", title: "", severity: "critical" as const, matches: [] }], edge: [] };
	const blockApp = () => ({ ...asset("shop"), sdk: { available: true, mode: "block" as LayerMode, viaFlow: false } });

	beforeEach(() => {
		jest.clearAllMocks();
		(getAutoPatch as jest.Mock).mockResolvedValue({ mode: "monitor", updatedAt: null });
		(moduleJobGate as jest.Mock).mockReturnValue({ allowsConfig: jest.fn(async () => true) });
		(getChangeControl as jest.Mock).mockResolvedValue(noControl);
		rasp.own.mockReturnValue({ attacks: { virtual_patch: "block" } });
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({ list: { exposures: [exposure("CVE-9", [blockApp()], { protections: sdkPatch })], unavailable: [] }, layers: { appRoutes: ROUTES, rasp } });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
	});

	it("records the new SDK patch as block, its real state, and never lowers the person's block", async () => {
		const result = await autoProtectForEnvironment("cfg_a", "org_a", "proj_a", new Date("2026-11-25T12:00:00Z"));
		expect(recordSdkBlockFound).toHaveBeenCalledWith({ databaseConfigId: "cfg_a", projectId: "proj_a", userId: null, rulesCaller: null }, { advisory: "CVE-9", asset: "shop" }, "block", expect.any(Date));
		expect(applyProtect).not.toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ layer: "sdk" }), expect.anything());
		expect(result.recordedBlock).toBe(1);
	});

	it("records nothing as block where the old automatic promotion set the block (the promotion run steps it back)", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([{ asset: "shop" }]);
		const result = await autoProtectForEnvironment("cfg_a", "org_a", "proj_a");
		expect(recordSdkBlockFound).not.toHaveBeenCalled();
		expect(result.recordedBlock).toBe(0);
		expect((prisma.virtualPatchProtection.findMany as jest.Mock).mock.calls[0][0].where).toMatchObject({ databaseConfigId: "cfg_a", layer: "sdk", mode: "block", promotedAt: { not: null } });
	});

	it("leaves an SDK patch already recorded for the advisory alone", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({
			list: { exposures: [exposure("CVE-9", [{ ...blockApp(), sdk: { available: true, mode: "block", viaFlow: true } }], { protections: sdkPatch })], unavailable: [] },
			layers: { appRoutes: ROUTES, rasp },
		});
		expect((await autoProtectForEnvironment("cfg_a", "org_a", "proj_a")).recordedBlock).toBe(0);
		expect(recordSdkBlockFound).not.toHaveBeenCalled();
	});
});
