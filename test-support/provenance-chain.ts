// SHIELD: activity provenance integrity — shared by the chain, verify-route
// and offline-verifier tests: sample records, ClickHouse's read-back, and an
// in-memory chain head (with a real lock) and table.
import { generateKeyPairSync } from "crypto";
import {
	createChainVerifier,
	emptyHead,
	GENESIS_CHAIN_HASH,
	keyIdOf,
	recordFromRow,
	type ChainHead,
	type ChainRow,
	type ChainTombstone,
	type StoredCheckpoint,
} from "@/lib/platform/provenance/chain";
import type { ChainStore, RecordStore, SigningKey } from "@/lib/platform/provenance/ledger";
import { rowOf } from "@/lib/platform/provenance/queries";
import { recordHash, toRow, type ProvenanceRecord } from "@/lib/platform/provenance/record";
import { emptyTarget } from "@/lib/platform/provenance/extract";

export const TENANT = "cfg_chain_a";

export function sample(i: number, over: Partial<ProvenanceRecord> = {}): ProvenanceRecord {
	const r: ProvenanceRecord = {
		tenantId: TENANT,
		recordId: i.toString(16).padStart(32, "0"),
		seq: "0",
		occurredAt: `2026-09-20 10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.250`,
		endedAt: `2026-09-20 10:${String(Math.floor(i / 60) % 60).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}.900`,
		durationMs: 650.4,
		source: "coding_agent",
		agent: "claude-code",
		agentVersion: "2.0.1",
		agentId: "",
		model: "claude-sonnet-4-5",
		provider: "anthropic",
		actionType: "shell",
		actionTool: "Bash",
		actionText: `psql postgres://app:[password:fp_01234567]@db.internal/ledger -c 'select ${i}'`,
		actionRetained: true,
		target: { ...emptyTarget(), kind: "database", host: "db.internal", database: "ledger" },
		cloudResourceKey: "",
		hostName: "ana-mbp",
		hostId: "h-1",
		containerId: "",
		osType: "darwin",
		osArch: "arm64",
		shell: "zsh",
		runtime: "",
		execEnvironment: "workstation",
		ciProvider: "",
		person: "ana@example.com",
		osUser: "ana",
		serviceAccount: "",
		cloudIdentity: "",
		privilegeLevel: "standard",
		privilegeReasons: ["db_write"],
		assumedRole: "",
		permissionMode: "default",
		result: "success",
		exitCode: 0,
		errorType: "",
		policyDecision: "none",
		policySource: "",
		policyName: "",
		approvalDecision: "",
		approvalBy: "",
		approvalAt: null,
		approvalSource: "",
		overrideMarker: false,
		delegation: [
			{ type: "human", id: "ana" },
			{ type: "agent", id: "claude-code", session: "sess-1" },
		],
		initiatingHuman: "ana",
		actingPrincipal: "claude-code",
		sessionId: "sess-1",
		traceId: "0af7651916cd43dd8448eb211c80319c",
		spanId: i.toString(16).padStart(16, "0"),
		parentSpanId: "",
		parentSessionId: "",
		runId: "",
		toolCallId: `toolu_${i}`,
		inputTokens: 1200,
		outputTokens: 80.6,
		costUsd: 0.1 + 0.2,
		toolCostUsd: 0,
		sessionOutcome: "",
		recordHash: "",
		...over,
	};
	return { ...r, recordHash: recordHash(r) };
}

/** A row as ClickHouse's JSON output gives it back: 64-bit integers quoted, nulls as written by the reads. */
export function readBack(row: Record<string, unknown>): Record<string, unknown> {
	const out: Record<string, unknown> = { ...row };
	for (const k of ["duration_ms", "input_tokens", "output_tokens"]) out[k] = String(row[k]);
	// PROVENANCE_COLUMNS reads seq and the timestamps under *_text aliases.
	out.seq_text = String(row.seq);
	out.occurred_at_text = row.occurred_at;
	out.ended_at_text = row.ended_at;
	out.approval_at_text = row.approval_at === null ? "" : row.approval_at;
	return out;
}

/** An in-memory head with a real lock: one holder at a time, like SELECT … FOR UPDATE; and record claims, like provenance_record_claim. */
export function memoryChain() {
	const heads = new Map<string, ChainHead>();
	const checkpoints: StoredCheckpoint[] = [];
	const claims = new Set<string>();
	let tail: Promise<unknown> = Promise.resolve();
	const store: ChainStore = {
		withHead(tenantId, fn) {
			const run = tail.then(async () => {
				const head = { ...(heads.get(tenantId) ?? emptyHead()) };
				const out = await fn({
					head,
					lastCheckpoint: async () => checkpoints[checkpoints.length - 1] ?? null,
					saveCheckpoint: async (cp) => {
						if (checkpoints.some((c) => c.toSeq === cp.toSeq)) throw new Error("unique");
						checkpoints.push({ id: `cp_${checkpoints.length + 1}`, ...cp });
					},
					claim: async (recordIds) => {
						const won = new Set<string>();
						for (const id of recordIds) {
							if (claims.has(`${tenantId}|${id}`)) continue;
							claims.add(`${tenantId}|${id}`);
							won.add(id);
						}
						return won;
					},
				});
				if (out.head) heads.set(tenantId, out.head);
				return out.result;
			});
			tail = run.catch(() => undefined);
			return run;
		},
		async releaseClaims(tenantId, recordIds) {
			for (const id of recordIds) claims.delete(`${tenantId}|${id}`);
		},
	};
	return { heads, checkpoints, claims, store };
}

/** An in-memory table with a random delay on every call, so writers interleave. failInserts: how many inserts fail before they succeed. */
export function memoryTable(options: { failOnce?: boolean; failInserts?: number } = {}) {
	const rows: Record<string, unknown>[] = [];
	let fail = options.failInserts ?? (options.failOnce ? 1 : 0);
	const pause = () => new Promise((r) => setTimeout(r, Math.floor(Math.random() * 4)));
	const store: RecordStore = {
		async storedIds(_tenant, records) {
			await pause();
			const ids = new Set(rows.map((r) => r.record_id as string));
			return new Set(records.map((r) => r.recordId).filter((id) => ids.has(id)));
		},
		async insert(_tenant, records) {
			await pause();
			if (fail > 0) {
				fail -= 1;
				throw new Error("insert failed");
			}
			rows.push(...records.map(toRow));
		},
	};
	return { rows, store };
}

export function chainRows(rows: Record<string, unknown>[], tenantId = TENANT): ChainRow[] {
	return rows
		.map((raw) => rowOf(readBack(raw)))
		.sort((a, b) => (BigInt(a.seq) < BigInt(b.seq) ? -1 : BigInt(a.seq) > BigInt(b.seq) ? 1 : 0))
		.map((row) => ({
			seq: row.seq,
			recordId: row.recordId,
			recordHash: row.recordHash,
			computedRecordHash: recordHash(recordFromRow(tenantId, row)),
			prevChainHash: row.prevChainHash,
			chainHash: row.chainHash,
		}));
}

export function verifyRows(
	rows: Record<string, unknown>[],
	cps: StoredCheckpoint[],
	keys: Record<string, string>,
	head?: ChainHead,
	extra: { tombstones?: ChainTombstone[]; expiredThroughSeq?: bigint } = {}
) {
	const chain = chainRows(rows);
	const to = head ? head.lastSeq : BigInt(chain.length);
	const v = createChainVerifier({
		tenantId: TENANT,
		from: BigInt(1),
		to,
		anchor: GENESIS_CHAIN_HASH,
		head,
		lastCheckpointedSeq: cps.length ? BigInt(cps[cps.length - 1].toSeq) : BigInt(0),
		anchors: new Map(cps.map((c) => [c.toSeq, c.lastChainHash])),
		...extra,
	});
	for (const r of chain) v.push(r);
	return v.finish(cps, keys);
}

export function newKey(): SigningKey {
	const { publicKey, privateKey } = generateKeyPairSync("ed25519");
	const publicKeyPem = publicKey.export({ type: "spki", format: "pem" }).toString();
	return { keyId: keyIdOf(publicKeyPem), publicKeyPem, privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }).toString() };
}


/** The tombstone an erasure leaves for a stored row. */
export function tombstoneOf(row: Record<string, unknown>, audited = true, reason?: string): ChainTombstone {
	return {
		...(reason ? { reason } : {}),
		seq: String(row.seq),
		recordHash: String(row.record_hash),
		prevChainHash: String(row.prev_chain_hash),
		chainHash: String(row.chain_hash),
		auditEventId: "audit_erasure_1",
		audited,
	};
}
