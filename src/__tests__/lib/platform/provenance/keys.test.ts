/**
 * @jest-environment node
 *
 * SHIELD: activity provenance integrity — rotating the signing key keeps the
 * old public half, so what it signed stays verifiable, and the tenant's keys
 * are the current one and every retired one.
 */
const mockDb = {
	attestationKey: { findUnique: jest.fn(), update: jest.fn(), create: jest.fn() },
	retiredAttestationKey: { upsert: jest.fn(), findMany: jest.fn() },
	$transaction: jest.fn(),
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v.length}`, decryptValue: (v: string) => v }));

import { keyIdOf } from "@/lib/platform/provenance/chain";
import { rotateAttestationKey, tenantPublicKeys } from "@/lib/platform/provenance/ledger";
import { writeAuditEvent } from "@/lib/audit/record";

beforeEach(() => {
	jest.clearAllMocks();
	mockDb.$transaction.mockImplementation(async (fn: (tx: typeof mockDb) => unknown) => fn(mockDb));
});

it("retires the current key's public half and installs a new key", async () => {
	const old = { databaseConfigId: "cfg_a", keyId: "1111222233334444", publicKeyPem: "OLD PEM", privateKeyEncrypted: "x", createdAt: new Date("2026-01-01") };
	mockDb.attestationKey.findUnique.mockResolvedValue(old);
	const { keyId, retiredKeyId } = await rotateAttestationKey("cfg_a");
	expect(retiredKeyId).toBe(old.keyId);
	expect(mockDb.retiredAttestationKey.upsert).toHaveBeenCalledWith(
		expect.objectContaining({ create: { databaseConfigId: "cfg_a", keyId: old.keyId, publicKeyPem: "OLD PEM", createdAt: old.createdAt } })
	);
	const update = mockDb.attestationKey.update.mock.calls[0][0];
	expect(update.data.keyId).toBe(keyId);
	expect(keyIdOf(update.data.publicKeyPem)).toBe(keyId);
	expect(update.data.privateKeyEncrypted).toMatch(/^enc:/);
	expect(JSON.stringify(mockDb.retiredAttestationKey.upsert.mock.calls)).not.toContain("PRIVATE KEY");
	expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "provenance.key.rotate" }), expect.objectContaining({ actorType: "system" }));
	await expect(rotateAttestationKey("")).rejects.toThrow();
});

it("lists the current and retired public keys by key id", async () => {
	mockDb.attestationKey.findUnique.mockResolvedValue({ keyId: "new", publicKeyPem: "NEW" });
	mockDb.retiredAttestationKey.findMany.mockResolvedValue([{ keyId: "old", publicKeyPem: "OLD" }]);
	expect(await tenantPublicKeys("cfg_a")).toEqual({ new: "NEW", old: "OLD" });
});
