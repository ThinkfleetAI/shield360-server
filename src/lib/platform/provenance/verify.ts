import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { ch, num, readCollector, type Window } from "@/lib/platform/collector/queries";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import {
	CHECKPOINT_TYPE,
	createChainVerifier,
	GENESIS_CHAIN_HASH,
	recordFromRow,
	type ChainVerification,
	type StoredCheckpoint,
} from "@/lib/platform/provenance/chain";
import { tenantPublicKeys } from "@/lib/platform/provenance/ledger";
import { parseProvenanceWindow, PROVENANCE_COLUMNS, rowOf, type ProvenanceRow } from "@/lib/platform/provenance/queries";
import { HASHED_FIELDS, PROVENANCE_TABLE, PROVENANCE_TTL_DAYS, recordHash } from "@/lib/platform/provenance/record";
import { tombstonesFor, type Tombstone } from "@/lib/platform/provenance/erasure";
import { provenanceEnabled } from "@/lib/platform/provenance/enabled";
import { provenanceRecordingFor } from "@/lib/platform/provenance/setting";

// SHIELD: activity provenance integrity — checking a tenant's chain on the
// server, and what an export carries so an auditor can check it offline
// (tools/provenance/verify-export.mjs).
//
// Every record in the range is re-hashed from what is stored, its link to
// the record before and its own chain hash recomputed; every checkpoint that
// ends in the range has its signature checked against the tenant's keys
// (current and retired) and its last chain hash compared with the record's.
// Records written before the chain existed (chain_hash empty) are left out.
// A seq a person's erasure removed is read through its tombstone (erased); a
// seq at or below the retention horizon is expired by policy (chain.ts).

/** The most records one verification reads. */
export const MAX_VERIFY = 100_000;
const CHUNK = 10_000;
const CHAINED = "chain_hash != ''";
const SEQ = /^[1-9]\d{0,18}$/;

export type VerifyRange = { from: bigint; to: bigint } | { window: Window } | Record<string, never>;

/** Parses ?from&to as a seq range (null when neither is given). */
export function parseSeqRange(params: URLSearchParams, max = MAX_VERIFY): [string | null, { from: bigint; to: bigint } | null] {
	const m = getMessage();
	const from = params.get("from");
	const to = params.get("to");
	if (from === null && to === null) return [null, null];
	if (!from || !to || !SEQ.test(from) || !SEQ.test(to) || BigInt(from) > BigInt(to)) return [m.PROVENANCE_INVALID_SEQ_RANGE, null];
	if (BigInt(to) - BigInt(from) + BigInt(1) > BigInt(max)) return [m.PROVENANCE_VERIFY_RANGE_TOO_LARGE(max), null];
	return [null, { from: BigInt(from), to: BigInt(to) }];
}

/** Parses ?from&to (seqs) or ?start&end (a window); neither means the latest MAX_VERIFY records. */
export function parseVerifyRange(params: URLSearchParams): [string | null, VerifyRange | null] {
	const [seqErr, seqs] = parseSeqRange(params);
	if (seqErr) return [seqErr, null];
	if (seqs) return [null, seqs];
	if (params.get("start") !== null || params.get("end") !== null) {
		const [windowErr, window] = parseProvenanceWindow(params);
		if (windowErr || !window) return [windowErr, null];
		return [null, { window }];
	}
	return [null, {}];
}

type Head = { lastSeq: bigint; lastChainHash: string };

async function readHead(tenantId: string): Promise<Head | null> {
	const head = await prisma.provenanceChainHead.findUnique({ where: { databaseConfigId: tenantId }, select: { lastSeq: true, lastChainHash: true } });
	return head ? { lastSeq: BigInt(head.lastSeq), lastChainHash: head.lastChainHash } : null;
}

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

/** Checkpoints that touch from..to, and the one just before it (to check contiguity). */
async function checkpointsFor(tenantId: string, from: bigint, to: bigint): Promise<StoredCheckpoint[]> {
	const [inside, before] = await Promise.all([
		prisma.provenanceCheckpoint.findMany({ where: { databaseConfigId: tenantId, toSeq: { gte: from }, fromSeq: { lte: to } }, orderBy: { fromSeq: "asc" }, take: 10_000 }),
		prisma.provenanceCheckpoint.findFirst({ where: { databaseConfigId: tenantId, toSeq: { lt: from } }, orderBy: { toSeq: "desc" } }),
	]);
	return [...(before ? [before] : []), ...inside].map(toStored);
}

/**
 * The retention horizon: the last checkpoint issued more than the table's TTL
 * (PROVENANCE_TTL_DAYS) ago. Every record it covers was written, and so
 * occurred, before the cutoff, so the TTL may have removed it: such a seq is
 * expired by policy, and the chain resumes from the checkpoint's hash.
 */
export async function retentionHorizon(tenantId: string, now = new Date()): Promise<{ seq: bigint; chainHash: string } | null> {
	const cutoff = new Date(now.getTime() - PROVENANCE_TTL_DAYS * 86_400_000);
	const cp = await prisma.provenanceCheckpoint.findFirst({
		where: { databaseConfigId: tenantId, issuedAt: { lt: cutoff } },
		orderBy: { toSeq: "desc" },
		select: { toSeq: true, lastChainHash: true },
	});
	return cp ? { seq: BigInt(cp.toSeq), chainHash: cp.lastChainHash } : null;
}

async function lastCheckpointedSeq(tenantId: string): Promise<bigint> {
	const last = await prisma.provenanceCheckpoint.findFirst({ where: { databaseConfigId: tenantId }, orderBy: { toSeq: "desc" }, select: { toSeq: true } });
	return last ? BigInt(last.toSeq) : BigInt(0);
}

/** The seq range a request covers, within the chain's head. */
async function resolveRange(tenantId: string, head: Head, range: VerifyRange): Promise<{ from: bigint; to: bigint } | null> {
	if ("from" in range) {
		if (range.from > head.lastSeq) return null;
		return { from: range.from, to: range.to > head.lastSeq ? head.lastSeq : range.to };
	}
	if ("window" in range) {
		const [row] = await readCollector<Record<string, unknown>>(
			`SELECT toString(min(seq)) AS lo, toString(max(seq)) AS hi, count() AS n FROM ${PROVENANCE_TABLE}
			 WHERE ${tenantPredicate(tenantId)} AND ${CHAINED} AND seq <= ${head.lastSeq.toString()}
			 AND occurred_at >= ${ch(range.window.start)} AND occurred_at <= ${ch(range.window.end)}`,
			tenantId
		);
		if (!row || !num(row.n)) return null;
		const hi = BigInt(String(row.hi));
		const lo = BigInt(String(row.lo));
		// A window is bounded like any other range: its latest records.
		return { from: hi - lo + BigInt(1) > BigInt(MAX_VERIFY) ? hi - BigInt(MAX_VERIFY) + BigInt(1) : lo, to: hi };
	}
	if (head.lastSeq < BigInt(1)) return null;
	const from = head.lastSeq > BigInt(MAX_VERIFY) ? head.lastSeq - BigInt(MAX_VERIFY) + BigInt(1) : BigInt(1);
	return { from, to: head.lastSeq };
}

function emptyResult(): ChainVerification & { empty: true } {
	return {
		ok: true,
		empty: true,
		from: "0",
		to: "0",
		checked: 0,
		firstBrokenSeq: null,
		categories: { ok: 0, erased: 0, expired: 0, writeFailed: 0, tampered: 0, signatureFailures: 0 },
		counts: { missing: 0, duplicate: 0, record_hash: 0, link: 0, chain_hash: 0, tombstone_unaudited: 0 },
		issues: [],
		erased: { count: 0, auditEventIds: [] },
		expired: { count: 0, throughSeq: null },
		checkpoints: { checked: 0, valid: 0, failures: [] },
		uncheckpointed: 0,
		headMismatch: false,
		beyondHead: 0,
		verifiedAt: new Date().toISOString(),
	};
}

export type ProvenanceVerification = ChainVerification & { empty?: boolean; disabled?: boolean };

/**
 * Verifies the tenant's chain over a range (see parseVerifyRange). With
 * recording switched off for the deployment (enabled.ts) nothing is read: the
 * result says disabled, not broken. SHIELD: an organisation that does not
 * record and has no chain reads as disabled too; one that recorded before
 * turning it off still has its chain verified.
 */
export async function verifyProvenance(tenantId: string, range: VerifyRange): Promise<ProvenanceVerification> {
	if (!provenanceEnabled()) return { ...emptyResult(), disabled: true };
	const head = await readHead(tenantId);
	if (!head) return (await provenanceRecordingFor(tenantId).catch(() => false)) ? emptyResult() : { ...emptyResult(), disabled: true };
	const bounds = await resolveRange(tenantId, head, range);
	if (!bounds) return emptyResult();
	const { from, to } = bounds;

	const [checkpoints, tombstones, horizon, signedTo] = await Promise.all([
		checkpointsFor(tenantId, from, to),
		tombstonesFor(tenantId, from > BigInt(1) ? from - BigInt(1) : from, to),
		retentionHorizon(tenantId),
		lastCheckpointedSeq(tenantId),
	]);
	// Where the chain resumes after an expired gap: each checkpoint's last hash.
	const anchors = new Map(checkpoints.map((c) => [c.toSeq, c.lastChainHash]));
	if (horizon) anchors.set(horizon.seq.toString(), horizon.chainHash);

	// The chain hash just before the range anchors its first link: that
	// record's, its tombstone's, or a checkpoint's ending there.
	let anchor: string | null = from === BigInt(1) ? GENESIS_CHAIN_HASH : null;
	if (!anchor) {
		const before = (from - BigInt(1)).toString();
		const [prior] = await readCollector<Record<string, unknown>>(
			`SELECT chain_hash FROM ${PROVENANCE_TABLE} WHERE ${tenantPredicate(tenantId)} AND ${CHAINED} AND seq = ${before} LIMIT 1`,
			tenantId
		);
		anchor = prior ? String(prior.chain_hash) : tombstones.find((t) => t.seq === before)?.chainHash ?? anchors.get(before) ?? null;
	}

	const verifier = createChainVerifier({
		tenantId,
		from,
		to,
		anchor,
		head,
		lastCheckpointedSeq: signedTo,
		tombstones,
		expiredThroughSeq: horizon?.seq,
		anchors,
	});
	for (let lo = from; lo <= to; lo += BigInt(CHUNK)) {
		const hi = lo + BigInt(CHUNK) - BigInt(1) < to ? lo + BigInt(CHUNK) - BigInt(1) : to;
		// No FINAL: a second row for a seq is itself evidence.
		const rows = await readCollector<Record<string, unknown>>(
			`SELECT ${PROVENANCE_COLUMNS} FROM ${PROVENANCE_TABLE} WHERE ${tenantPredicate(tenantId)} AND ${CHAINED}
			 AND seq >= ${lo.toString()} AND seq <= ${hi.toString()} ORDER BY seq, record_id`,
			tenantId
		);
		for (const raw of rows) {
			const row = rowOf(raw);
			verifier.push({
				seq: row.seq,
				recordId: row.recordId,
				recordHash: row.recordHash,
				computedRecordHash: recordHash(recordFromRow(tenantId, row)),
				prevChainHash: row.prevChainHash,
				chainHash: row.chainHash,
			});
		}
	}
	const [keys, beyond] = await Promise.all([
		tenantPublicKeys(tenantId),
		readCollector<Record<string, unknown>>(
			`SELECT count() AS n FROM ${PROVENANCE_TABLE} WHERE ${tenantPredicate(tenantId)} AND ${CHAINED} AND seq > ${head.lastSeq.toString()}`,
			tenantId
		),
	]);
	const result = verifier.finish(checkpoints, keys);
	const beyondHead = num(beyond[0]?.n);
	return {
		...result,
		beyondHead,
		categories: { ...result.categories, tampered: result.categories.tampered + beyondHead },
		ok: result.ok && beyondHead === 0,
	};
}

// ---------------------------------------------------------------------------
// Evidence for offline verification

export type IntegrityBundle = {
	tenantId: string;
	method: {
		recordHash: string;
		chainHash: string;
		genesis: string;
		hashedFields: string[];
		checkpointType: string;
		signature: string;
	};
	/** The chain's head when the export was made. */
	head: { lastSeq: string; lastChainHash: string } | null;
	/** Checkpoints covering the exported records' seqs, and the one just before them. */
	checkpoints: StoredCheckpoint[];
	/** Public keys (PEM) by key id: every key that signed one of the checkpoints. */
	publicKeys: Record<string, string>;
	/** Records in the range a person's erasure removed: their hashes and the erasure's audit event, no content. */
	tombstones: Tombstone[];
	/** The retention horizon: seqs up to expiredThroughSeq may have expired; anchorChainHash is the chain hash there. */
	retention: { ttlDays: number; expiredThroughSeq: string | null; anchorChainHash: string | null };
};

/** What an export carries so its chain and checkpoints can be checked without Shield360. */
export async function integrityBundle(tenantId: string, rows: ProvenanceRow[]): Promise<IntegrityBundle> {
	const seqs = rows.filter((r) => r.chainHash).map((r) => BigInt(r.seq));
	const [head, keys] = await Promise.all([readHead(tenantId), tenantPublicKeys(tenantId)]);
	let checkpoints: StoredCheckpoint[] = [];
	let tombstones: Tombstone[] = [];
	if (seqs.length) {
		const lo = seqs.reduce((a, b) => (b < a ? b : a));
		const hi = seqs.reduce((a, b) => (b > a ? b : a));
		[checkpoints, tombstones] = await Promise.all([
			checkpointsFor(tenantId, lo, hi),
			tombstonesFor(tenantId, lo > BigInt(1) ? lo - BigInt(1) : lo, hi).then((ts) => ts.map(({ audited: _audited, ...t }) => t)),
		]);
	}
	const horizon = await retentionHorizon(tenantId);
	const used = new Set(checkpoints.map((c) => c.keyId));
	return {
		tenantId,
		method: {
			recordHash: "SHA-256 over the canonical record: hashedFields in order, as JSON keys and values, nested object keys sorted, numbers rounded to 9 decimal places; hex",
			chainHash: "SHA-256 over the ASCII text prevChainHash + recordHash (both lowercase hex); hex",
			genesis: GENESIS_CHAIN_HASH,
			hashedFields: HASHED_FIELDS.map(String),
			checkpointType: CHECKPOINT_TYPE,
			signature: "Ed25519 over the checkpoint payload (canonical JSON), base64; keyId = first 16 hex of SHA-256 of the public key PEM",
		},
		head: head ? { lastSeq: head.lastSeq.toString(), lastChainHash: head.lastChainHash } : null,
		checkpoints,
		publicKeys: Object.fromEntries(Object.entries(keys).filter(([id]) => used.has(id))),
		tombstones,
		retention: { ttlDays: PROVENANCE_TTL_DAYS, expiredThroughSeq: horizon ? horizon.seq.toString() : null, anchorChainHash: horizon ? horizon.chainHash : null },
	};
}
