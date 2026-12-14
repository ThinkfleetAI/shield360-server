// SHIELD: spam filters — tenant isolation of every write, the rule cap, the
// compiled-rules cache ingest reads, and the hourly counters.

jest.mock("@/lib/prisma", () => {
	const m = {
		spamFilterRule: { findMany: jest.fn(), count: jest.fn(), findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn(), deleteMany: jest.fn() },
		spamFilterRuleHour: { findMany: jest.fn(), deleteMany: jest.fn() },
		$executeRaw: jest.fn(),
		$transaction: jest.fn(),
	};
	m.$transaction.mockImplementation((work: (tx: unknown) => unknown) => work(m));
	return { __esModule: true, default: m };
});

import prisma from "@/lib/prisma";
import { emptyRuleCounts } from "@/lib/platform/spam-filters/engine";
import {
	createSpamFilter,
	deleteSpamFilter,
	flushSpamFilterCounts,
	listSpamFilters,
	recordSpamFilterCounts,
	resetSpamFilterCaches,
	spamFiltersFor,
	SpamFilterError,
	updateSpamFilter,
} from "@/lib/platform/spam-filters/store";
import { SPAM_FILTER_LIMITS, type SpamFilterRuleInput } from "@/lib/platform/spam-filters/model";

const db = prisma as unknown as { spamFilterRule: Record<string, jest.Mock>; spamFilterRuleHour: Record<string, jest.Mock>; $executeRaw: jest.Mock };
const scope = { organisationId: "o1", projectId: "p1", databaseConfigId: "db1", userId: "u1" };
const input: SpamFilterRuleInput = { name: "h", signal: "spans", conditions: [{ field: "http.route", op: "equals", value: "/healthz" }], action: "drop", keepErrors: true, mode: "monitor", enabled: true };
const row = { id: "rule00001", position: 0, name: "h", signal: "spans", conditions: input.conditions, action: "drop", keepPercent: null, keepErrors: true, mode: "enforce", enabled: true, createdAt: new Date(0), updatedAt: new Date(0), updatedByUserId: "u1" };

beforeEach(() => {
	jest.clearAllMocks();
	resetSpamFilterCaches();
});

it("updates and deletes only rules of the caller's environment", async () => {
	db.spamFilterRule.updateMany.mockResolvedValueOnce({ count: 0 });
	expect(await updateSpamFilter(scope, "rule00001", input)).toBe(false);
	expect(db.spamFilterRule.updateMany.mock.calls[0][0].where).toEqual({ id: "rule00001", databaseConfigId: "db1" });
	db.spamFilterRule.deleteMany.mockResolvedValueOnce({ count: 1 });
	expect(await deleteSpamFilter(scope, "rule00001")).toBe(true);
	expect(db.spamFilterRule.deleteMany.mock.calls[0][0].where).toEqual({ id: "rule00001", databaseConfigId: "db1" });
});

it("creates in the caller's environment at the end of the list, and refuses past the cap", async () => {
	db.spamFilterRule.count.mockResolvedValueOnce(2);
	db.spamFilterRule.findFirst.mockResolvedValueOnce({ position: 4 });
	db.spamFilterRule.create.mockResolvedValueOnce({ id: "new000001" });
	await createSpamFilter(scope, input, "too many");
	const data = db.spamFilterRule.create.mock.calls[0][0].data;
	expect(data).toMatchObject({ databaseConfigId: "db1", organisationId: "o1", projectId: "p1", position: 5, mode: "monitor", createdByUserId: "u1" });
	db.spamFilterRule.count.mockResolvedValueOnce(SPAM_FILTER_LIMITS.rules);
	await expect(createSpamFilter(scope, input, "too many")).rejects.toBeInstanceOf(SpamFilterError);
});

it("compiles the environment's enabled rules once per cache window, and keeps the last good set on a read failure", async () => {
	db.spamFilterRule.findMany.mockResolvedValueOnce([row]);
	const first = await spamFiltersFor("db1", 1_000);
	expect(first?.bySignal.spans.map((r) => r.id)).toEqual(["rule00001"]);
	expect(db.spamFilterRule.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "db1", enabled: true });
	await spamFiltersFor("db1", 2_000);
	expect(db.spamFilterRule.findMany).toHaveBeenCalledTimes(1);
	db.spamFilterRule.findMany.mockRejectedValueOnce(new Error("down"));
	expect((await spamFiltersFor("db1", 100_000))?.bySignal.spans).toHaveLength(1);
	// Another environment has its own rules.
	db.spamFilterRule.findMany.mockResolvedValueOnce([]);
	expect(await spamFiltersFor("db2", 100_000)).toBeNull();
});

it("adds counts up per rule and hour and writes each as one upsert scoped to the environment", async () => {
	const hour = Date.UTC(2026, 10, 9, 10);
	const c = { ...emptyRuleCounts(), matched: 3, dropped: 2, bytes: 500, droppedDurationMs: 7.4 };
	recordSpamFilterCounts("db1", new Map([["rule00001", c]]), hour + 1_000);
	recordSpamFilterCounts("db1", new Map([["rule00001", c]]), hour + 2_000);
	await flushSpamFilterCounts("db1", hour + 3_000);
	// The first record flushed at once (nothing written before); the second was added in memory.
	const calls = db.$executeRaw.mock.calls;
	expect(calls.length).toBeGreaterThanOrEqual(1);
	const values = calls.flatMap((call: unknown[]) => call.slice(1));
	expect(values).toContain("rule00001");
	expect(values).toContain("db1");
	expect(values.some((v: unknown) => v instanceof Date && v.getTime() === hour)).toBe(true);
	const total = calls.reduce((n: number, call: unknown[]) => n + Number(call[5]), 0);
	expect(total).toBe(6);
	// The statement only adds to a rule of this environment.
	expect(String((calls[0][0] as string[]).join("?"))).toContain('"database_config_id" =');
});

it("lists 24 hourly points per rule with kept against dropped", async () => {
	const now = Date.UTC(2026, 10, 9, 10, 30);
	db.spamFilterRule.findMany.mockResolvedValueOnce([row]);
	db.spamFilterRuleHour.findMany.mockResolvedValueOnce([
		{ ruleId: "rule00001", hour: new Date(Date.UTC(2026, 10, 9, 10)), matched: BigInt(10), dropped: BigInt(8), wouldDrop: BigInt(0), sampledKept: BigInt(0), guarded: BigInt(2), bytes: BigInt(4096), droppedErrors: BigInt(0), droppedDurationMs: BigInt(40) },
	]);
	const list = await listSpamFilters("db1", now);
	expect(db.spamFilterRuleHour.findMany.mock.calls[0][0].where.databaseConfigId).toBe("db1");
	const r = list.rules[0];
	expect(r.series).toHaveLength(24);
	expect(r.series[23]).toMatchObject({ matched: 10, dropped: 8, kept: 2 });
	expect(r.totals).toMatchObject({ matched: 10, dropped: 8, bytes: 4096 });
});
