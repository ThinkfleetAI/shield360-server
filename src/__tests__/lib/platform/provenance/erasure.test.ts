/**
 * @jest-environment node
 *
 * SHIELD: activity provenance integrity — an erasure leaves one tombstone per
 * chained record (seq and hashes, no content) and one audit event per
 * environment; verification looks the audit events up.
 */
const mockTx = {
	auditEvent: { create: jest.fn(async () => ({ id: "audit_1" })) },
	provenanceTombstone: { createMany: jest.fn(async () => ({ count: 2 })) },
};
const mockDb = {
	$transaction: jest.fn(async (fn: (tx: typeof mockTx) => unknown) => fn(mockTx)),
	provenanceTombstone: { findMany: jest.fn() },
	auditEvent: { findMany: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockDb; } }));

import { tombstoneErasedProvenance, tombstonesFor, tombstoneWriteFailed } from "@/lib/platform/provenance/erasure";

const h = (c: string) => c.repeat(64);

beforeEach(() => jest.clearAllMocks());

it("writes the audit event and a tombstone per chained record, without the record's content", async () => {
	const read = jest.fn(async (_sql: string): Promise<Record<string, unknown>[]> => [
		{ tenant: "cfg_a", seq: "5", record_hash: h("1"), prev_chain_hash: h("2"), chain_hash: h("3"), person: "ana@example.com" },
		{ tenant: "cfg_a", seq: "9", record_hash: h("4"), prev_chain_hash: h("5"), chain_hash: h("6") },
		{ tenant: "", seq: "1", record_hash: h("7"), prev_chain_hash: h("8"), chain_hash: h("9") },
	]);
	const out = await tombstoneErasedProvenance("org1", read, "database_config_id IN ('cfg_a') AND person = 'ana'");
	expect(out).toEqual({ tombstones: 2, auditEventIds: ["audit_1"] });
	expect(read.mock.calls[0][0]).toContain("WHERE (database_config_id IN ('cfg_a') AND person = 'ana') AND chain_hash != ''");
	expect(mockTx.auditEvent.create).toHaveBeenCalledWith(
		expect.objectContaining({ data: expect.objectContaining({ organisationId: "org1", databaseConfigId: "cfg_a", action: "provenance.erasure", actorType: "system", metadata: { reason: "erasure", records: 2 } }) })
	);
	const { data } = (mockTx.provenanceTombstone.createMany.mock.calls[0] as unknown as [{ data: Record<string, unknown>[] }])[0];
	expect(data).toEqual([
		{ databaseConfigId: "cfg_a", seq: BigInt(5), recordHash: h("1"), prevChainHash: h("2"), chainHash: h("3"), reason: "erasure", auditEventId: "audit_1" },
		{ databaseConfigId: "cfg_a", seq: BigInt(9), recordHash: h("4"), prevChainHash: h("5"), chainHash: h("6"), reason: "erasure", auditEventId: "audit_1" },
	]);
	expect(JSON.stringify(data, (_k, v) => (typeof v === "bigint" ? v.toString() : v))).not.toContain("ana");
});

it("marks a tombstone whose audit event is not this environment's erasure as unaudited", async () => {
	mockDb.provenanceTombstone.findMany.mockResolvedValue([
		{ seq: BigInt(5), recordHash: h("1"), prevChainHash: h("2"), chainHash: h("3"), reason: "erasure", auditEventId: "audit_1" },
		{ seq: BigInt(6), recordHash: h("4"), prevChainHash: h("3"), chainHash: h("5"), reason: "erasure", auditEventId: "forged" },
	]);
	mockDb.auditEvent.findMany.mockResolvedValue([{ id: "audit_1", action: "provenance.erasure" }]);
	const ts = await tombstonesFor("cfg_a", BigInt(1), BigInt(10));
	expect(ts.map((t) => [t.seq, t.audited])).toEqual([
		["5", true],
		["6", false],
	]);
	expect(mockDb.auditEvent.findMany).toHaveBeenCalledWith(
		expect.objectContaining({ where: { id: { in: ["audit_1", "forged"] }, action: { in: ["provenance.erasure", "provenance.write_failed"] }, databaseConfigId: "cfg_a" } })
	);
});

// SHIELD: a reserved seq whose record could not be stored.
it("tombstones reserved records as write_failed with their hashes and a write_failed audit event, no content", async () => {
	const records = [
		{ seq: "7", recordHash: h("a"), prevChainHash: h("b"), chainHash: h("c"), person: "ana@example.com", actionText: "secret" },
		{ seq: "8", recordHash: h("d"), prevChainHash: h("c"), chainHash: h("e") },
		{ seq: "0", recordHash: h("f"), prevChainHash: "", chainHash: "" },
	] as never[];
	await expect(tombstoneWriteFailed("cfg_a", records, "ClickHouse timed out")).resolves.toBe(2);
	expect(mockTx.auditEvent.create).toHaveBeenCalledWith(
		expect.objectContaining({ data: expect.objectContaining({ action: "provenance.write_failed", outcome: "failed", databaseConfigId: "cfg_a" }) })
	);
	const written = (mockTx.provenanceTombstone.createMany.mock.calls[0] as unknown as [{ data: Record<string, unknown>[] }])[0].data;
	expect(written).toEqual([
		{ databaseConfigId: "cfg_a", seq: BigInt(7), recordHash: h("a"), prevChainHash: h("b"), chainHash: h("c"), reason: "write_failed", auditEventId: "audit_1" },
		{ databaseConfigId: "cfg_a", seq: BigInt(8), recordHash: h("d"), prevChainHash: h("c"), chainHash: h("e"), reason: "write_failed", auditEventId: "audit_1" },
	]);
	await expect(tombstoneWriteFailed("", records, "x")).resolves.toBe(0);
});

it("does not accept an erasure audit event for a write_failed tombstone, or the other way round", async () => {
	mockDb.provenanceTombstone.findMany.mockResolvedValue([
		{ seq: BigInt(5), recordHash: h("1"), prevChainHash: h("2"), chainHash: h("3"), reason: "write_failed", auditEventId: "audit_w" },
		{ seq: BigInt(6), recordHash: h("4"), prevChainHash: h("3"), chainHash: h("5"), reason: "write_failed", auditEventId: "audit_e" },
	]);
	mockDb.auditEvent.findMany.mockResolvedValue([
		{ id: "audit_w", action: "provenance.write_failed" },
		{ id: "audit_e", action: "provenance.erasure" },
	]);
	const ts = await tombstonesFor("cfg_a", BigInt(1), BigInt(10));
	expect(ts.map((t) => [t.seq, t.reason, t.audited])).toEqual([
		["5", "write_failed", true],
		["6", "write_failed", false],
	]);
});
