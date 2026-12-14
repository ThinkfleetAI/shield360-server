/**
 * @jest-environment node
 *
 * SHIELD: managed tiers — each action runs, and is undone, through the code
 * path the console already uses for it (never a direct settings write): the
 * Edge deny list's block/unblock, the Known CVEs protect flow in block mode
 * and "off", the route WAF mode quick action, and trusted device revocation.
 * An action that changed nothing is undone as nothing. The acting admin needs
 * the console route's own permission.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/security/rules/http", () => ({ EDGE_MANAGE: "collector.manage", RASP_MANAGE: "policies.manage", RASP_READ: "compliance.dataprotection.view" }));
jest.mock("@/lib/platform/edge/block-address", () => ({
	blockEdgeAddress: jest.fn(async (_db: string, _u: string, address: string) => ({ ok: true, address, changed: true })),
	unblockEdgeAddress: jest.fn(async (_db: string, _u: string, address: string) => ({ ok: true, address, changed: true })),
	blockRefusal: jest.requireActual("@/lib/platform/edge/block-address").blockRefusal,
}));
jest.mock("@/lib/platform/edge/route-mode", () => ({
	setEdgeRouteMode: jest.fn(async (_db: string, _u: string, route: string, mode: string | null) => ({ ok: true, route, mode, before: "monitor", changed: true })),
}));
jest.mock("@/lib/security/patch-feed/protect-store", () => ({
	applyProtect: jest.fn(async () => ({ kind: "done", changed: true, mode: "block", viaFlow: true })),
}));
jest.mock("@/lib/platform/edge/device-registry", () => ({
	...jest.requireActual("@/lib/platform/edge/device-registry"),
	revokeDevice: jest.fn(async () => true),
}));
jest.mock("@/lib/platform/change-control/settings", () => ({ checkChange: jest.fn(async () => [null, { comment: "x" }]) }));
jest.mock("@/lib/billing/app-protection", () => ({ refuseUnprotectedApp: jest.fn(async () => null) }));

var mockDb: Record<string, any> = {
	edgeDevice: {
		findFirst: jest.fn(async () => ({ revokedAt: null })),
		updateMany: jest.fn(async () => ({ count: 1 })),
	},
};

import { blockEdgeAddress, unblockEdgeAddress } from "@/lib/platform/edge/block-address";
import { setEdgeRouteMode } from "@/lib/platform/edge/route-mode";
import { applyProtect } from "@/lib/security/patch-feed/protect-store";
import { revokeDevice } from "@/lib/platform/edge/device-registry";
import { checkChange } from "@/lib/platform/change-control/settings";
import { executeAction, missingPermission, undoAction, undoRecordOf, type ExecContext, type UndoRecord } from "@/lib/managed/executors";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const undoOf = (out: unknown) => (out as { undo: UndoRecord }).undo;
const env = { databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" };
const NOW = new Date("2026-11-23T12:00:00Z");
const ctx = (permissions: string[] = ["collector.manage", "policies.manage"]): ExecContext => ({
	env,
	asUserId: "admin_1",
	principal: { kind: "user", userId: "admin_1", organisationId: "org_a", roleKey: "admin", permissions: new Set(permissions) },
	now: NOW,
	comment: "Managed service action a1",
});

beforeEach(() => jest.clearAllMocks());

describe("block an address", () => {
	it("adds it to the Edge deny list as the admin, and undo takes it off", async () => {
		const out = await executeAction(ctx(), { kind: "block_address", address: "203.0.113.7" });
		expect(blockEdgeAddress).toHaveBeenCalledWith("db_a", "admin_1", "203.0.113.7");
		expect(out).toEqual({ ok: true, changed: true, undo: { kind: "block_address", address: "203.0.113.7", changed: true } });
		await undoAction(ctx(), undoOf(out));
		expect(unblockEdgeAddress).toHaveBeenCalledWith("db_a", "admin_1", "203.0.113.7");
	});

	it("leaves an address that was already blocked when undone", async () => {
		mocked(blockEdgeAddress).mockResolvedValueOnce({ ok: true, address: "203.0.113.7", changed: false });
		const out = await executeAction(ctx(), { kind: "block_address", address: "203.0.113.7" });
		expect(await undoAction(ctx(), undoOf(out))).toEqual({ ok: true, changed: false });
		expect(unblockEdgeAddress).not.toHaveBeenCalled();
	});

	it("reports the deny list's refusal", async () => {
		mocked(blockEdgeAddress).mockResolvedValueOnce({ ok: false, reason: "full" });
		expect(await executeAction(ctx(), { kind: "block_address", address: "203.0.113.7" })).toEqual({ ok: false, reason: "full" });
	});
});

describe("apply a virtual patch", () => {
	it("goes through the protect flow in block mode with the approval as confirmation, and undo switches it off", async () => {
		const out = await executeAction(ctx(), { kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" });
		expect(applyProtect).toHaveBeenCalledWith(
			expect.objectContaining({ databaseConfigId: "db_a", userId: "admin_1", rulesCaller: expect.objectContaining({ canManage: true, userId: "admin_1" }) }),
			expect.objectContaining({ advisory: "CVE-2025-29927", asset: "shop", layer: "edge", mode: "block", confirmBlock: true }),
			NOW
		);
		expect(out).toMatchObject({ ok: true, undo: { kind: "virtual_patch", layer: "edge", changed: true } });
		await undoAction(ctx(), undoOf(out));
		expect(mocked(applyProtect).mock.calls[1][1]).toMatchObject({ mode: "off" });
	});

	it("checks change control for the SDK layer, and reports what stopped it", async () => {
		await executeAction(ctx(), { kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "shop", layer: "sdk" });
		expect(checkChange).toHaveBeenCalledWith("org_a", "admin_1", "Managed service action a1");
		expect(mocked(applyProtect).mock.calls[0][0].rulesCaller).toBeNull();
		mocked(applyProtect).mockResolvedValueOnce({ kind: "response", response: { status: 202, json: async () => ({}) } });
		expect(await executeAction(ctx(), { kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" })).toEqual({ ok: false, reason: "change_approval" });
		mocked(applyProtect).mockResolvedValueOnce({ kind: "refused", reason: "not_behind_edge" });
		expect(await executeAction(ctx(), { kind: "virtual_patch", advisory: "CVE-2025-29927", asset: "shop", layer: "edge" })).toEqual({ ok: false, reason: "not_behind_edge" });
	});
});

describe("switch a route's WAF to block", () => {
	it("uses the route-mode quick action, and undo puts the mode from before back", async () => {
		const out = await executeAction(ctx(), { kind: "route_waf_block", route: "checkout" });
		expect(setEdgeRouteMode).toHaveBeenCalledWith("db_a", "admin_1", "checkout", "block");
		expect(out).toMatchObject({ ok: true, undo: { kind: "route_waf_block", route: "checkout", before: "monitor", changed: true } });
		await undoAction(ctx(), undoOf(out));
		expect(setEdgeRouteMode).toHaveBeenLastCalledWith("db_a", "admin_1", "checkout", "monitor");
	});
});

describe("revoke a trusted device", () => {
	it("revokes through the registry, and undo clears only that revocation", async () => {
		const out = await executeAction(ctx(), { kind: "revoke_device", kid: "dev_12345678" });
		expect(revokeDevice).toHaveBeenCalledWith("db_a", "dev_12345678", NOW);
		expect(out).toMatchObject({ ok: true, undo: { kind: "revoke_device", kid: "dev_12345678", revokedAt: NOW.toISOString(), changed: true } });
		await undoAction(ctx(), undoOf(out));
		expect(mockDb.edgeDevice.updateMany).toHaveBeenCalledWith({ where: { id: "dev_12345678", databaseConfigId: "db_a", revokedAt: NOW }, data: { revokedAt: null } });
	});

	it("leaves a device that was already revoked, and refuses another environment's", async () => {
		mockDb.edgeDevice.findFirst.mockResolvedValueOnce({ revokedAt: new Date("2026-01-01") });
		const out = await executeAction(ctx(), { kind: "revoke_device", kid: "dev_12345678" });
		expect(await undoAction(ctx(), undoOf(out))).toEqual({ ok: true, changed: false });
		expect(mockDb.edgeDevice.updateMany).not.toHaveBeenCalled();
		mockDb.edgeDevice.findFirst.mockResolvedValueOnce(null);
		expect(await executeAction(ctx(), { kind: "revoke_device", kid: "dev_12345678" })).toEqual({ ok: false, reason: "not_found" });
	});
});

describe("the acting admin", () => {
	it("needs the console route's permission for each action", () => {
		const none = { permissions: new Set<string>() };
		expect(missingPermission(none, { kind: "block_address", address: "203.0.113.7" })).toBe("collector.manage");
		expect(missingPermission({ permissions: new Set(["policies.manage"]) }, { kind: "virtual_patch", advisory: "CVE-1", asset: "a", layer: "sdk" })).toBeNull();
		expect(missingPermission({ permissions: new Set(["policies.manage"]) }, { kind: "virtual_patch", advisory: "CVE-1", asset: "a", layer: "edge" })).toBe("collector.manage");
		expect(missingPermission({ permissions: new Set(["*"]) }, { kind: "revoke_device", kid: "dev_12345678" })).toBeNull();
	});

	it("reads only well-formed undo records", () => {
		expect(undoRecordOf({ kind: "block_address", address: "203.0.113.7", changed: true })).toEqual({ kind: "block_address", address: "203.0.113.7", changed: true });
		expect(undoRecordOf({ kind: "rm -rf" })).toBeNull();
		expect(undoRecordOf(null)).toBeNull();
	});
});
