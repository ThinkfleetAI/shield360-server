/**
 * @jest-environment node
 *
 * SHIELD: activity provenance integrity — the hash chain and its signed
 * checkpoints. A record hashes the same written and read back; appends from
 * many concurrent writers keep one gapless, correctly linked chain; a
 * checkpoint signs a range and still verifies after the key is rotated; and
 * a changed, removed, reordered or inserted record, or a forged checkpoint,
 * is found. A span reaching two replicas at once is chained once, and old
 * record claims are pruned in bounded batches.
 */
const mockExecuteRaw = jest.fn();
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { $executeRaw: (...args: unknown[]) => mockExecuteRaw(...args) } }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { canonicalJson, chainHash, checkCheckpointSignature, emptyHead, GENESIS_CHAIN_HASH, linkRecords, recordFromRow, storedForm } from "@/lib/platform/provenance/chain";
import { appendToChain, checkpointTenant, CLAIM_RETENTION_HOURS, pruneRecordClaims, type RecordStore } from "@/lib/platform/provenance/ledger";
import { rowOf } from "@/lib/platform/provenance/queries";
import { canonicalRecord, recordHash, toRow, type ProvenanceRecord } from "@/lib/platform/provenance/record";
import { writeAuditEvent } from "@/lib/audit/record";
import { memoryChain, memoryTable, newKey, readBack, sample, TENANT, tombstoneOf, verifyRows } from "../../../../../test-support/provenance-chain";

describe("canonical serialization and the stored form", () => {
	it("is stable: the same record always gives the same bytes and hash, whatever its key order", () => {
		const r = sample(1);
		const shuffled = Object.fromEntries(Object.entries(r).reverse()) as ProvenanceRecord;
		expect(canonicalRecord(shuffled)).toBe(canonicalRecord(r));
		expect(recordHash({ ...r, target: Object.fromEntries(Object.entries(r.target).reverse()) as ProvenanceRecord["target"] })).toBe(recordHash(r));
		// Pinned: a change to the serialisation breaks every chain already written.
		expect(recordHash(storedForm(sample(1)))).toBe("c6a80d18778a206d44d42ab2b463551f49afc475d9cccb3980e9d4e885b79f8e");
		expect(recordHash(storedForm(sample(1)))).toBe(recordHash(storedForm(sample(1))));
	});

	it("hashes a record the same written and read back", () => {
		const { records } = linkRecords(emptyHead(), [sample(1), sample(2, { approvalAt: "2026-09-20T10:00:02.5Z", exitCode: null, costUsd: 1e-7 })]);
		for (const written of records) {
			const back = recordFromRow(TENANT, rowOf(readBack(toRow(written))));
			expect(recordHash(back)).toBe(written.recordHash);
		}
		expect(records[1].approvalAt).toBe("2026-09-20 10:00:02.500");
		expect(records[0].durationMs).toBe(650);
		expect(storedForm(storedForm(sample(3)))).toEqual(storedForm(sample(3)));
	});

	it("chains each record to the one before, from 64 zeros", () => {
		const { records, head } = linkRecords(emptyHead(), [sample(2), sample(1), sample(3)]);
		expect(records.map((r) => r.seq)).toEqual(["1", "2", "3"]);
		// Ordered within a batch by occurredAt, then record id.
		expect(records.map((r) => r.recordId.slice(-1))).toEqual(["1", "2", "3"]);
		expect(records[0].prevChainHash).toBe(GENESIS_CHAIN_HASH);
		expect(records[1].prevChainHash).toBe(records[0].chainHash);
		expect(records[2].chainHash).toBe(chainHash(records[1].chainHash!, records[2].recordHash));
		expect(head).toEqual({ lastSeq: BigInt(3), lastChainHash: records[2].chainHash, checkpointedSeq: BigInt(0) });
	});
});

describe("appending", () => {
	it("keeps one gapless, correctly linked chain under concurrent writers", async () => {
		const chain = memoryChain();
		const table = memoryTable();
		// Forty writers (requests on any replica) racing, each with its own records.
		const batches = Array.from({ length: 40 }, (_, w) => Array.from({ length: 5 }, (_, j) => sample(w * 5 + j + 1)));
		await Promise.all(batches.map((batch) => appendToChain(TENANT, batch, { chain: chain.store, store: table.store, checkpointDue: () => undefined })));
		const head = chain.heads.get(TENANT)!;
		expect(table.rows).toHaveLength(200);
		expect(head.lastSeq).toBe(BigInt(200));
		const seqs = table.rows.map((r) => Number(r.seq)).sort((a, b) => a - b);
		expect(seqs).toEqual(Array.from({ length: 200 }, (_, i) => i + 1));
		const result = verifyRows(table.rows, [], {}, head);
		expect(result).toMatchObject({ ok: true, checked: 200, firstBrokenSeq: null, headMismatch: false, uncheckpointed: 200 });
	});

	it("does not chain a record twice when it is resent after it was stored", async () => {
		const chain = memoryChain();
		const table = memoryTable();
		const deps = { chain: chain.store, store: table.store, checkpointDue: () => undefined };
		await appendToChain(TENANT, [sample(1), sample(2), sample(2)], deps);
		const again = await appendToChain(TENANT, [sample(2), sample(3)], deps);
		expect(again).toMatchObject({ appended: 1, duplicates: 1, lastSeq: "3" });
		expect(table.rows).toHaveLength(3);
		expect(verifyRows(table.rows, [], {}, chain.heads.get(TENANT)).ok).toBe(true);
	});

	it("chains a span delivered to two replicas at the same instant exactly once", async () => {
		const chain = memoryChain();
		const table = memoryTable();
		// Both replicas check ClickHouse before either has written: the stored-id check finds nothing for either.
		let checked = 0;
		let bothChecked!: () => void;
		const gate = new Promise<void>((resolve) => (bothChecked = resolve));
		const racing: RecordStore = {
			async storedIds(tenant, records) {
				const ids = await table.store.storedIds(tenant, records);
				if (++checked === 2) bothChecked();
				await gate;
				return ids;
			},
			insert: (tenant, records) => table.store.insert(tenant, records),
		};
		const deps = { chain: chain.store, store: racing, checkpointDue: () => undefined };
		const [a, b] = await Promise.all([appendToChain(TENANT, [sample(1), sample(2), sample(3)], deps), appendToChain(TENANT, [sample(3), sample(2), sample(4)], deps)]);
		expect(checked).toBe(2);
		expect(a.appended + b.appended).toBe(4);
		expect(a.duplicates + b.duplicates).toBe(2);
		expect(table.rows.map((r) => r.record_id).sort()).toEqual([1, 2, 3, 4].map((i) => sample(i).recordId).sort());
		const head = chain.heads.get(TENANT)!;
		expect(head.lastSeq).toBe(BigInt(4));
		expect(table.rows.map((r) => Number(r.seq)).sort((x, y) => x - y)).toEqual([1, 2, 3, 4]);
		expect(verifyRows(table.rows, [], {}, head)).toMatchObject({ ok: true, checked: 4, firstBrokenSeq: null, headMismatch: false });
	});

	it("releases the claims of records it could not write, so a resend is chained again", async () => {
		const chain = memoryChain();
		const table = memoryTable({ failInserts: 3 });
		const deps = { chain: chain.store, store: table.store, writeFailed: async () => undefined, retryDelaysMs: [0, 0], checkpointDue: () => undefined };
		expect(await appendToChain(TENANT, [sample(1)], deps)).toMatchObject({ appended: 0, writeFailed: 1, lastSeq: "1" });
		expect(chain.claims.size).toBe(0);
		expect(await appendToChain(TENANT, [sample(1)], deps)).toMatchObject({ appended: 1, duplicates: 0, lastSeq: "2" });
		expect(chain.claims.size).toBe(1);
	});

	it("retries a failed insert after the reservation, without moving the head again", async () => {
		const chain = memoryChain();
		const table = memoryTable({ failOnce: true });
		const writeFailed = jest.fn(async () => undefined);
		const result = await appendToChain(TENANT, [sample(1)], { chain: chain.store, store: table.store, writeFailed, retryDelaysMs: [0, 0], checkpointDue: () => undefined });
		expect(result).toMatchObject({ appended: 1, writeFailed: 0, lastSeq: "1" });
		expect(writeFailed).not.toHaveBeenCalled();
		expect(table.rows.map((r) => r.seq)).toEqual(["1"]);
	});

	it("tombstones reserved seqs as write_failed when the insert keeps failing, and the chain still verifies", async () => {
		const chain = memoryChain();
		const table = memoryTable({ failInserts: 3 });
		const lost: ProvenanceRecord[] = [];
		const writeFailed = jest.fn(async (_t: string, records: ProvenanceRecord[]) => void lost.push(...records));
		const deps = { chain: chain.store, store: table.store, writeFailed, retryDelaysMs: [0, 0], checkpointDue: () => undefined };
		const failed = await appendToChain(TENANT, [sample(1), sample(2)], deps);
		expect(failed).toMatchObject({ appended: 0, writeFailed: 2, lastSeq: "2" });
		await appendToChain(TENANT, [sample(3)], deps);
		expect(table.rows.map((r) => r.seq)).toEqual(["3"]);
		const tombstones = lost.map((r) => tombstoneOf(toRow(r), true, "write_failed"));
		const result = verifyRows(table.rows, [], {}, chain.heads.get(TENANT), { tombstones });
		expect(result).toMatchObject({ ok: true, firstBrokenSeq: null });
		expect(result.categories).toMatchObject({ writeFailed: 2, erased: 0, tampered: 0 });
		// Without the tombstones the same gap is missing records.
		expect(verifyRows(table.rows, [], {}, chain.heads.get(TENANT)).counts.missing).toBe(2);
	});

	it("never chains another tenant's records", async () => {
		const chain = memoryChain();
		const table = memoryTable();
		await appendToChain(TENANT, [sample(1), sample(2, { tenantId: "cfg_other" })], { chain: chain.store, store: table.store });
		expect(table.rows.map((r) => r.database_config_id)).toEqual([TENANT]);
		await expect(appendToChain("", [sample(3)], { chain: chain.store, store: table.store })).rejects.toThrow();
	});

	it("asks for a checkpoint once enough records are unsigned", async () => {
		const chain = memoryChain();
		const table = memoryTable();
		chain.heads.set(TENANT, { lastSeq: BigInt(9_999), lastChainHash: GENESIS_CHAIN_HASH, checkpointedSeq: BigInt(0) });
		const due = jest.fn();
		await appendToChain(TENANT, [sample(1)], { chain: chain.store, store: table.store, checkpointDue: due });
		expect(due).toHaveBeenCalledWith(TENANT);
	});
});

describe("checkpoints", () => {
	async function chainWithCheckpoints() {
		const chain = memoryChain();
		const table = memoryTable();
		let key = newKey();
		const keys: Record<string, string> = { [key.keyId]: key.publicKeyPem };
		const deps = { chain: chain.store, key: async () => key, now: () => new Date("2026-10-01T00:00:00Z") };
		await appendToChain(TENANT, [1, 2, 3, 4].map((i) => sample(i)), { chain: chain.store, store: table.store, checkpointDue: () => undefined });
		await checkpointTenant(TENANT, deps);
		// Rotation: the next checkpoint is signed by a new key; the old public key is kept.
		key = newKey();
		keys[key.keyId] = key.publicKeyPem;
		await appendToChain(TENANT, [5, 6, 7].map((i) => sample(i)), { chain: chain.store, store: table.store, checkpointDue: () => undefined });
		await checkpointTenant(TENANT, deps);
		await appendToChain(TENANT, [8, 9].map((i) => sample(i)), { chain: chain.store, store: table.store, checkpointDue: () => undefined });
		return { chain, table, keys };
	}

	it("signs contiguous ranges, records the key id, and verifies across a rotation", async () => {
		const { chain, table, keys } = await chainWithCheckpoints();
		expect(chain.checkpoints.map((c) => [c.fromSeq, c.toSeq, c.recordCount])).toEqual([
			["1", "4", 4],
			["5", "7", 3],
		]);
		expect(chain.checkpoints[0].keyId).not.toBe(chain.checkpoints[1].keyId);
		expect(JSON.parse(chain.checkpoints[0].payload)).toMatchObject({ type: "https://shield360.ai/attestation/provenance-checkpoint/v1", tenant: TENANT, prevChainHash: GENESIS_CHAIN_HASH });
		expect(chain.heads.get(TENANT)!.checkpointedSeq).toBe(BigInt(7));
		const result = verifyRows(table.rows, chain.checkpoints, keys, chain.heads.get(TENANT));
		expect(result).toMatchObject({ ok: true, checked: 9, uncheckpointed: 2, checkpoints: { checked: 2, valid: 2, failures: [] } });
		expect(writeAuditEvent).toHaveBeenCalledWith(expect.objectContaining({ action: "provenance.checkpoint" }), expect.objectContaining({ actorType: "system" }));
	});

	it("makes no checkpoint when nothing is new", async () => {
		const { chain, keys } = await chainWithCheckpoints();
		const key = { keyId: Object.keys(keys)[1], publicKeyPem: "", privateKeyPem: newKey().privateKeyPem };
		await checkpointTenant(TENANT, { chain: chain.store, key: async () => key, audit: false });
		const before = chain.checkpoints.length;
		expect(await checkpointTenant(TENANT, { chain: chain.store, key: async () => key, audit: false })).toBeNull();
		expect(chain.checkpoints).toHaveLength(before);
	});

	it("refuses a checkpoint signed by a key the tenant never had, or whose fields were changed", async () => {
		const { chain, keys } = await chainWithCheckpoints();
		const cp = chain.checkpoints[0];
		expect(checkCheckpointSignature(TENANT, cp, keys)).toBeNull();
		expect(checkCheckpointSignature(TENANT, cp, {})).toBe("unknown_key");
		expect(checkCheckpointSignature("cfg_other", cp, keys)).toBe("payload_mismatch");
		expect(checkCheckpointSignature(TENANT, { ...cp, lastChainHash: "a".repeat(64) }, keys)).toBe("payload_mismatch");
		const forger = newKey();
		const forged = { ...cp, keyId: forger.keyId };
		expect(checkCheckpointSignature(TENANT, forged, { ...keys, [forger.keyId]: forger.publicKeyPem })).toBe("payload_mismatch");
		expect(checkCheckpointSignature(TENANT, { ...cp, signature: Buffer.from("x".repeat(64)).toString("base64") }, keys)).toBe("signature");
		expect(canonicalJson({ b: 1, a: [2, { d: 1, c: 2 }] })).toBe('{"a":[2,{"c":2,"d":1}],"b":1}');
	});
});

describe("tamper detection", () => {
	async function intact() {
		const chain = memoryChain();
		const table = memoryTable();
		const key = newKey();
		await appendToChain(TENANT, Array.from({ length: 10 }, (_, i) => sample(i + 1)), { chain: chain.store, store: table.store, checkpointDue: () => undefined });
		await checkpointTenant(TENANT, { chain: chain.store, key: async () => key, audit: false });
		const rows = [...table.rows].sort((a, b) => Number(a.seq) - Number(b.seq));
		return { rows, cps: chain.checkpoints, keys: { [key.keyId]: key.publicKeyPem }, head: chain.heads.get(TENANT)!, key };
	}

	it("verifies the untouched chain", async () => {
		const { rows, cps, keys, head } = await intact();
		expect(verifyRows(rows, cps, keys, head)).toMatchObject({ ok: true, checked: 10, firstBrokenSeq: null, uncheckpointed: 0 });
	});

	it("finds a modified record", async () => {
		const { rows, cps, keys, head } = await intact();
		rows[4] = { ...rows[4], action_text: "rm -rf /" };
		const result = verifyRows(rows, cps, keys, head);
		expect(result).toMatchObject({ ok: false, firstBrokenSeq: "5" });
		expect(result.counts.record_hash).toBe(1);
	});

	it("finds a modified record whose hashes were all recomputed: the signed checkpoint no longer matches", async () => {
		const { rows, cps, keys, head } = await intact();
		const records = rows.map((r) => recordFromRow(TENANT, rowOf(readBack(r))));
		records[4] = { ...records[4], actionText: "rm -rf /" };
		const relinked = linkRecords(emptyHead(), records).records.map(toRow);
		const result = verifyRows(relinked, cps, keys, head);
		expect(result.ok).toBe(false);
		expect(result.checkpoints.failures).toEqual([expect.objectContaining({ reason: "chain_mismatch" })]);
		expect(result.headMismatch).toBe(true);
	});

	it("finds a deleted record", async () => {
		const { rows, cps, keys, head } = await intact();
		const result = verifyRows(rows.filter((r) => r.seq !== "6"), cps, keys, head);
		expect(result).toMatchObject({ ok: false, firstBrokenSeq: "6" });
		expect(result.counts.missing).toBe(1);
		expect(result.issues).toContainEqual({ kind: "missing", seq: "6" });
	});

	it("finds records that were reordered", async () => {
		const { rows, cps, keys, head } = await intact();
		const swapped = rows.map((r) => ({ ...r }));
		[swapped[2].seq, swapped[3].seq] = [swapped[3].seq, swapped[2].seq];
		const result = verifyRows(swapped, cps, keys, head);
		expect(result.ok).toBe(false);
		expect(result.firstBrokenSeq).toBe("3");
		expect(result.counts.link).toBeGreaterThan(0);
	});

	it("finds a record inserted with a seq already taken", async () => {
		const { rows, cps, keys, head } = await intact();
		const extra = toRow({ ...sample(99), seq: "4", prevChainHash: rows[2].chain_hash as string, chainHash: "b".repeat(64) });
		const result = verifyRows([...rows, extra], cps, keys, head);
		expect(result.ok).toBe(false);
		expect(result.counts.duplicate).toBe(1);
	});

	it("finds a forged checkpoint", async () => {
		const { rows, cps, keys, head } = await intact();
		const forger = newKey();
		const forged = { ...cps[0], signature: Buffer.from(new Uint8Array(64)).toString("base64") };
		expect(verifyRows(rows, [forged], keys, head).checkpoints.failures).toEqual([expect.objectContaining({ reason: "signature" })]);
		const otherKey = { ...cps[0], keyId: forger.keyId };
		expect(verifyRows(rows, [otherKey], keys, head).ok).toBe(false);
	});

	// SHIELD: lawful removal is not tampering.
	it("reads an erased record, with its tombstone and audit event, as lawful and links the chain through it", async () => {
		const { rows, cps, keys, head } = await intact();
		const erasedRows = rows.filter((r) => r.seq === "5" || r.seq === "6");
		const result = verifyRows(rows.filter((r) => r.seq !== "5" && r.seq !== "6"), cps, keys, head, { tombstones: erasedRows.map((r) => tombstoneOf(r)) });
		expect(result).toMatchObject({ ok: true, firstBrokenSeq: null, erased: { count: 2, auditEventIds: ["audit_erasure_1"] } });
		expect(result.categories).toEqual({ ok: 8, erased: 2, expired: 0, writeFailed: 0, tampered: 0, signatureFailures: 0 });
	});

	it("still fails a deletion without a tombstone", async () => {
		const { rows, cps, keys, head } = await intact();
		const result = verifyRows(rows.filter((r) => r.seq !== "5"), cps, keys, head, { tombstones: [tombstoneOf(rows[5])] });
		expect(result).toMatchObject({ ok: false, firstBrokenSeq: "5" });
		expect(result.counts.missing).toBe(1);
		expect(result.categories.tampered).toBe(1);
	});

	it("flags a tombstone with no audit event, and one whose hashes do not fit the chain", async () => {
		const { rows, cps, keys, head } = await intact();
		const forged = verifyRows(rows.filter((r) => r.seq !== "5"), cps, keys, head, { tombstones: [tombstoneOf(rows[4], false)] });
		expect(forged).toMatchObject({ ok: false, firstBrokenSeq: "5" });
		expect(forged.counts.tombstone_unaudited).toBe(1);
		const invented = { ...tombstoneOf(rows[4]), recordHash: "d".repeat(64) };
		expect(verifyRows(rows.filter((r) => r.seq !== "5"), cps, keys, head, { tombstones: [invented] }).counts.chain_hash).toBe(1);
	});

	it("reads records below the retention horizon as expired, verifies the checkpoint's signature and resumes from its hash", async () => {
		const chain = memoryChain();
		const table = memoryTable();
		const key = newKey();
		const deps = { chain: chain.store, store: table.store, checkpointDue: () => undefined };
		await appendToChain(TENANT, [1, 2, 3, 4].map((i) => sample(i)), deps);
		await checkpointTenant(TENANT, { chain: chain.store, key: async () => key, audit: false });
		await appendToChain(TENANT, [5, 6, 7].map((i) => sample(i)), deps);
		const keys = { [key.keyId]: key.publicKeyPem };
		const survivors = table.rows.filter((r) => Number(r.seq) > 4);
		const result = verifyRows(survivors, chain.checkpoints, keys, chain.heads.get(TENANT), { expiredThroughSeq: BigInt(4) });
		expect(result).toMatchObject({ ok: true, checked: 3, expired: { count: 4, throughSeq: "4" }, checkpoints: { checked: 1, valid: 1 } });
		expect(result.categories).toEqual({ ok: 3, erased: 0, expired: 4, writeFailed: 0, tampered: 0, signatureFailures: 0 });
		// Without the horizon the same gap is tampering; past the horizon a gap still is.
		expect(verifyRows(survivors, chain.checkpoints, keys, chain.heads.get(TENANT)).ok).toBe(false);
		const resumedWrong = survivors.map((r) => (r.seq === "5" ? { ...r, prev_chain_hash: "e".repeat(64) } : r));
		expect(verifyRows(resumedWrong, chain.checkpoints, keys, chain.heads.get(TENANT), { expiredThroughSeq: BigInt(4) }).counts.link).toBe(1);
	});
});

describe("record claims", () => {
	beforeEach(() => mockExecuteRaw.mockReset());

	it("prunes claims older than the retention window in bounded batches", async () => {
		mockExecuteRaw.mockResolvedValueOnce(10_000).mockResolvedValueOnce(10_000).mockResolvedValueOnce(42);
		const now = new Date("2026-10-02T12:00:00Z");
		expect(await pruneRecordClaims(now)).toBe(20_042);
		expect(mockExecuteRaw).toHaveBeenCalledTimes(3);
		const [strings, cutoff, limit] = mockExecuteRaw.mock.calls[0] as [TemplateStringsArray, Date, number];
		expect(strings.join("?")).toMatch(/DELETE FROM "provenance_record_claim" WHERE ctid IN \(\s*SELECT ctid FROM "provenance_record_claim" WHERE "claimed_at" < \? LIMIT \?\)/);
		expect(cutoff.getTime()).toBe(now.getTime() - CLAIM_RETENTION_HOURS * 3_600_000);
		expect(limit).toBe(10_000);
	});
});
