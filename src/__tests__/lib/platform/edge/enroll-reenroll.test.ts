/**
 * @jest-environment node
 *
 * SHIELD: no Edge instance pile-up — when an instance enrolls, the earlier
 * instances with the same enrollment token and name that have been silent
 * for over ten minutes are revoked, in the same transaction.
 */

import { hashSecret } from "@/lib/platform/collector/enrollment";

const tx = {
	edgeInstance: { findMany: jest.fn(), create: jest.fn() },
	collectorDevice: { create: jest.fn(), updateMany: jest.fn() },
	edgeEnrollmentToken: { update: jest.fn() },
};
const mockFindToken = jest.fn();
const mockTransaction = jest.fn(async (fn: (t: typeof tx) => unknown) => fn(tx));

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { edgeEnrollmentToken: { findUnique: (...a: unknown[]) => mockFindToken(...a) }, $transaction: (fn: (t: unknown) => unknown) => mockTransaction(fn as never) },
}));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: async () => false }));

import { EDGE_REENROLL_SILENT_MS, enrollEdge } from "@/lib/platform/edge/store";

const TOKEN = "s360e_" + "a".repeat(40);

beforeEach(() => {
	jest.clearAllMocks();
	mockFindToken.mockResolvedValue({ id: "tok1", tokenHash: hashSecret(TOKEN), databaseConfigId: "db1", revokedAt: null, expiresAt: null });
	tx.collectorDevice.create.mockResolvedValue({ id: "dev-new" });
	tx.edgeInstance.create.mockResolvedValue({ id: "inst-new" });
	tx.edgeInstance.findMany.mockResolvedValue([]);
});

it("revokes earlier silent instances of the same token and name, in the transaction", async () => {
	tx.edgeInstance.findMany.mockResolvedValue([{ deviceId: "dev-old-1" }, { deviceId: "dev-old-2" }]);
	const before = Date.now();
	const res = await enrollEdge({ token: TOKEN, name: "edge-prod", hostname: "pod-1", version: "1.7.0" });
	expect(res.ok).toBe(true);
	expect(mockTransaction).toHaveBeenCalledTimes(1);
	const where = tx.edgeInstance.findMany.mock.calls[0][0].where;
	expect(where).toEqual(expect.objectContaining({ databaseConfigId: "db1", enrollmentTokenId: "tok1", name: "edge-prod" }));
	const cutoff = where.OR[0].lastHeartbeatAt.lt as Date;
	expect(before - cutoff.getTime()).toBeGreaterThanOrEqual(EDGE_REENROLL_SILENT_MS - 1000);
	expect(before - cutoff.getTime()).toBeLessThanOrEqual(EDGE_REENROLL_SILENT_MS + 1000);
	expect(where.OR[1]).toEqual({ lastHeartbeatAt: null, enrolledAt: { lt: cutoff } });
	expect(tx.collectorDevice.updateMany).toHaveBeenCalledWith({
		where: { id: { in: ["dev-old-1", "dev-old-2"] }, databaseConfigId: "db1", kind: "edge", revokedAt: null },
		data: { revokedAt: expect.any(Date) },
	});
	// The revocation happens before the new instance is created, and never touches it.
	expect(tx.collectorDevice.updateMany.mock.invocationCallOrder[0]).toBeLessThan(tx.collectorDevice.create.mock.invocationCallOrder[0]);
	expect(tx.collectorDevice.updateMany.mock.calls[0][0].where.id.in).not.toContain("dev-new");
});

it("revokes nothing when no earlier instance is silent", async () => {
	const res = await enrollEdge({ token: TOKEN, name: "edge-prod", hostname: "pod-1", version: "1.7.0" });
	expect(res.ok).toBe(true);
	expect(tx.collectorDevice.updateMany).not.toHaveBeenCalled();
	expect(tx.collectorDevice.create).toHaveBeenCalled();
});

it("revokes nothing for a refused token", async () => {
	mockFindToken.mockResolvedValue({ id: "tok1", tokenHash: hashSecret(TOKEN), databaseConfigId: "db1", revokedAt: new Date(), expiresAt: null });
	const res = await enrollEdge({ token: TOKEN, name: "edge-prod", hostname: "pod-1", version: "1.7.0" });
	expect(res.ok).toBe(false);
	expect(mockTransaction).not.toHaveBeenCalled();
});
