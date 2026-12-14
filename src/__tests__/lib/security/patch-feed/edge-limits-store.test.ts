/**
 * @jest-environment node
 *
 * SHIELD: per-route request limits — the edge_limits layer written through the
 * Edge settings (protect-store.ts applyProtect), recorded so only it is put
 * back, audited, never blocking without a person, refused where Edge does not
 * read limits; and put back by retire (retire-run.ts).
 */
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/change-control/settings", () => ({ getChangeControl: jest.fn() }));
jest.mock("@/lib/security/rules/store", () => ({ saveRuleSet: jest.fn(async () => ({})), StaleRuleSetError: class extends Error {} }));
jest.mock("@/lib/security/rules/http", () => ({ commitRuleSet: jest.fn() }));
jest.mock("@/lib/security/rasp/settings", () => ({ saveRaspSettings: jest.fn(async () => ({})) }));
jest.mock("@/lib/platform/edge/store", () => ({ getEdgeSettings: jest.fn(), saveEdgeSettings: jest.fn(async () => ({})) }));
jest.mock("@/lib/security/patch-feed/edge-limits", () => ({
	...jest.requireActual("@/lib/security/patch-feed/edge-limits"),
	readRouteBodyP99: jest.fn(async () => ({ api: 3 << 20 })),
}));
jest.mock("@/lib/security/patch-feed/exposure-read", () => ({
	readExposuresWithLayers: jest.fn(),
	activeFlows: jest.fn(async () => []),
	attackModeOf: jest.fn(),
	sdkModeOf: jest.fn(),
	componentsUnavailable: (u: string[]) => u.includes("components"),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ queryScopedTracesSql: jest.fn(), traceReadScope: jest.fn() }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		virtualPatchProtection: { findUnique: jest.fn(async () => null), findMany: jest.fn(), upsert: jest.fn(), update: jest.fn() },
		databaseConfig: { findUnique: jest.fn() },
		containmentPolicy: { findUnique: jest.fn(), update: jest.fn() },
	},
}));

import { recordAuditEvent } from "@/lib/audit/route";
import { getChangeControl } from "@/lib/platform/change-control/settings";
import { getEdgeSettings, saveEdgeSettings } from "@/lib/platform/edge/store";
import prisma from "@/lib/prisma";
import { readExposuresWithLayers } from "@/lib/security/patch-feed/exposure-read";
import { genericClassesOf } from "@/lib/security/patch-feed/generic";
import { applyProtect } from "@/lib/security/patch-feed/protect-store";
import { retireForEnvironment } from "@/lib/security/patch-feed/retire-run";
import { emptyEdgeWaf } from "@/lib/platform/edge/waf-settings";

const CTX = { databaseConfigId: "cfg_a", projectId: "p1", userId: null, rulesCaller: null };
const INPUT = { advisory: "CVE-2026-9", asset: "shop", layer: "edge_limits" as const, mode: "monitor" as const, confirmBlock: false };

function read({ supported = true, resolved = false } = {}) {
	return {
		list: {
			exposures: [{ advisory: "CVE-2026-9", resolved, generic: genericClassesOf(["CWE-400"], "npm"), protections: { edge: [], sdk: [] }, assets: [{ name: "shop", sources: ["runtime"] }] }],
			unavailable: [],
		},
		layers: { stored: null, waf: emptyEdgeWaf(), appRoutes: { shop: ["web", "api"] }, rasp: null, limitsSupported: supported },
	};
}

beforeEach(() => {
	jest.clearAllMocks();
	(getEdgeSettings as jest.Mock).mockResolvedValue({ budget: null, waf: { ...emptyEdgeWaf(), limits: { web: { jsonDepth: { value: 10, mode: "block" } } } } });
	(getChangeControl as jest.Mock).mockResolvedValue({ requireApproval: false, freeze: { enabled: false } });
});

describe("applyProtect (edge_limits)", () => {
	it("switches the limits on in monitor, fitted to the route, records and audits it", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(read());
		const out = await applyProtect(CTX, INPUT);
		expect(out).toEqual({ kind: "done", changed: true, mode: "monitor", viaFlow: true });
		const [db, user, patch] = (saveEdgeSettings as jest.Mock).mock.calls[0];
		expect([db, user]).toEqual(["cfg_a", null]);
		// A limit someone set in block stays; the observed p99 sizes the api route's body limit.
		expect(patch.waf.limits.web.jsonDepth).toEqual({ value: 10, mode: "block" });
		expect(patch.waf.limits.web.bodyBytes).toEqual({ value: 1 << 20, mode: "monitor" });
		expect(patch.waf.limits.api.bodyBytes).toEqual({ value: 16 << 20, mode: "monitor" });
		expect(patch.waf.limits.api.jsonDepth).toEqual({ value: 64, mode: "monitor" });
		const record = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0];
		expect(record.create).toMatchObject({ layer: "edge_limits", mode: "monitor", asset: "shop" });
		expect(record.create.previous.routes.web.jsonDepth).toBeUndefined();
		expect(recordAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "virtual_patch.protect", metadata: expect.objectContaining({ layer: "edge_limits", changed: true }) }));
	});

	it("refuses where an Edge instance does not read limits, and never blocks without a person", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(read({ supported: false }));
		expect(await applyProtect(CTX, INPUT)).toEqual({ kind: "refused", reason: "edge_outdated" });
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(read());
		expect(await applyProtect(CTX, { ...INPUT, mode: "block", confirmBlock: true })).toEqual({ kind: "unavailable" });
		expect(await applyProtect({ ...CTX, userId: "u1" }, { ...INPUT, mode: "block" })).toEqual({ kind: "refused", reason: "confirm_block" });
		expect(saveEdgeSettings).not.toHaveBeenCalled();
	});

	it("off puts back what it set and leaves what was there", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(read());
		await applyProtect(CTX, INPUT);
		const written = (saveEdgeSettings as jest.Mock).mock.calls[0][2].waf;
		const previous = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].create.previous;
		(getEdgeSettings as jest.Mock).mockResolvedValue({ budget: null, waf: written });
		(prisma.virtualPatchProtection.findUnique as jest.Mock).mockResolvedValue({ id: "l1", mode: "monitor", previous, retiredAt: null });
		const out = await applyProtect({ ...CTX, userId: "u1" }, { ...INPUT, mode: "off" });
		expect(out).toMatchObject({ kind: "done", changed: true, viaFlow: false });
		expect((saveEdgeSettings as jest.Mock).mock.calls[1][2].waf.limits).toEqual({ web: { jsonDepth: { value: 10, mode: "block" } } });
	});
});

describe("retireForEnvironment (edge_limits)", () => {
	it("puts each route's limits back once the exposure is resolved", async () => {
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(read());
		await applyProtect(CTX, INPUT);
		const written = (saveEdgeSettings as jest.Mock).mock.calls[0][2].waf;
		const previous = (prisma.virtualPatchProtection.upsert as jest.Mock).mock.calls[0][0].create.previous;
		(getEdgeSettings as jest.Mock).mockResolvedValue({ budget: null, waf: written });
		(prisma.virtualPatchProtection.findMany as jest.Mock).mockResolvedValue([{ id: "l1", advisory: "CVE-2026-9", asset: "shop", layer: "edge_limits", mode: "monitor", previous }]);
		(readExposuresWithLayers as jest.Mock).mockResolvedValue(read({ resolved: true }));
		expect(await retireForEnvironment("cfg_a", "org_a")).toMatchObject({ retired: 1, turnedOff: 1 });
		const [db, user, patch] = (saveEdgeSettings as jest.Mock).mock.calls[1];
		expect([db, user]).toEqual(["cfg_a", null]);
		expect(patch.waf.limits).toEqual({ web: { jsonDepth: { value: 10, mode: "block" } } });
		expect(prisma.virtualPatchProtection.update).toHaveBeenCalledWith({ where: { id: "l1" }, data: expect.objectContaining({ retiredReason: "resolved" }) });
	});
});
