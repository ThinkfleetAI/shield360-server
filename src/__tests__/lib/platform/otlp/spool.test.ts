/**
 * @jest-environment node
 *
 * SHIELD: durable ingest — the spool keeps what ClickHouse did not take in
 * time and the drainer writes it later, once, with backoff.
 */
type Row = { id: string; databaseConfigId: string; signal: string; tableName: string; dedupToken: string; rows: Buffer; rowCount: number; byteSize: number; attempts: number; lastError: string | null; nextAttemptAt: Date; createdAt: Date };
const store: Row[] = [];
let seq = 0;
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		ingestSpool: {
			aggregate: jest.fn(async () => ({ _sum: { byteSize: store.reduce((n, r) => n + r.byteSize, 0) } })),
			createMany: jest.fn(async ({ data }: { data: Omit<Row, "id" | "attempts" | "lastError" | "nextAttemptAt" | "createdAt">[] }) => {
				for (const d of data) store.push({ ...d, id: `s${++seq}`, attempts: 0, lastError: null, nextAttemptAt: new Date(0), createdAt: new Date(seq) });
				return { count: data.length };
			}),
			findMany: jest.fn(async ({ where, take }: { where: { nextAttemptAt: { lte: Date } }; take: number }) =>
				store.filter((r) => r.nextAttemptAt <= where.nextAttemptAt.lte).sort((a, b) => +a.createdAt - +b.createdAt).slice(0, take)
			),
			delete: jest.fn(async ({ where }: { where: { id: string } }) => store.splice(store.findIndex((r) => r.id === where.id), 1)[0]),
			update: jest.fn(async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => Object.assign(store.find((r) => r.id === where.id)!, data)),
			count: jest.fn(async () => store.length),
		},
	},
}));
jest.mock("@/lib/scheduler/lease", () => ({ withLease: async (_n: string, _t: number, task: () => Promise<unknown>) => ({ ran: true, result: await task() }) }));

import { backoffMs, decodeRows, dedupToken, drainSpool, resetSpoolSizeCache, spoolTables, withinBudget } from "@/lib/platform/otlp/spool";

const DB = "cmudfibiz000l4820bq9mhs45";
const rows = [{ TraceId: "a", SpanName: "GET /" }];

beforeEach(() => {
	store.length = 0;
	resetSpoolSizeCache();
});

describe("ingest spool", () => {
	it("gives the same token for the same rows and a different one for others", () => {
		expect(dedupToken(DB, "otel_traces", rows)).toBe(dedupToken(DB, "otel_traces", [{ TraceId: "a", SpanName: "GET /" }]));
		expect(dedupToken(DB, "otel_traces", rows)).not.toBe(dedupToken(DB, "otel_logs", rows));
		expect(dedupToken(DB, "otel_traces", rows)).not.toBe(dedupToken("cmother0000000000000000000", "otel_traces", rows));
	});

	it("stops waiting at the budget without stopping the work", async () => {
		let finish!: (v: string) => void;
		const work = new Promise<string>((r) => (finish = r));
		expect(await withinBudget(work, 10)).toBe("timeout");
		finish("done");
		expect(await work).toBe("done");
		expect(await withinBudget(Promise.resolve("fast"), 1000)).toBe("fast");
	});

	it("keeps batches compressed with their tokens, and refuses an invalid tenant", async () => {
		expect(await spoolTables(DB, "traces", [{ table: "otel_traces", values: rows, token: "t1" }], "slow")).toBe(true);
		expect(store).toHaveLength(1);
		expect(store[0]).toMatchObject({ databaseConfigId: DB, tableName: "otel_traces", dedupToken: "t1", rowCount: 1 });
		expect(decodeRows(store[0].rows)).toEqual(rows);
		expect(await spoolTables("'; drop table x; --", "traces", [{ table: "otel_traces", values: rows, token: "t2" }], "slow")).toBe(false);
	});

	it("writes kept batches with their own token and deletes each once written", async () => {
		await spoolTables(DB, "traces", [{ table: "otel_traces", values: rows, token: "t1" }, { table: "otel_logs", values: rows, token: "t2" }], "slow");
		const insert = jest.fn(async () => ({}));
		const res = await drainSpool(insert, 5_000);
		expect(res).toMatchObject({ written: 2, failed: 0, rows: 2, remaining: 0 });
		expect(insert.mock.calls).toEqual([[DB, "otel_traces", rows, "t1"], [DB, "otel_logs", rows, "t2"]]);
	});

	it("keeps a batch ClickHouse refuses, backs it off, and writes it on a later run", async () => {
		await spoolTables(DB, "traces", [{ table: "otel_traces", values: rows, token: "t1" }], "slow");
		let now = 1_000_000;
		const failing = jest.fn(async () => ({ err: "TIMEOUT_EXCEEDED" }));
		expect(await drainSpool(failing, 5_000, () => now)).toMatchObject({ written: 0, failed: 1, remaining: 1 });
		expect(store[0]).toMatchObject({ attempts: 1, lastError: "TIMEOUT_EXCEEDED" });
		expect(+store[0].nextAttemptAt).toBe(now + backoffMs(1));
		// Not due yet: nothing is tried.
		expect(await drainSpool(failing, 5_000, () => now)).toMatchObject({ written: 0, failed: 0, remaining: 1 });
		now += backoffMs(1);
		const ok = jest.fn(async () => ({}));
		expect(await drainSpool(ok, 5_000, () => now)).toMatchObject({ written: 1, remaining: 0 });
	});

	it("backs off up to ten minutes", () => {
		expect(backoffMs(1)).toBe(10_000);
		expect(backoffMs(2)).toBe(20_000);
		expect(backoffMs(20)).toBe(600_000);
	});
});
