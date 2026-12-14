import { createHash } from "crypto";
import { canonicalJson, keyIdOf, signPayload, verifyPayload } from "@/lib/platform/ai-code/attestation";
import type { ProvenanceRow } from "@/lib/platform/provenance/queries";
import { recordHash, type ProvenanceRecord } from "@/lib/platform/provenance/record";
import type { ActionType, PrivilegeLevel } from "@/lib/platform/provenance/extract";
import { WRITE_FAILED_REASON, type PolicyDecision, type ProvenanceResult, type ProvenanceSource } from "@/lib/platform/provenance/constants";

// SHIELD: activity provenance integrity — the hash chain and its signed
// checkpoints, as pure functions (no database). ledger.ts appends and signs;
// the verify route and tools/provenance/verify-export.mjs check.
//
// The chain. A tenant's records are numbered seq = 1, 2, 3 … with no gaps,
// in the order they were appended (ingest order, not occurred_at). Each one
// carries
//
//     record_hash = SHA-256(canonicalRecord(record))           hex
//     chain_hash  = SHA-256(prev_chain_hash || record_hash)    hex
//
// where || joins the two lowercase hex strings as ASCII text and the record
// before seq 1 has the chain hash GENESIS_CHAIN_HASH (64 zeros). Changing,
// removing, inserting or reordering a record changes every chain hash after
// it.
//
// The record is hashed in the form it is stored in (storedForm): timestamps
// as "YYYY-MM-DD HH:MM:SS.mmm", counts as whole numbers, strings well formed.
// A record read back from ClickHouse therefore hashes to the same value as
// the record that was written.
//
// Checkpoints. A checkpoint is a signed statement that records fromSeq..toSeq
// exist, follow prevChainHash and end in lastChainHash. Its payload is the
// canonical JSON (keys sorted, no spaces) of CheckpointPayload, signed with
// the tenant's Ed25519 attestation key; the key id is the first 16 hex of the
// SHA-256 of the public key's PEM. Rotated keys keep their public half, so
// older checkpoints stay verifiable.

export const GENESIS_CHAIN_HASH = "0".repeat(64);
export const CHECKPOINT_TYPE = "https://shield360.ai/attestation/provenance-checkpoint/v1";
const HEX64 = /^[0-9a-f]{64}$/;

const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** SHA-256(prev || recordHash), hex. */
export function chainHash(prevChainHash: string, recordHashHex: string): string {
	return sha256(`${prevChainHash}${recordHashHex}`);
}

// ---------------------------------------------------------------------------
// The stored form

const TIME = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d+))?Z?$/;

/** A timestamp as ClickHouse's DateTime64(3) gives it back: "YYYY-MM-DD HH:MM:SS.mmm". */
export function storedTime(value: string): string {
	const m = TIME.exec(String(value ?? "").trim());
	if (!m) return String(value ?? "");
	return `${m[1]} ${m[2]}.${(m[3] || "").padEnd(3, "0").slice(0, 3)}`;
}

const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const wellFormed = (s: string) => s.replace(LONE_SURROGATE, "�");

function deepWellFormed<T>(value: T): T {
	if (typeof value === "string") return wellFormed(value) as T;
	if (Array.isArray(value)) return value.map(deepWellFormed) as T;
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) if (v !== undefined) out[k] = deepWellFormed(v);
		return out as T;
	}
	return value;
}

const whole = (n: unknown) => (Number.isFinite(Number(n)) ? Math.max(0, Math.round(Number(n))) : 0);
const finite = (n: unknown) => (Number.isFinite(Number(n)) ? Number(n) : 0);

/** A record exactly as it will read back from storage. */
export function storedForm(record: ProvenanceRecord): ProvenanceRecord {
	const r = deepWellFormed(record);
	const exit = r.exitCode === null || r.exitCode === undefined || !Number.isFinite(Number(r.exitCode)) ? null : Math.trunc(Number(r.exitCode));
	return {
		...r,
		occurredAt: storedTime(r.occurredAt),
		endedAt: storedTime(r.endedAt),
		approvalAt: r.approvalAt ? storedTime(r.approvalAt) : null,
		durationMs: whole(r.durationMs),
		inputTokens: whole(r.inputTokens),
		outputTokens: whole(r.outputTokens),
		costUsd: finite(r.costUsd),
		toolCostUsd: finite(r.toolCostUsd),
		exitCode: exit !== null && exit >= -2147483648 && exit <= 2147483647 ? exit : null,
		actionRetained: Boolean(r.actionRetained),
		overrideMarker: Boolean(r.overrideMarker),
		privilegeReasons: (r.privilegeReasons || []).map(String),
		delegation: JSON.parse(JSON.stringify(r.delegation || [])),
	};
}

/** A row read back from the table as the record it was written as (for re-hashing). */
export function recordFromRow(tenantId: string, row: ProvenanceRow): ProvenanceRecord {
	return {
		tenantId,
		recordId: row.recordId,
		seq: row.seq,
		occurredAt: row.occurredAt,
		endedAt: row.endedAt,
		durationMs: row.durationMs,
		source: row.source as ProvenanceSource,
		agent: row.agent,
		agentVersion: row.agentVersion,
		agentId: row.agentId,
		model: row.model,
		provider: row.provider,
		actionType: row.actionType as ActionType,
		actionTool: row.actionTool,
		actionText: row.actionText,
		actionRetained: row.actionRetained,
		target: { ...row.target },
		cloudResourceKey: row.cloudResourceKey,
		hostName: row.hostName,
		hostId: row.hostId,
		containerId: row.containerId,
		osType: row.osType,
		osArch: row.osArch,
		shell: row.shell,
		runtime: row.runtime,
		execEnvironment: row.execEnvironment,
		ciProvider: row.ciProvider,
		person: row.person,
		osUser: row.osUser,
		serviceAccount: row.serviceAccount,
		cloudIdentity: row.cloudIdentity,
		privilegeLevel: row.privilegeLevel as PrivilegeLevel,
		privilegeReasons: row.privilegeReasons,
		assumedRole: row.assumedRole,
		permissionMode: row.permissionMode,
		result: row.result as ProvenanceResult,
		exitCode: row.exitCode,
		errorType: row.errorType,
		policyDecision: row.policyDecision as PolicyDecision,
		policySource: row.policySource,
		policyName: row.policyName,
		approvalDecision: row.approvalDecision,
		approvalBy: row.approvalBy,
		approvalAt: row.approvalAt,
		approvalSource: row.approvalSource,
		overrideMarker: row.overrideMarker,
		delegation: row.delegation,
		initiatingHuman: row.initiatingHuman,
		actingPrincipal: row.actingPrincipal,
		sessionId: row.sessionId,
		traceId: row.traceId,
		spanId: row.spanId,
		parentSpanId: row.parentSpanId,
		parentSessionId: row.parentSessionId,
		runId: row.runId,
		toolCallId: row.toolCallId,
		inputTokens: row.inputTokens,
		outputTokens: row.outputTokens,
		costUsd: row.costUsd,
		toolCostUsd: row.toolCostUsd,
		sessionOutcome: row.sessionOutcome,
		recordHash: row.recordHash,
	};
}

// ---------------------------------------------------------------------------
// Appending

export type ChainHead = { lastSeq: bigint; lastChainHash: string; checkpointedSeq: bigint };

export const emptyHead = (): ChainHead => ({ lastSeq: BigInt(0), lastChainHash: GENESIS_CHAIN_HASH, checkpointedSeq: BigInt(0) });

/** Records in their stored form, ordered and record-hashed: everything about linking that does not depend on the head. */
export type PreparedRecords = ProvenanceRecord[];

/**
 * Each record in its stored form, hashed, in (occurredAt, recordId) order so
 * the same batch always links the same way. Done before the head is locked.
 */
export function prepareRecords(records: ProvenanceRecord[]): PreparedRecords {
	return records
		.map(storedForm)
		.sort((a, b) => (a.occurredAt < b.occurredAt ? -1 : a.occurredAt > b.occurredAt ? 1 : a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0))
		.map((r) => ({ ...r, recordHash: recordHash(r) }));
}

/** Gives prepared records the next seqs after the head and chains them to it: in-process hashing only. */
export function chainPrepared(head: ChainHead, prepared: PreparedRecords): { records: ProvenanceRecord[]; head: ChainHead } {
	let seq = head.lastSeq;
	let prev = head.lastChainHash;
	const linked = prepared.map((r) => {
		seq += BigInt(1);
		const chain = chainHash(prev, r.recordHash);
		const out = { ...r, seq: seq.toString(), prevChainHash: prev, chainHash: chain };
		prev = chain;
		return out;
	});
	return { records: linked, head: { ...head, lastSeq: seq, lastChainHash: prev } };
}

/** Links records onto the head: prepareRecords then chainPrepared. */
export function linkRecords(head: ChainHead, records: ProvenanceRecord[]): { records: ProvenanceRecord[]; head: ChainHead } {
	return chainPrepared(head, prepareRecords(records));
}

// ---------------------------------------------------------------------------
// Checkpoints

export type CheckpointPayload = {
	type: string;
	tenant: string;
	fromSeq: string;
	toSeq: string;
	count: number;
	prevChainHash: string;
	lastChainHash: string;
	issuedAt: string;
	keyId: string;
};

export type StoredCheckpoint = {
	id: string;
	fromSeq: string;
	toSeq: string;
	recordCount: number;
	prevChainHash: string;
	lastChainHash: string;
	keyId: string;
	payload: string;
	signature: string;
	issuedAt: string;
};

export { canonicalJson, keyIdOf };

export function checkpointPayload(input: {
	tenantId: string;
	fromSeq: bigint | string;
	toSeq: bigint | string;
	prevChainHash: string;
	lastChainHash: string;
	issuedAt: Date | string;
	keyId: string;
}): CheckpointPayload {
	const from = BigInt(input.fromSeq);
	const to = BigInt(input.toSeq);
	return {
		type: CHECKPOINT_TYPE,
		tenant: input.tenantId,
		fromSeq: from.toString(),
		toSeq: to.toString(),
		count: Number(to - from + BigInt(1)),
		prevChainHash: input.prevChainHash,
		lastChainHash: input.lastChainHash,
		issuedAt: typeof input.issuedAt === "string" ? input.issuedAt : input.issuedAt.toISOString(),
		keyId: input.keyId,
	};
}

export function signCheckpoint(payload: CheckpointPayload, privateKeyPem: string): { payload: string; signature: string } {
	const text = canonicalJson(payload);
	return { payload: text, signature: signPayload(privateKeyPem, text) };
}

export type CheckpointFailure = "unknown_key" | "signature" | "payload_mismatch" | "count" | "chain_mismatch" | "record_missing" | "not_contiguous";

/**
 * Checks a stored checkpoint on its own: its key is one of the tenant's, its
 * payload is what its columns say, and the signature over the payload holds.
 */
export function checkCheckpointSignature(tenantId: string, cp: StoredCheckpoint, keys: Record<string, string>): CheckpointFailure | null {
	const pem = keys[cp.keyId];
	if (!pem || keyIdOf(pem) !== cp.keyId) return "unknown_key";
	const expected = canonicalJson(
		checkpointPayload({ tenantId, fromSeq: cp.fromSeq, toSeq: cp.toSeq, prevChainHash: cp.prevChainHash, lastChainHash: cp.lastChainHash, issuedAt: cp.issuedAt, keyId: cp.keyId })
	);
	if (expected !== cp.payload) return "payload_mismatch";
	if (BigInt(cp.toSeq) - BigInt(cp.fromSeq) + BigInt(1) !== BigInt(cp.recordCount)) return "count";
	return verifyPayload(pem, cp.payload, cp.signature) ? null : "signature";
}

// ---------------------------------------------------------------------------
// Verifying
//
// What verification can find, in five categories:
//
//   erased     a seq removed by a person's erasure, with a tombstone (erasure.ts)
//              and the erasure's audit event: lawful; the chain links through
//              the tombstone's hashes;
//   writeFailed a seq that was reserved but whose record could not be written
//              to ClickHouse, with a write_failed tombstone (ledger.ts) and its
//              audit event: data loss, reported as a warning, not tampering;
//              the chain links through the tombstone's hashes;
//   expired    a seq at or below the retention horizon (the last checkpoint
//              issued more than the retention period ago): removed by the
//              table's TTL; the chain resumes from that checkpoint's hash;
//   tampered   missing, duplicated, changed or relinked records, wrong chain
//              hashes, a tombstone without its audit event, or a head that
//              disagrees with the last record;
//   signature  a checkpoint whose signature, key or ends do not verify.
//
// Only the last two make `ok` false.

export type ChainRow = {
	seq: string;
	recordId: string;
	/** As stored. */
	recordHash: string;
	/** Recomputed from the stored record. */
	computedRecordHash: string;
	prevChainHash: string;
	chainHash: string;
};

export type ChainTombstone = {
	seq: string;
	recordHash: string;
	prevChainHash: string;
	chainHash: string;
	auditEventId: string;
	audited: boolean;
	/** erasure (the default) or write_failed. */
	reason?: string;
};

export { WRITE_FAILED_REASON };

export type ChainIssueKind = "missing" | "duplicate" | "record_hash" | "link" | "chain_hash" | "tombstone_unaudited";

export type ChainVerification = {
	ok: boolean;
	from: string;
	to: string;
	/** Records present in the range and checked. */
	checked: number;
	/** The first seq at which something is wrong; null when nothing is. */
	firstBrokenSeq: string | null;
	/** Records per category: intact, lawfully erased, expired by policy, lost on write (reserved, never stored), tampered with, and checkpoints whose signature failed. */
	categories: { ok: number; erased: number; expired: number; writeFailed: number; tampered: number; signatureFailures: number };
	counts: Record<ChainIssueKind, number>;
	/** The first issues found, in seq order (at most MAX_ISSUES). */
	issues: { kind: ChainIssueKind; seq: string }[];
	/** Seqs removed by an erasure, and the audit events that record it. */
	erased: { count: number; auditEventIds: string[] };
	/** Seqs removed by the retention period, up to and including throughSeq. */
	expired: { count: number; throughSeq: string | null };
	checkpoints: {
		checked: number;
		valid: number;
		failures: { id: string; fromSeq: string; toSeq: string; keyId: string; reason: CheckpointFailure }[];
	};
	/** Records in the range after the last signed checkpoint: chained, not yet signed. */
	uncheckpointed: number;
	/** The chain's head (PostgreSQL) disagrees with the last record. */
	headMismatch: boolean;
	/** Chained records with a seq past the head: written outside the chain. */
	beyondHead: number;
	verifiedAt: string;
};

export const MAX_ISSUES = 100;

/**
 * Checks records in seq order as they are pushed (so a long range need not be
 * held in memory), then the checkpoints that end inside the range.
 *
 * `anchor` is the chain hash of the record at from − 1 (GENESIS_CHAIN_HASH
 * when from is 1), or null when it is not known: then the first record's link
 * is not checked, only its own chain hash.
 */
export function createChainVerifier(options: {
	tenantId: string;
	from: bigint;
	to: bigint;
	anchor: string | null;
	head?: { lastSeq: bigint; lastChainHash: string } | null;
	lastCheckpointedSeq?: bigint;
	tombstones?: ChainTombstone[];
	/** The retention horizon: seqs up to here may have expired. */
	expiredThroughSeq?: bigint;
	/** Chain hashes known from checkpoints, by toSeq: where the chain resumes after a gap. */
	anchors?: Map<string, string>;
}) {
	const counts: Record<ChainIssueKind, number> = { missing: 0, duplicate: 0, record_hash: 0, link: 0, chain_hash: 0, tombstone_unaudited: 0 };
	const issues: { kind: ChainIssueKind; seq: string }[] = [];
	const tombstones = new Map((options.tombstones || []).map((t) => [t.seq, t]));
	const anchors = options.anchors || new Map<string, string>();
	const horizon = options.expiredThroughSeq ?? BigInt(0);
	const auditRefs = new Set<string>();
	const brokenRows = new Set<string>();
	/** Every seq with something wrong. */
	const flagged = new Set<string>();
	let erased = 0;
	let expired = 0;
	let writeFailed = 0;
	let firstBroken: bigint | null = null;
	let checked = 0;
	let expected = options.from;
	let prev: string | null = options.anchor;
	let lastSeen: bigint | null = null;
	/** Chain hash at each seq a checkpoint may need. */
	const chainAt = new Map<string, string>();
	if (options.anchor && options.from > BigInt(0)) chainAt.set((options.from - BigInt(1)).toString(), options.anchor);

	const flag = (kind: ChainIssueKind, seq: bigint) => {
		counts[kind] += 1;
		flagged.add(seq.toString());
		if (issues.length < MAX_ISSUES) issues.push({ kind, seq: seq.toString() });
		if (firstBroken === null || seq < firstBroken) firstBroken = seq;
	};

	/** Accounts for every seq from `expected` up to (not including) `until` that has no record. */
	const absent = (until: bigint) => {
		for (let s = expected; s < until; s += BigInt(1)) {
			const key = s.toString();
			const t = tombstones.get(key);
			if (t) {
				if (t.reason === WRITE_FAILED_REASON) writeFailed += 1;
				else {
					erased += 1;
					if (auditRefs.size < MAX_ISSUES) auditRefs.add(t.auditEventId);
				}
				if (!t.audited) flag("tombstone_unaudited", s);
				if (prev !== null && t.prevChainHash !== prev) flag("link", s);
				if (!HEX64.test(t.recordHash) || t.chainHash !== chainHash(t.prevChainHash, t.recordHash)) flag("chain_hash", s);
				prev = t.chainHash;
				chainAt.set(key, t.chainHash);
			} else if (s <= horizon) {
				expired += 1;
				prev = anchors.get(key) ?? null;
				if (prev !== null) chainAt.set(key, prev);
			} else {
				flag("missing", s);
				prev = null;
			}
		}
	};

	return {
		push(row: ChainRow) {
			const seq = BigInt(row.seq);
			if (seq < options.from || seq > options.to) return;
			if (lastSeen !== null && seq === lastSeen) {
				flag("duplicate", seq);
				return;
			}
			if (seq > expected) absent(seq);
			checked += 1;
			if (!HEX64.test(row.recordHash) || row.recordHash !== row.computedRecordHash) flag("record_hash", seq);
			if (prev !== null && row.prevChainHash !== prev) flag("link", seq);
			if (row.chainHash !== chainHash(row.prevChainHash, row.computedRecordHash)) flag("chain_hash", seq);
			if (flagged.has(row.seq)) brokenRows.add(row.seq);
			chainAt.set(seq.toString(), row.chainHash);
			prev = row.chainHash;
			lastSeen = seq;
			expected = seq + BigInt(1);
		},
		finish(tenantCheckpoints: StoredCheckpoint[], keys: Record<string, string>): ChainVerification {
			if (expected <= options.to) absent(options.to + BigInt(1));
			const failures: ChainVerification["checkpoints"]["failures"] = [];
			let valid = 0;
			const sorted = [...tenantCheckpoints].sort((a, b) => (BigInt(a.fromSeq) < BigInt(b.fromSeq) ? -1 : 1));
			let checkedCps = 0;
			for (let i = 0; i < sorted.length; i++) {
				const cp = sorted[i];
				const to = BigInt(cp.toSeq);
				if (to < options.from || to > options.to) continue;
				checkedCps += 1;
				let reason: CheckpointFailure | null = checkCheckpointSignature(options.tenantId, cp, keys);
				// A checkpoint over an expired range verifies by its signature alone.
				const lapsed = to <= horizon;
				if (!reason) {
					const last = chainAt.get(cp.toSeq);
					if (last === undefined) reason = lapsed ? null : "record_missing";
					else if (last !== cp.lastChainHash) reason = "chain_mismatch";
				}
				if (!reason) {
					const before = chainAt.get((BigInt(cp.fromSeq) - BigInt(1)).toString()) ?? (cp.fromSeq === "1" ? GENESIS_CHAIN_HASH : undefined);
					if (before !== undefined && before !== cp.prevChainHash) reason = "chain_mismatch";
				}
				if (!reason && i > 0) {
					const prior = sorted[i - 1];
					if (BigInt(prior.toSeq) + BigInt(1) !== BigInt(cp.fromSeq) || prior.lastChainHash !== cp.prevChainHash) reason = "not_contiguous";
				}
				if (reason) failures.push({ id: cp.id, fromSeq: cp.fromSeq, toSeq: cp.toSeq, keyId: cp.keyId, reason });
				else valid += 1;
			}
			let headMismatch = false;
			if (options.head && options.head.lastSeq >= options.from && options.head.lastSeq <= options.to) {
				const last = chainAt.get(options.head.lastSeq.toString());
				headMismatch = last !== undefined && last !== options.head.lastChainHash;
			}
			const signedTo = options.lastCheckpointedSeq ?? BigInt(0);
			const uncheckpointed = options.to > signedTo ? Number(options.to - (signedTo >= options.from ? signedTo : options.from - BigInt(1))) : 0;
			const broken = firstBroken as bigint | null;
			const tampered = flagged.size + (headMismatch ? 1 : 0);
			return {
				ok: broken === null && failures.length === 0 && !headMismatch,
				from: options.from.toString(),
				to: options.to.toString(),
				checked,
				firstBrokenSeq: broken === null ? null : broken.toString(),
				categories: { ok: checked - brokenRows.size, erased, expired, writeFailed, tampered, signatureFailures: failures.length },
				counts,
				issues,
				erased: { count: erased, auditEventIds: Array.from(auditRefs) },
				expired: { count: expired, throughSeq: horizon > BigInt(0) ? horizon.toString() : null },
				checkpoints: { checked: checkedCps, valid, failures },
				uncheckpointed,
				headMismatch,
				beyondHead: 0,
				verifiedAt: new Date().toISOString(),
			};
		},
	};
}
