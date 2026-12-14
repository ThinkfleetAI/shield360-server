import { generateKeyPairSync } from "crypto";
import prisma from "@/lib/prisma";
import { encryptValue } from "@/utils/crypto";
import { consoleLog } from "@/utils/log";
import { connectorDataCollector } from "@/lib/platform/common";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { writeAuditEvent } from "@/lib/audit/record";
import {
	chainPrepared,
	checkpointPayload,
	emptyHead,
	GENESIS_CHAIN_HASH,
	keyIdOf,
	prepareRecords,
	signCheckpoint,
	type ChainHead,
	type StoredCheckpoint,
} from "@/lib/platform/provenance/chain";
import { PROVENANCE_TABLE, toRow, type ProvenanceRecord } from "@/lib/platform/provenance/record";
import { tombstoneWriteFailed } from "@/lib/platform/provenance/erasure";

// SHIELD: activity provenance integrity — appending to a tenant's hash chain
// and signing checkpoints over it.
//
// Ordering guarantee. A tenant's chain has one head row in PostgreSQL
// (provenance_chain_head). Appending is three steps:
//
//   1. before any lock: drop records already stored (one ClickHouse query),
//      put the rest in their stored form, order and record-hash them;
//   2. reserve: one short PostgreSQL transaction takes the head with
//      SELECT … FOR UPDATE, claims the batch's record ids (one indexed
//      INSERT … ON CONFLICT DO NOTHING into provenance_record_claim), gives
//      the newly claimed records the next seqs, chains them onto the head
//      in-process and moves the head, then commits. No network call but
//      PostgreSQL runs inside it, and lock_timeout/statement_timeout and the
//      transaction's own timeout keep it short;
//   3. after commit: insert the batch into ClickHouse, with retries.
//
// Seq order is therefore reservation order (the order batches took the
// head), across every request and replica; sequence numbers are gapless and
// each record's prev_chain_hash is the chain hash of the record one below it.
// Hashes are fixed at reservation, so the chain stays verifiable whether or
// not the rows land: if the insert still fails after its retries, every
// reserved seq gets an append-only write_failed tombstone carrying its hashes
// (erasure.ts), and verification reports it as lost on write — a data-loss
// warning, not tampering. Only if that tombstone cannot be written either
// does the seq read as missing.
//
// Duplicates. A span sent twice is chained once, whichever replicas it reaches
// and however close together. Step 1 drops records whose first copy is already
// stored in ClickHouse (a cheap filter that keeps most resends from taking the
// lock at all). Step 2 is the exact check: provenance_record_claim has one row
// per (tenant, record id) chained, so of two replicas reserving the same record
// at the same instant only the first to insert its claim chains it; the other
// sees the conflict and drops it. Claims are pruned once older than
// CLAIM_RETENTION_HOURS (pruneRecordClaims, run by the checkpoint job); by then
// the first copy is in ClickHouse and step 1 catches a resend. If a reserved
// batch cannot be written, its claims are released after the write_failed
// tombstones, so a resend is chained again, as it was before claims existed.

const LOCK_TIMEOUT = "2s";
const STATEMENT_TIMEOUT = "2s";
/** Prisma: how long to wait for a pooled connection, and the most the reservation may take. */
const TX_MAX_WAIT_MS = 2_000;
const TX_TIMEOUT_MS = 5_000;
/** Waits before each retry of a failed ClickHouse insert. */
const INSERT_RETRY_DELAYS_MS = [250, 1_000];
/** How long a record's claim is kept; long past the seconds its ClickHouse insert takes. */
export const CLAIM_RETENTION_HOURS = 24;
/** Claims deleted per statement when pruning, and the most statements one run issues. */
const CLAIM_PRUNE_BATCH = 10_000;
const CLAIM_PRUNE_MAX_BATCHES = 100;
/** Sign a checkpoint as soon as this many records are unsigned, not only on the schedule. */
export const CHECKPOINT_EVERY = 10_000;

export type ChainLock = {
	head: ChainHead;
	lastCheckpoint(): Promise<StoredCheckpoint | null>;
	saveCheckpoint(cp: Omit<StoredCheckpoint, "id">): Promise<void>;
	/** Claims the record ids for the chain; returns the ones no earlier append (on any replica) has claimed. */
	claim(recordIds: string[]): Promise<Set<string>>;
};

/** Where the head lives; the PostgreSQL one below, an in-memory one in tests. */
export type ChainStore = {
	withHead<T>(tenantId: string, fn: (lock: ChainLock) => Promise<{ head?: ChainHead; result: T }>): Promise<T>;
	/** Gives up claims on reserved records that could not be written, so a resend is chained again. Outside any lock. */
	releaseClaims(tenantId: string, recordIds: string[]): Promise<void>;
};

/** Where records go; ClickHouse below. */
export type RecordStore = {
	storedIds(tenantId: string, records: ProvenanceRecord[]): Promise<Set<string>>;
	insert(tenantId: string, records: ProvenanceRecord[]): Promise<void>;
};

const toStored = (row: {
	id: string;
	fromSeq: bigint;
	toSeq: bigint;
	recordCount: number;
	prevChainHash: string;
	lastChainHash: string;
	keyId: string;
	payload: string;
	signature: string;
	issuedAt: Date;
}): StoredCheckpoint => ({
	id: row.id,
	fromSeq: row.fromSeq.toString(),
	toSeq: row.toSeq.toString(),
	recordCount: row.recordCount,
	prevChainHash: row.prevChainHash,
	lastChainHash: row.lastChainHash,
	keyId: row.keyId,
	payload: row.payload,
	signature: row.signature,
	issuedAt: row.issuedAt.toISOString(),
});

export const postgresChainStore: ChainStore = {
	async withHead(tenantId, fn) {
		return prisma.$transaction(
			async (tx) => {
				await tx.$executeRawUnsafe(`SET LOCAL lock_timeout = '${LOCK_TIMEOUT}'`);
				await tx.$executeRawUnsafe(`SET LOCAL statement_timeout = '${STATEMENT_TIMEOUT}'`);
				await tx.$executeRaw`INSERT INTO "provenance_chain_head" ("database_config_id", "last_seq", "last_chain_hash", "checkpointed_seq", "updated_at")
					VALUES (${tenantId}, 0, ${GENESIS_CHAIN_HASH}, 0, now()) ON CONFLICT ("database_config_id") DO NOTHING`;
				const rows = await tx.$queryRaw<{ last_seq: bigint; last_chain_hash: string; checkpointed_seq: bigint }[]>`
					SELECT "last_seq", "last_chain_hash", "checkpointed_seq" FROM "provenance_chain_head" WHERE "database_config_id" = ${tenantId} FOR UPDATE`;
				const row = rows[0];
				const head: ChainHead = row
					? { lastSeq: BigInt(row.last_seq), lastChainHash: row.last_chain_hash, checkpointedSeq: BigInt(row.checkpointed_seq) }
					: emptyHead();
				const out = await fn({
					head,
					async lastCheckpoint() {
						const last = await tx.provenanceCheckpoint.findFirst({ where: { databaseConfigId: tenantId }, orderBy: { toSeq: "desc" } });
						return last ? toStored(last) : null;
					},
					async saveCheckpoint(cp) {
						await tx.provenanceCheckpoint.create({
							data: {
								databaseConfigId: tenantId,
								fromSeq: BigInt(cp.fromSeq),
								toSeq: BigInt(cp.toSeq),
								recordCount: cp.recordCount,
								prevChainHash: cp.prevChainHash,
								lastChainHash: cp.lastChainHash,
								keyId: cp.keyId,
								payload: cp.payload,
								signature: cp.signature,
								issuedAt: new Date(cp.issuedAt),
							},
						});
					},
					async claim(recordIds) {
						if (!recordIds.length) return new Set<string>();
						// One indexed insert; a record another append already claimed conflicts and is not returned.
						const claimed = await tx.$queryRaw<{ record_id: string }[]>`
							INSERT INTO "provenance_record_claim" ("database_config_id", "record_id", "claimed_at")
							SELECT ${tenantId}, unnest(${recordIds}::text[]), now()
							ON CONFLICT ("database_config_id", "record_id") DO NOTHING RETURNING "record_id"`;
						return new Set(claimed.map((r) => r.record_id));
					},
				});
				if (out.head) {
					await tx.provenanceChainHead.update({
						where: { databaseConfigId: tenantId },
						data: { lastSeq: out.head.lastSeq, lastChainHash: out.head.lastChainHash, checkpointedSeq: out.head.checkpointedSeq },
					});
				}
				return out.result;
			},
			{ maxWait: TX_MAX_WAIT_MS, timeout: TX_TIMEOUT_MS }
		);
	},
	async releaseClaims(tenantId, recordIds) {
		if (!recordIds.length) return;
		await prisma.$executeRaw`DELETE FROM "provenance_record_claim" WHERE "database_config_id" = ${tenantId} AND "record_id" = ANY(${recordIds}::text[])`;
	},
};

/**
 * Deletes record claims older than CLAIM_RETENTION_HOURS, in bounded batches
 * so no statement runs long. Run by the checkpoint job. A claim only needs to
 * outlive its record's ClickHouse insert; after that a resend is dropped by
 * the stored-id check.
 */
export async function pruneRecordClaims(now: Date = new Date()): Promise<number> {
	const cutoff = new Date(now.getTime() - CLAIM_RETENTION_HOURS * 3_600_000);
	let pruned = 0;
	for (let i = 0; i < CLAIM_PRUNE_MAX_BATCHES; i++) {
		const n = await prisma.$executeRaw`DELETE FROM "provenance_record_claim" WHERE ctid IN (
			SELECT ctid FROM "provenance_record_claim" WHERE "claimed_at" < ${cutoff} LIMIT ${CLAIM_PRUNE_BATCH})`;
		pruned += n;
		if (n < CLAIM_PRUNE_BATCH) break;
	}
	return pruned;
}

async function clickhouse(tenantId: string, request: Record<string, unknown>, kind: "query" | "insert" | "command"): Promise<unknown[]> {
	const { data, err } = await connectorDataCollector(request as never, kind, tenantId);
	if (err) throw new Error(typeof err === "string" ? err : `${kind} on ${PROVENANCE_TABLE} failed`);
	return Array.isArray(data) ? data : [];
}

const ids = (records: ProvenanceRecord[]) => records.map((r) => `'${esc(r.recordId)}'`).join(",");

export const clickhouseRecordStore: RecordStore = {
	async storedIds(tenantId, records) {
		if (!records.length) return new Set();
		const times = records.map((r) => r.occurredAt).sort();
		const rows = (await clickhouse(
			tenantId,
			{
				query: `SELECT DISTINCT record_id FROM ${PROVENANCE_TABLE} WHERE ${tenantPredicate(tenantId)}
					AND occurred_at >= parseDateTime64BestEffort('${esc(times[0])}', 3) AND occurred_at <= parseDateTime64BestEffort('${esc(times[times.length - 1])}', 3)
					AND record_id IN (${ids(records)})`,
			},
			"query"
		)) as { record_id: string }[];
		return new Set(rows.map((r) => r.record_id));
	},
	async insert(tenantId, records) {
		// After the reservation has committed, never under the head's lock.
		// Synchronous so the pod's next append for the tenant sees these ids.
		await clickhouse(tenantId, { table: PROVENANCE_TABLE, values: records.map(toRow), format: "JSONEachRow", clickhouse_settings: { async_insert: 0 } }, "insert");
	},
};

export type AppendResult = {
	appended: number;
	duplicates: number;
	/** The last seq reserved; null when nothing was. */
	lastSeq: string | null;
	/** Reserved records that could not be written and were tombstoned (write_failed). */
	writeFailed: number;
};

export type AppendDeps = {
	chain?: ChainStore;
	store?: RecordStore;
	/** Called when enough records are unsigned to sign a checkpoint now; by default signs one in the background. */
	checkpointDue?: (tenantId: string) => void;
	/** Records reserved records that could not be written; by default write_failed tombstones (erasure.ts). */
	writeFailed?: (tenantId: string, records: ProvenanceRecord[], error: string) => Promise<unknown>;
	/** Waits before each insert retry. */
	retryDelaysMs?: number[];
};

const errorText = (err: unknown) => String(err instanceof Error ? err.message : err).slice(0, 200);

function checkpointInBackground(tenantId: string): void {
	void checkpointTenant(tenantId).catch((err) => consoleLog(`provenance checkpoint failed: ${errorText(err)}`));
}

async function insertWithRetry(store: RecordStore, tenantId: string, records: ProvenanceRecord[], delays: number[]): Promise<void> {
	for (let attempt = 0; ; attempt++) {
		try {
			await store.insert(tenantId, records);
			return;
		} catch (err) {
			if (attempt >= delays.length) throw err;
			await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
		}
	}
}

/**
 * Appends records to the tenant's chain: drops the ones already stored (and
 * repeats within the batch), reserves seqs for the rest and links them in one
 * short transaction, then writes them (see the ordering guarantee above).
 */
export async function appendToChain(tenantId: string, records: ProvenanceRecord[], deps: AppendDeps = {}): Promise<AppendResult> {
	if (!isValidTenantId(tenantId)) throw new Error("Refusing to append provenance without a tenant.");
	const chain = deps.chain ?? postgresChainStore;
	const store = deps.store ?? clickhouseRecordStore;
	const own = records.filter((r) => r.tenantId === tenantId);
	const unique = Array.from(new Map(own.map((r) => [r.recordId, r])).values());
	// 1. Before any lock.
	const stored = unique.length ? await store.storedIds(tenantId, unique) : new Set<string>();
	const fresh = unique.filter((r) => !stored.has(r.recordId));
	if (!fresh.length) return { appended: 0, duplicates: own.length, lastSeq: null, writeFailed: 0 };
	const prepared = prepareRecords(fresh);
	// 2. Reserve: lock the head, claim the records, chain the newly claimed ones in-process, move the head, commit.
	const linked = await chain.withHead(tenantId, async (lock) => {
		const claimed = await lock.claim(prepared.map((r) => r.recordId));
		const mine = prepared.filter((r) => claimed.has(r.recordId));
		if (!mine.length) return { result: null };
		const out = chainPrepared(lock.head, mine);
		return { head: out.head, result: out };
	});
	// Another replica claimed every one of them first.
	if (!linked) return { appended: 0, duplicates: own.length, lastSeq: null, writeFailed: 0 };
	const appendedCount = linked.records.length;
	// 3. Write, after the commit.
	let failed = 0;
	try {
		await insertWithRetry(store, tenantId, linked.records, deps.retryDelaysMs ?? INSERT_RETRY_DELAYS_MS);
	} catch (err) {
		failed = linked.records.length;
		consoleLog(`activity provenance insert failed; tombstoning ${failed} reserved records as write_failed: ${errorText(err)}`);
		const tombstone = deps.writeFailed ?? tombstoneWriteFailed;
		await tombstone(tenantId, linked.records, errorText(err)).catch((tombErr: unknown) =>
			consoleLog(`activity provenance write_failed tombstones not written (the seqs will read as missing): ${errorText(tombErr)}`)
		);
		// The records are not stored, so a resend should be chained again.
		await chain.releaseClaims(tenantId, linked.records.map((r) => r.recordId)).catch((relErr: unknown) =>
			consoleLog(`activity provenance claims not released (a resend within ${CLAIM_RETENTION_HOURS}h will be dropped): ${errorText(relErr)}`)
		);
	}
	const head = linked.head;
	if (head.lastSeq - head.checkpointedSeq >= BigInt(CHECKPOINT_EVERY)) (deps.checkpointDue ?? checkpointInBackground)(tenantId);
	return { appended: appendedCount - failed, duplicates: own.length - appendedCount, lastSeq: head.lastSeq.toString(), writeFailed: failed };
}

// ---------------------------------------------------------------------------
// Checkpoints

export type SigningKey = { keyId: string; publicKeyPem: string; privateKeyPem: string };

/**
 * Signs a checkpoint over everything appended since the last one, under the
 * head's lock so two workers cannot sign overlapping ranges. Returns the new
 * checkpoint, or null when there was nothing new.
 */
export async function checkpointTenant(
	tenantId: string,
	deps: { chain?: ChainStore; key?: (tenantId: string) => Promise<SigningKey>; now?: () => Date; audit?: boolean } = {}
): Promise<StoredCheckpoint | null> {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const chain = deps.chain ?? postgresChainStore;
	const keyFor = deps.key ?? getAttestationKey;
	const key = await keyFor(tenantId);
	const made = await chain.withHead(tenantId, async (lock) => {
		const last = await lock.lastCheckpoint();
		const fromSeq = (last ? BigInt(last.toSeq) : BigInt(0)) + BigInt(1);
		if (lock.head.lastSeq < fromSeq) return { result: null };
		const payload = checkpointPayload({
			tenantId,
			fromSeq,
			toSeq: lock.head.lastSeq,
			prevChainHash: last ? last.lastChainHash : GENESIS_CHAIN_HASH,
			lastChainHash: lock.head.lastChainHash,
			issuedAt: (deps.now ?? (() => new Date()))(),
			keyId: key.keyId,
		});
		const signed = signCheckpoint(payload, key.privateKeyPem);
		const cp: Omit<StoredCheckpoint, "id"> = {
			fromSeq: payload.fromSeq,
			toSeq: payload.toSeq,
			recordCount: payload.count,
			prevChainHash: payload.prevChainHash,
			lastChainHash: payload.lastChainHash,
			keyId: payload.keyId,
			payload: signed.payload,
			signature: signed.signature,
			issuedAt: payload.issuedAt,
		};
		await lock.saveCheckpoint(cp);
		return { head: { ...lock.head, checkpointedSeq: lock.head.lastSeq }, result: cp };
	});
	if (!made) return null;
	if (deps.audit !== false) {
		await writeAuditEvent(
			{
				category: "change",
				action: "provenance.checkpoint",
				outcome: "success",
				targetType: "database_config",
				targetId: tenantId,
				metadata: { fromSeq: made.fromSeq, toSeq: made.toSeq, count: made.recordCount, keyId: made.keyId },
			},
			{ actorType: "system", databaseConfigId: tenantId }
		);
	}
	return { id: "", ...made };
}

/** The scheduled job: a checkpoint for every tenant with unsigned records. */
export async function runProvenanceCheckpoints(): Promise<{ tenants: number; signed: number; failed: number }> {
	const due = await prisma.$queryRaw<{ database_config_id: string }[]>`
		SELECT "database_config_id" FROM "provenance_chain_head" WHERE "last_seq" > "checkpointed_seq" ORDER BY "updated_at" LIMIT 500`;
	let signed = 0;
	let failed = 0;
	for (const { database_config_id: tenantId } of due) {
		try {
			if (await checkpointTenant(tenantId)) signed += 1;
		} catch (err) {
			failed += 1;
			consoleLog(`provenance checkpoint failed for a tenant: ${String(err instanceof Error ? err.message : err).slice(0, 200)}`);
		}
	}
	return { tenants: due.length, signed, failed };
}

// ---------------------------------------------------------------------------
// Keys

/** Every public key that may have signed the tenant's checkpoints, by key id: the current one and retired ones. */
export async function tenantPublicKeys(tenantId: string): Promise<Record<string, string>> {
	const [current, retired] = await Promise.all([
		prisma.attestationKey.findUnique({ where: { databaseConfigId: tenantId }, select: { keyId: true, publicKeyPem: true } }),
		prisma.retiredAttestationKey.findMany({ where: { databaseConfigId: tenantId }, select: { keyId: true, publicKeyPem: true } }),
	]);
	const keys: Record<string, string> = {};
	for (const k of retired) keys[k.keyId] = k.publicKeyPem;
	if (current) keys[current.keyId] = current.publicKeyPem;
	return keys;
}

/**
 * Replaces the tenant's signing key. The old public half is kept (retired) so
 * every checkpoint and attestation it signed still verifies; its private half
 * is discarded. New checkpoints name the new key id.
 */
export async function rotateAttestationKey(tenantId: string): Promise<{ keyId: string; retiredKeyId: string | null }> {
	if (!isValidTenantId(tenantId)) throw new Error("Unknown tenant.");
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
	const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
	const keyId = keyIdOf(publicKeyPem);
	const retiredKeyId = await prisma.$transaction(async (tx) => {
		const current = await tx.attestationKey.findUnique({ where: { databaseConfigId: tenantId } });
		if (current) {
			await tx.retiredAttestationKey.upsert({
				where: { databaseConfigId_keyId: { databaseConfigId: tenantId, keyId: current.keyId } },
				create: { databaseConfigId: tenantId, keyId: current.keyId, publicKeyPem: current.publicKeyPem, createdAt: current.createdAt },
				update: {},
			});
			await tx.attestationKey.update({ where: { databaseConfigId: tenantId }, data: { keyId, publicKeyPem, privateKeyEncrypted: encryptValue(privateKeyPem), createdAt: new Date() } });
			return current.keyId;
		}
		await tx.attestationKey.create({ data: { databaseConfigId: tenantId, keyId, publicKeyPem, privateKeyEncrypted: encryptValue(privateKeyPem) } });
		return null;
	});
	await writeAuditEvent(
		{ category: "change", action: "provenance.key.rotate", outcome: "success", targetType: "database_config", targetId: tenantId, metadata: { keyId, retiredKeyId: retiredKeyId || undefined } },
		{ actorType: "system", databaseConfigId: tenantId }
	);
	return { keyId, retiredKeyId };
}
