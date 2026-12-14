/**
 * @jest-environment node
 *
 * SHIELD: virtual patching — the scheduled auto-retire. A resolved exposure's
 * protections switched on from Known CVEs are retired and switched back
 * (Edge packs in one rule set version, SDK modes in the app's settings),
 * audited with whether anything was turned off; a protection changed by hand
 * since is retired without being touched; nothing happens while the exposure
 * is open, while change control holds changes, or when the reports cannot be
 * read.
 */
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/change-control/settings", () => ({ getChangeControl: jest.fn() }));
jest.mock("@/lib/security/rules/store", () => ({ saveRuleSet: jest.fn(async () => ({})), StaleRuleSetError: class extends Error {} }));
jest.mock("@/lib/security/rasp/settings", () => ({ saveRaspSettings: jest.fn(async () => ({})) }));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({ readExposuresWithLayers: jest.fn(), componentsUnavailable: (u: string[]) => u.includes("components") || u.includes("code_components") }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { virtualPatchProtection: { findMany: jest.fn(), update: jest.fn() }, databaseConfig: { findUnique: jest.fn() }, containmentPolicy: { findUnique: jest.fn(), update: jest.fn() } } }));

import { recordAuditEvent } from "@/lib/audit/route";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import prisma from "@/lib/prisma";
import { readExposuresWithLayers } from "@/lib/security/patch-feed/exposure-read";
import { retireForEnvironment } from "@/lib/security/patch-feed/retire-run";
import { saveRaspSettings } from "@/lib/security/rasp/settings";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
import { saveRuleSet } from "@/lib/security/rules/store";

const PACK = "next-middleware-subrequest";
const EDGE = { id: "e1", advisory: "CVE-2025-29927", asset: "shop", layer: "edge", mode: "monitor", previous: { packs: { [PACK]: null } } };
const SDK = { id: "s1", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk", mode: "monitor", previous: { attack: null } };
const noControl = { requireApproval: false, commentMode: "off", freeze: { enabled: false, startsAt: null, endsAt: null, reason: "", exceptionUserIds: [] } };

function state({ resolved, packs = { [PACK]: true }, sdkMode = "monitor", unavailable = [] }: { resolved: boolean; packs?: Record<string, boolean>; sdkMode?: string | null; unavailable?: string[] }) {
	const own = { ...defaultRaspSettings("shop"), attacks: sdkMode ? { virtual_patch: sdkMode } : {} };
	return {
		list: { exposures: [{ advisory: "CVE-2025-29927", resolved, assets: [] }], unavailable },
		layers: {
			stored: { set: { rules: [], groups: { packs, crawlerVerify: null } }, hash: "h1", appRoutes: {}, version: 3 },
			waf: { rulePacks: [] },
			appRoutes: {},
			rasp: { own: () => own, effective: () => own, apply: (s: unknown) => s },
		},
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([EDGE, SDK]);
	(getChangeControl as jest.Mock).mockResolvedValue(noControl);
});

describe("retireForEnvironment", () => {
	it("switches back what Known CVEs switched on once the exposure is resolved, and audits it", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: true }));
		const result = await retireForEnvironment("cfg_a", "org_a");
		expect(result).toMatchObject({ retired: 2, turnedOff: 2 });
		const [db, set, , meta] = (saveRuleSet as jest.Mock).mock.calls[0];
		expect(db).toBe("cfg_a");
		expect(set.groups.packs).toEqual({});
		expect(meta).toMatchObject({ userId: null, baseHash: "h1" });
		expect((saveRaspSettings as jest.Mock).mock.calls[0][1].attacks).toEqual({});
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "e1" }, data: expect.objectContaining({ retiredReason: "resolved" }) });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.retire", metadata: expect.objectContaining({ tenantId: "cfg_a", turnedOff: true }) }));
	});

	it("never turns off a protection changed by hand since: retired, untouched", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: true, packs: { [PACK]: false }, sdkMode: "block" }));
		const result = await retireForEnvironment("cfg_a", "org_a");
		expect(result).toMatchObject({ retired: 2, turnedOff: 0 });
		expect(saveRuleSet).not.toHaveBeenCalled();
		expect(saveRaspSettings).not.toHaveBeenCalled();
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "s1" }, data: expect.objectContaining({ retiredReason: "changed_elsewhere" }) });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ metadata: expect.objectContaining({ turnedOff: false }) }));
	});

	it("does nothing while the exposure is open", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: false }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 0 });
		expect(prisma.virtualPatchProtection.update).not.toHaveBeenCalled();
	});

	it("waits while change control holds changes, or when what apps reported cannot be read", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: true }));
		(getChangeControl as jest.Mock).mockResolvedValue({ ...noControl, freeze: { ...noControl.freeze, enabled: true, reason: "release" } });
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "change_control", retired: 0 });
		(getChangeControl as jest.Mock).mockResolvedValue({ ...noControl, requireApproval: true });
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "change_control" });
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: true, unavailable: ["components"] }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "components_unavailable" });
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: true, unavailable: ["code_components"] }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "components_unavailable" });
		expect(saveRuleSet).not.toHaveBeenCalled();
		expect(prisma.virtualPatchProtection.update).not.toHaveBeenCalled();
	});

	it("reads nothing where no protection was switched on here", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([]);
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "no_records" });
		expect(readExposuresWithLayers).not.toHaveBeenCalled();
	});
});

// SHIELD: generic protection — an app's attack classes switched on from Known CVEs.
describe("retireForEnvironment (sdk_class)", () => {
	const CLASS = (id: string, advisory: string, asset = "shop", mode = "monitor") => ({ id, advisory, asset, layer: "sdk_class", mode, previous: { attacks: { sql_injection: null } } });
	const classState = (open: string[], attacks: Record<string, string>) => {
		const own = { ...defaultRaspSettings("shop"), attacks };
		return {
			list: { exposures: [{ advisory: "CVE-A", resolved: !open.includes("CVE-A"), assets: [] }, { advisory: "CVE-B", resolved: !open.includes("CVE-B"), assets: [] }], unavailable: [] },
			layers: { stored: null, waf: null, appRoutes: {}, rasp: { own: () => own, effective: () => own, apply: (s: unknown) => s } },
		};
	};

	it("puts the class back once its exposure is resolved and nothing else needs it", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CLASS("c1", "CVE-A")]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(classState([], { sql_injection: "monitor" }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 1, turnedOff: 1 });
		const [db, settings] = (saveRaspSettings as jest.Mock).mock.calls[0];
		expect(db).toBe("cfg_a");
		expect(settings.attacks).toEqual({});
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: expect.objectContaining({ retiredReason: "resolved" }) });
	});

	it("keeps the class on while another open CVE's record of the same app needs it", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CLASS("c1", "CVE-A"), CLASS("c2", "CVE-B")]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(classState(["CVE-B"], { sql_injection: "monitor" }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 1, turnedOff: 0 });
		expect(saveRaspSettings).not.toHaveBeenCalled();
	});

	it("ignores another app's record of the same class", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CLASS("c1", "CVE-A"), CLASS("c2", "CVE-B", "cart")]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(classState(["CVE-B"], { sql_injection: "monitor" }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 1, turnedOff: 1 });
		expect((saveRaspSettings as jest.Mock).mock.calls[0][1].attacks).toEqual({});
	});

	it("leaves a class changed by hand since", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CLASS("c1", "CVE-A")]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(classState([], { sql_injection: "block" }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 1, turnedOff: 0 });
		expect(saveRaspSettings).not.toHaveBeenCalled();
	});

	it("waits when the RASP settings cannot be read", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CLASS("c1", "CVE-A")]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue({ ...classState([], {}), layers: { stored: null, waf: null, appRoutes: {}, rasp: null } });
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "settings_unavailable" });
	});
});

describe("retireForEnvironment with an environment's own approved patch", () => {
	it("switches its Edge pack back off once the exposure is resolved, like any other pack", async () => {
		const ORG = "org-0a1b2c3d";
		const edge = { ...EDGE, previous: { packs: { [ORG]: null } } };
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([edge]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: true, packs: { [ORG]: true } }));
		const result = await retireForEnvironment("cfg_a", "org_a");
		expect(result).toMatchObject({ retired: 1, turnedOff: 1 });
		expect((saveRuleSet as jest.Mock).mock.calls[0][1].groups.packs).toEqual({});
	});

	it("leaves it on while the exposure is open", async () => {
		const ORG = "org-0a1b2c3d";
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([{ ...EDGE, previous: { packs: { [ORG]: null } } }]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(state({ resolved: false, packs: { [ORG]: true } }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 0 });
		expect(saveRuleSet).not.toHaveBeenCalled();
	});
});

// SHIELD: virtual patching, OS layer — containment records retire per asset, once its OS package is fixed.
describe("retireForEnvironment with runtime containment", () => {
	const CONTAINED = { id: "c1", advisory: "CVE-2026-0001", asset: "api", layer: "containment", mode: "monitor", previous: { mode: "off" }, createdAt: new Date(1) };
	const OTHER = { ...CONTAINED, id: "c2", advisory: "CVE-2026-0002", createdAt: new Date(2) };
	const exposures = (status: string) => [
		{ advisory: "CVE-2026-0001", resolved: status !== "affected", assets: [{ name: "api", status }] },
		{ advisory: "CVE-2026-0002", resolved: false, assets: [{ name: "api", status: "affected" }] },
	];
	const listing = (status: string) => ({ ...state({ resolved: true }), list: { exposures: exposures(status), unavailable: [] } });

	beforeEach(() => {
		(prisma.containmentPolicy.findUnique as jest.Mock).mockResolvedValue({ id: "p1", mode: "monitor" });
	});

	it("turns containment off when the fixed package is reported and nothing else holds it", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockImplementation(async ({ where }: { where: { layer?: string } }) => (where.layer ? [CONTAINED] : [CONTAINED]));
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(listing("fixed"));
		const result = await retireForEnvironment("cfg_a", "org_a");
		expect(result).toMatchObject({ retired: 1, turnedOff: 1 });
		expect(prisma.containmentPolicy.update).toHaveBeenCalledWith({ where: { id: "p1" }, data: { mode: "off" } });
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: expect.objectContaining({ retiredReason: "resolved" }) });
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.retire", metadata: expect.objectContaining({ layer: "containment", turnedOff: true }) }));
	});

	it("keeps it on while another open CVE's record holds it, and does nothing while the asset is affected", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CONTAINED, OTHER]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(listing("fixed"));
		await retireForEnvironment("cfg_a", "org_a");
		expect(prisma.containmentPolicy.update).not.toHaveBeenCalled();
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "c1" }, data: expect.objectContaining({ retiredReason: "still_needed" }) });
		jest.clearAllMocks();
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(listing("affected"));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 0 });
		expect(prisma.virtualPatchProtection.update).not.toHaveBeenCalled();
	});

	it("waits while change control holds changes", async () => {
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([CONTAINED]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(listing("fixed"));
		(getChangeControl as jest.Mock).mockResolvedValue({ ...noControl, requireApproval: true });
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ skipped: "change_control" });
		expect(prisma.containmentPolicy.update).not.toHaveBeenCalled();
	});
});
