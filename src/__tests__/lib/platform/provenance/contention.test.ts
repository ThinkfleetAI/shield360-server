/**
 * @jest-environment node
 *
 * SHIELD: activity provenance — the ledger under load. A small PostgreSQL
 * pool (5 connections, as Prisma's would be on a small pod) and a slow
 * ClickHouse (200 ms an insert): ingest calls return at once without waiting
 * on provenance; each append holds one connection for one short transaction
 * with no ClickHouse call inside it; the pool stays free for other requests
 * (the session lookup behind /login); the chain stays gapless and linked;
 * an insert that keeps failing leaves write_failed tombstones that
 * verification reads as lost on write, not tampering; a full queue drops the
 * oldest records unchained; per-pod concurrency is capped; and a span two
 * replicas reserve at the same instant is chained once (its claim conflicts).
 */

const SLOW_INSERT_MS = 200;
const POOL_SIZE = 5;

type Held = { tx: boolean; startedAt: number };

// A pool of POOL_SIZE connections with a FIFO wait, and a row lock per tenant head.
const mockPool = {
	free: POOL_SIZE,
	waiters: [] as (() => void)[],
	held: new Set<Held>(),
	maxHeld: 0,
	/** Most connections held at once by transactions (provenance's). */
	maxTxHeld: 0,
	/** Times a request had to wait for a free connection. */
	waited: 0,
	async acquire(tx: boolean): Promise<Held> {
		if (mockPool.free > 0) mockPool.free -= 1;
		else {
			mockPool.waited += 1;
			await new Promise<void>((resolve) => mockPool.waiters.push(resolve));
		}
		const held = { tx, startedAt: Date.now() };
		mockPool.held.add(held);
		mockPool.maxHeld = Math.max(mockPool.maxHeld, mockPool.held.size);
		mockPool.maxTxHeld = Math.max(mockPool.maxTxHeld, Array.from(mockPool.held).filter((h) => h.tx).length);
		return held;
	},
	release(held: Held): void {
		mockPool.held.delete(held);
		const next = mockPool.waiters.shift();
		if (next) next();
		else mockPool.free += 1;
	},
};

type Head = { last_seq: bigint; last_chain_hash: string; checkpointed_seq: bigint };
const mockState = {
	heads: new Map<string, Head>(),
	rowLocks: new Map<string, Promise<void>>(),
	transactions: [] as { statements: string[]; ms: number; options: unknown }[],
	openTx: 0,
	inserts: [] as { tenant: string; rows: Record<string, unknown>[]; openTxDuringInsert: number }[],
	insertsFailing: false,
	tombstones: [] as Record<string, unknown>[],
	auditEvents: [] as Record<string, unknown>[],
	clickhouseCallsInsideTx: 0,
	/** provenance_record_claim: tenant|record_id. */
	claims: new Set<string>(),
	released: [] as string[],
};

function mockTx(statements: string[], unlockers: (() => void)[]) {
	return {
		$executeRawUnsafe: async (sql: string) => {
			statements.push(sql);
			return 0;
		},
		$executeRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
			statements.push(strings.join("?"));
			const tenant = String(values[0]);
			if (!mockState.heads.has(tenant)) mockState.heads.set(tenant, { last_seq: BigInt(0), last_chain_hash: String(values[1]), checkpointed_seq: BigInt(0) });
			return 1;
		},
		$queryRaw: async (strings: TemplateStringsArray, ...values: unknown[]) => {
			const sql = strings.join("?");
			statements.push(sql);
			const tenant = String(values[0]);
			if (/INSERT INTO "provenance_record_claim"/.test(sql)) {
				// The primary key: ON CONFLICT DO NOTHING RETURNING only the ids not claimed before.
				expect(sql).toMatch(/ON CONFLICT \("database_config_id", "record_id"\) DO NOTHING RETURNING "record_id"/);
				const won = (values[1] as string[]).filter((id) => !mockState.claims.has(`${tenant}|${id}`));
				for (const id of won) mockState.claims.add(`${tenant}|${id}`);
				return won.map((record_id) => ({ record_id }));
			}
			if (/FOR UPDATE/.test(sql)) {
				// SELECT … FOR UPDATE: wait for the row, then hold it until commit.
				while (mockState.rowLocks.has(tenant)) await mockState.rowLocks.get(tenant);
				let unlock!: () => void;
				mockState.rowLocks.set(tenant, new Promise<void>((resolve) => (unlock = resolve)));
				unlockers.push(() => {
					mockState.rowLocks.delete(tenant);
					unlock();
				});
			}
			return [{ ...mockState.heads.get(tenant)! }];
		},
		provenanceChainHead: {
			update: async ({ where, data }: { where: { databaseConfigId: string }; data: { lastSeq: bigint; lastChainHash: string; checkpointedSeq: bigint } }) => {
				statements.push("UPDATE provenance_chain_head");
				mockState.heads.set(where.databaseConfigId, { last_seq: data.lastSeq, last_chain_hash: data.lastChainHash, checkpointed_seq: data.checkpointedSeq });
			},
		},
		provenanceCheckpoint: { findFirst: async () => null, create: async () => undefined },
		auditEvent: {
			create: async ({ data }: { data: Record<string, unknown> }) => {
				statements.push("INSERT audit_event");
				mockState.auditEvents.push(data);
				return { id: `audit_${mockState.auditEvents.length}` };
			},
		},
		provenanceTombstone: {
			createMany: async ({ data }: { data: Record<string, unknown>[] }) => {
				statements.push("INSERT provenance_tombstone");
				mockState.tombstones.push(...data);
				return { count: data.length };
			},
		},
	};
}

const mockPrisma = {
	async $transaction(fn: (tx: unknown) => Promise<unknown>, options?: unknown) {
		const held = await mockPool.acquire(true);
		const statements: string[] = [];
		const unlockers: (() => void)[] = [];
		mockState.openTx += 1;
		const started = Date.now();
		try {
			return await fn(mockTx(statements, unlockers));
		} finally {
			mockState.openTx -= 1;
			mockState.transactions.push({ statements, ms: Date.now() - started, options });
			for (const unlock of unlockers) unlock();
			mockPool.release(held);
		}
	},
	/** Outside a transaction: releasing the claims of records that could not be written. */
	async $executeRaw(strings: TemplateStringsArray, ...values: unknown[]) {
		if (mockState.openTx > 0) throw new Error("released inside a transaction");
		expect(strings.join("?")).toMatch(/DELETE FROM "provenance_record_claim"/);
		const tenant = String(values[0]);
		for (const id of values[1] as string[]) {
			mockState.claims.delete(`${tenant}|${id}`);
			mockState.released.push(id);
		}
		return (values[1] as string[]).length;
	},
	/** Any other request's query, such as the session lookup behind /login. */
	async sessionLookup(): Promise<number> {
		const asked = Date.now();
		const held = await mockPool.acquire(false);
		await new Promise((resolve) => setTimeout(resolve, 1));
		mockPool.release(held);
		return Date.now() - asked;
	},
};

jest.mock("@/lib/prisma", () => ({ __esModule: true, get default() { return mockPrisma; } }));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(async (request: Record<string, unknown>, kind: string, tenant: string) => {
		if (mockState.openTx > 0) mockState.clickhouseCallsInsideTx += 1;
		if (kind === "query") return { data: [], err: null };
		const openTxDuringInsert = mockState.openTx;
		await new Promise((resolve) => setTimeout(resolve, SLOW_INSERT_MS));
		if (mockState.insertsFailing) return { data: null, err: "ClickHouse: TIMEOUT_EXCEEDED" };
		mockState.inserts.push({ tenant, rows: request.values as Record<string, unknown>[], openTxDuringInsert });
		return { data: [], err: null };
	}),
}));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/otlp/enrich/pricing", () => ({ priceTableFor: jest.fn(async () => []), priceSpanAttributes: jest.fn(() => false) }));

import { appendToChain } from "@/lib/platform/provenance/ledger";
import { configureProvenanceQueue, drainProvenanceQueue, enqueueProvenance, provenanceQueueStats, resetProvenanceQueue } from "@/lib/platform/provenance/queue";
import { deliverProvenance, registerProvenanceSink } from "@/lib/platform/provenance/sink";
import { writeProvenance } from "@/lib/platform/provenance/writer";
import type { ProvenanceRecord } from "@/lib/platform/provenance/record";
import type { ChainTombstone } from "@/lib/platform/provenance/chain";
import { consoleLog } from "@/utils/log";
import { sample, TENANT, verifyRows } from "../../../../../test-support/provenance-chain";

const quick = (tenantId: string, records: ProvenanceRecord[]) => appendToChain(tenantId, records, { retryDelaysMs: [0, 0], checkpointDue: () => undefined });

beforeEach(() => {
	process.env.PROVENANCE_ENABLED = "true";
	resetProvenanceQueue();
	configureProvenanceQueue({ writer: quick });
	registerProvenanceSink(enqueueProvenance);
	mockState.heads.clear();
	mockState.rowLocks.clear();
	mockState.transactions = [];
	mockState.inserts = [];
	mockState.insertsFailing = false;
	mockState.tombstones = [];
	mockState.auditEvents = [];
	mockState.clickhouseCallsInsideTx = 0;
	mockState.claims.clear();
	mockState.released = [];
	mockPool.maxHeld = 0;
	mockPool.maxTxHeld = 0;
	mockPool.waited = 0;
	jest.mocked(consoleLog).mockClear();
});

afterEach(async () => {
	// Nothing may run, or log, after the test ends.
	await drainProvenanceQueue();
	resetProvenanceQueue();
	configureProvenanceQueue({ writer: null });
	registerProvenanceSink(null);
	delete process.env.PROVENANCE_ENABLED;
});

const storedRows = (tenant = TENANT) => mockState.inserts.filter((i) => i.tenant === tenant).flatMap((i) => i.rows);

describe("under production-like ingest", () => {
	it("returns ingest calls at once, holds one short transaction per append, keeps the pool free and the chain gapless", async () => {
		const CALLS = 200;
		// 200 concurrent ingest calls for one tenant, 5 records each.
		const batches = Array.from({ length: CALLS }, (_, c) => Array.from({ length: 5 }, (_, j) => sample(c * 5 + j + 1)));
		await Promise.all(batches.map((records) => deliverProvenance(TENANT, records)));
		// Every ingest call has returned before a single ClickHouse insert (200 ms each) has
		// finished, and before any chain head transaction has committed: none waited on provenance.
		expect(mockState.inserts).toHaveLength(0);
		expect(mockState.transactions).toHaveLength(0);
		expect(provenanceQueueStats().queued + provenanceQueueStats().inFlight).toBeGreaterThan(0);

		// While the ledger works, other requests' queries (the session lookup behind /login)
		// get a connection without waiting.
		await new Promise((resolve) => setTimeout(resolve, SLOW_INSERT_MS / 2));
		await Promise.all(Array.from({ length: 4 }, () => mockPrisma.sessionLookup()));
		expect(mockPool.waited).toBe(0);

		await drainProvenanceQueue();
		const rows = storedRows();
		expect(rows).toHaveLength(CALLS * 5);
		expect(provenanceQueueStats()).toMatchObject({ queued: 0, inFlight: 0, written: CALLS * 5, failed: 0, dropped: 0 });

		// Coalesced: a handful of appends, not one per call.
		const appends = mockState.transactions;
		expect(appends.length).toBeLessThan(10);
		for (const tx of appends) {
			// One short transaction: set timeouts, ensure the head, lock it, claim the records, move it. Nothing else.
			expect(tx.statements).toHaveLength(6);
			expect(tx.statements[0]).toMatch(/SET LOCAL lock_timeout = '2s'/);
			expect(tx.statements[1]).toMatch(/SET LOCAL statement_timeout = '2s'/);
			expect(tx.statements[3]).toMatch(/FOR UPDATE/);
			expect(tx.statements.filter((s) => /FOR UPDATE/.test(s))).toHaveLength(1);
			expect(tx.statements[4]).toMatch(/INSERT INTO "provenance_record_claim"/);
			expect(tx.statements[5]).toBe("UPDATE provenance_chain_head");
			// Never as long as one ClickHouse insert: none happens inside it.
			expect(tx.ms).toBeLessThan(SLOW_INSERT_MS);
			expect(tx.options).toEqual({ maxWait: 2_000, timeout: 5_000 });
		}
		// ClickHouse is never called with the head locked.
		expect(mockState.clickhouseCallsInsideTx).toBe(0);
		expect(mockState.inserts.every((i) => i.openTxDuringInsert === 0)).toBe(true);
		// Provenance never holds more than one connection for one tenant.
		expect(mockPool.maxTxHeld).toBe(1);
		expect(mockPool.maxHeld).toBeLessThan(POOL_SIZE + 1);

		const head = mockState.heads.get(TENANT)!;
		const result = verifyRows(rows, [], {}, { lastSeq: head.last_seq, lastChainHash: head.last_chain_hash, checkpointedSeq: BigInt(0) });
		expect(result).toMatchObject({ ok: true, checked: CALLS * 5, firstBrokenSeq: null, headMismatch: false });
		expect(rows.map((r) => Number(r.seq)).sort((a, b) => a - b)).toEqual(Array.from({ length: CALLS * 5 }, (_, i) => i + 1));
	});

	it("goes through the real writer too (pricing, tenant filter) without blocking", async () => {
		configureProvenanceQueue({ writer: writeProvenance });
		await deliverProvenance(TENANT, [sample(1), sample(2), sample(3, { tenantId: "cfg_other" })]);
		await drainProvenanceQueue();
		expect(storedRows().map((r) => r.seq).sort()).toEqual(["1", "2"]);
	});

	it("caps writes in flight per pod across tenants, and runs one per tenant at a time", async () => {
		let running = 0;
		let maxRunning = 0;
		const perTenant = new Map<string, number>();
		let maxPerTenant = 0;
		configureProvenanceQueue({
			concurrency: 4,
			writer: async (tenant, records) => {
				running += 1;
				perTenant.set(tenant, (perTenant.get(tenant) ?? 0) + 1);
				maxRunning = Math.max(maxRunning, running);
				maxPerTenant = Math.max(maxPerTenant, perTenant.get(tenant)!);
				try {
					return await quick(tenant, records);
				} finally {
					running -= 1;
					perTenant.set(tenant, perTenant.get(tenant)! - 1);
				}
			},
		});
		const tenants = Array.from({ length: 10 }, (_, i) => `cfg_load_${i}`);
		for (let round = 0; round < 3; round++) for (const t of tenants) await deliverProvenance(t, [sample(round + 1, { tenantId: t })]);
		await drainProvenanceQueue();
		expect(maxRunning).toBe(4);
		expect(maxPerTenant).toBe(1);
		expect(mockPool.maxTxHeld).toBeLessThanOrEqual(4);
		for (const t of tenants) expect(storedRows(t).map((r) => r.seq).sort()).toEqual(["1", "2", "3"]);
	});
});

describe("when two replicas get the same span at the same instant", () => {
	it("chains it exactly once, keeps the chain gapless, and keeps each reservation short", async () => {
		// Each replica runs its own queue, so nothing in-process serialises them: model that by
		// appending directly, concurrently, after both have checked ClickHouse (empty for both).
		const replicaA = [sample(1), sample(2), sample(3)];
		const replicaB = [sample(2), sample(3), sample(4)];
		const [a, b] = await Promise.all([quick(TENANT, replicaA), quick(TENANT, replicaB)]);
		expect(a.appended + b.appended).toBe(4);
		expect(a.duplicates + b.duplicates).toBe(2);
		const rows = storedRows();
		expect(rows.map((r) => r.record_id).sort()).toEqual([1, 2, 3, 4].map((i) => sample(i).recordId).sort());
		expect(rows.map((r) => Number(r.seq)).sort((x, y) => x - y)).toEqual([1, 2, 3, 4]);
		const head = mockState.heads.get(TENANT)!;
		expect(verifyRows(rows, [], {}, { lastSeq: head.last_seq, lastChainHash: head.last_chain_hash, checkpointedSeq: BigInt(0) })).toMatchObject({ ok: true, checked: 4 });
		// Each reservation stays one short PostgreSQL transaction: the claim is one more indexed insert in it.
		// (The global open-transaction counter cannot tell the two replicas apart, so it is not checked here.)
		for (const tx of mockState.transactions) {
			expect(tx.ms).toBeLessThan(SLOW_INSERT_MS);
			expect(tx.statements.every((sql) => /SET LOCAL|provenance_chain_head|provenance_record_claim/.test(sql))).toBe(true);
		}
	});

	it("drops a whole batch another replica already claimed without moving the head", async () => {
		const [a, b] = await Promise.all([quick(TENANT, [sample(1), sample(2)]), quick(TENANT, [sample(1), sample(2)])]);
		expect([a, b].map((r) => r.appended).sort()).toEqual([0, 2]);
		expect([a, b].find((r) => r.appended === 0)).toMatchObject({ duplicates: 2, lastSeq: null });
		expect(storedRows().map((r) => r.seq).sort()).toEqual(["1", "2"]);
		expect(mockState.heads.get(TENANT)!.last_seq).toBe(BigInt(2));
		// The losing reservation committed nothing but its lock and the conflicting claim.
		const loser = mockState.transactions.find((t) => !t.statements.includes("UPDATE provenance_chain_head"));
		expect(loser?.statements).toHaveLength(5);
	});
});

describe("when ClickHouse keeps failing", () => {
	it("tombstones the reserved seqs as write_failed, and verification reads them as lost on write, not tampering", async () => {
		await deliverProvenance(TENANT, [sample(1), sample(2)]);
		await drainProvenanceQueue();
		mockState.insertsFailing = true;
		await deliverProvenance(TENANT, [sample(3), sample(4), sample(5)]);
		await drainProvenanceQueue();
		mockState.insertsFailing = false;
		await deliverProvenance(TENANT, [sample(6)]);
		await drainProvenanceQueue();

		expect(mockState.tombstones.map((t) => [String(t.seq), t.reason])).toEqual([
			["3", "write_failed"],
			["4", "write_failed"],
			["5", "write_failed"],
		]);
		expect(mockState.auditEvents).toEqual([expect.objectContaining({ action: "provenance.write_failed", outcome: "failed", databaseConfigId: TENANT })]);
		// Tombstones carry hashes only.
		expect(Object.keys(mockState.tombstones[0]).sort()).toEqual(["auditEventId", "chainHash", "databaseConfigId", "prevChainHash", "reason", "recordHash", "seq"]);
		// The tombstoning transaction is short too, and outside any head lock.
		expect(mockState.clickhouseCallsInsideTx).toBe(0);

		const rows = storedRows();
		expect(rows.map((r) => r.seq).sort()).toEqual(["1", "2", "6"]);
		const tombstones: ChainTombstone[] = mockState.tombstones.map((t) => ({
			seq: String(t.seq),
			recordHash: String(t.recordHash),
			prevChainHash: String(t.prevChainHash),
			chainHash: String(t.chainHash),
			auditEventId: String(t.auditEventId),
			reason: String(t.reason),
			audited: true,
		}));
		const head = mockState.heads.get(TENANT)!;
		const result = verifyRows(rows, [], {}, { lastSeq: head.last_seq, lastChainHash: head.last_chain_hash, checkpointedSeq: BigInt(0) }, { tombstones });
		expect(result).toMatchObject({ ok: true, firstBrokenSeq: null, checked: 3 });
		expect(result.categories).toMatchObject({ ok: 3, writeFailed: 3, erased: 0, tampered: 0 });
		expect(provenanceQueueStats()).toMatchObject({ failed: 0, written: 6 });
		// The lost records' claims were released, outside any transaction, so a resend is chained again.
		expect(mockState.released.sort()).toEqual([3, 4, 5].map((i) => sample(i).recordId).sort());
		await deliverProvenance(TENANT, [sample(3)]);
		await drainProvenanceQueue();
		expect(storedRows().find((r) => r.record_id === sample(3).recordId)?.seq).toBe("7");
	});
});

describe("when the queue is full", () => {
	it("drops the oldest records unchained, counts and logs them, and the chain stays gapless", async () => {
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		let first = true;
		configureProvenanceQueue({
			maxQueued: 10,
			writer: async (tenant, records) => {
				if (first) {
					first = false;
					await gate;
				}
				return quick(tenant, records);
			},
		});
		// The first call starts a write that blocks; the next 30 records queue behind it, 10 fit.
		await deliverProvenance(TENANT, [sample(1)]);
		for (let i = 2; i <= 31; i++) await deliverProvenance(TENANT, [sample(i)]);
		expect(provenanceQueueStats()).toMatchObject({ queued: 10, dropped: 20, inFlight: 1 });
		expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining("activity provenance queue full: dropped"));
		release();
		await drainProvenanceQueue();
		const rows = storedRows();
		// The first record and the newest ten; the oldest twenty never got a seq.
		expect(rows.map((r) => Number(r.seq)).sort((a, b) => a - b)).toEqual(Array.from({ length: 11 }, (_, i) => i + 1));
		expect(new Set(rows.map((r) => r.record_id))).toEqual(new Set([1, ...Array.from({ length: 10 }, (_, i) => 22 + i)].map((i) => sample(i).recordId)));
		const head = mockState.heads.get(TENANT)!;
		expect(verifyRows(rows, [], {}, { lastSeq: head.last_seq, lastChainHash: head.last_chain_hash, checkpointedSeq: BigInt(0) }).ok).toBe(true);
	});

	it("counts a write that fails before any seq is reserved, without breaking later appends", async () => {
		configureProvenanceQueue({
			writer: async (tenant, records) => {
				if (records.some((r) => r.recordId === sample(1).recordId)) throw new Error("ClickHouse unreachable");
				return quick(tenant, records);
			},
		});
		await deliverProvenance(TENANT, [sample(1)]);
		await drainProvenanceQueue();
		await deliverProvenance(TENANT, [sample(2)]);
		await drainProvenanceQueue();
		expect(provenanceQueueStats()).toMatchObject({ failed: 1, written: 1 });
		expect(storedRows().map((r) => r.seq)).toEqual(["1"]);
	});
});
