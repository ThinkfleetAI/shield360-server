/**
 * @jest-environment node
 *
 * SHIELD: log retention applied to an environment's ClickHouse tables. Only
 * a table whose TTL differs is altered, so applying twice runs nothing;
 * lowering works the same way; a table not there yet is skipped; a failure
 * is reported, never thrown. The EU AI Act check reads the new period at once.
 */

// A tenant database: each table's DDL, changed by the ALTERs the code runs.
const tables = new Map<string, string>();
const execs: Array<{ query: string; id?: string }> = [];
let failExec: RegExp | null = null;
let failRead = false;

const ddl = (column: string, hours: number) => `MergeTree PARTITION BY toDate(x) ORDER BY x TTL ${column} + toIntervalHour(${hours}) SETTINGS index_granularity = 8192, ttl_only_drop_parts = 1`;

function reader({ query }: { query: string }) {
	if (failRead) return { err: "connection refused" };
	if (!/FROM system\.tables/.test(query)) return { data: [] };
	const names = Array.from(query.matchAll(/'([a-z_]+)'/g)).map((m) => m[1]);
	return { data: names.filter((n) => tables.has(n)).map((name) => ({ name, engine_full: tables.get(name) })) };
}

jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(async (params: { query: string }) => reader(params)),
	dataCollector: jest.fn(async ({ query }: { query: string }, _type: string, id?: string) => {
		execs.push({ query, id });
		if (failExec && failExec.test(query)) return { err: "not allowed" };
		const m = /^ALTER TABLE (\S+) MODIFY TTL (.+) \+ toIntervalHour\((\d+)\)$/.exec(query);
		if (m) tables.set(m[1], ddl(m[2], Number(m[3])));
		return { data: [] };
	}),
}));
jest.mock("@/lib/platform/retention/store", () => ({ configuredLogRetention: jest.fn(), planRetentionHoursFor: jest.fn(async () => null) }));

import { applyLogRetention, reconcileLogRetention } from "@/lib/platform/retention/log-retention-apply";
import { __clearRawRetentionCache, rawRetentionMs } from "@/lib/platform/otlp/retention";
import { configuredLogRetention, planRetentionHoursFor } from "@/lib/platform/retention/store";
import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { retentionDays } from "@/lib/platform/governance/eu-ai-act/evidence";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

function freshDatabase(hours = 730) {
	tables.clear();
	tables.set("otel_traces", ddl("toDateTime(Timestamp)", hours));
	tables.set("otel_traces_trace_id_ts", ddl("toDateTime(Start)", hours));
	tables.set("otel_logs", ddl("TimestampTime", hours));
	tables.set("otel_metrics_sum", ddl("toDateTime(TimeUnix)", hours));
}

beforeEach(() => {
	freshDatabase();
	execs.length = 0;
	failExec = null;
	failRead = false;
	__clearRawRetentionCache();
	jest.mocked(configuredLogRetention).mockReset();
});

describe("applyLogRetention", () => {
	// SHIELD: plans — an organization held to its plan (SaaS, created since the cutoff) never keeps more.
	it("never keeps more than the plan, whatever was asked", async () => {
		jest.mocked(planRetentionHoursFor).mockResolvedValueOnce(168);
		const outcome = await applyLogRetention("cfg_new", 4392);
		expect(outcome.hours).toBe(168);
		expect(execs.map((e) => e.query)).toContain("ALTER TABLE otel_traces MODIFY TTL toDateTime(Timestamp) + toIntervalHour(168)");
	});

	it("applies what was asked when the plan does not limit it, or cannot be read", async () => {
		jest.mocked(planRetentionHoursFor).mockRejectedValueOnce(new Error("db down"));
		expect((await applyLogRetention("cfg_a", 4392)).hours).toBe(4392);
	});

	it("raises the trace, trace index and log tables, and leaves metrics alone", async () => {
		const outcome = await applyLogRetention("cfg_a", 4392);
		expect(outcome.ok).toBe(true);
		expect(execs.map((e) => e.query)).toEqual([
			"ALTER TABLE otel_traces MODIFY TTL toDateTime(Timestamp) + toIntervalHour(4392)",
			"ALTER TABLE otel_traces_trace_id_ts MODIFY TTL toDateTime(Start) + toIntervalHour(4392)",
			"ALTER TABLE otel_logs MODIFY TTL TimestampTime + toIntervalHour(4392)",
		]);
		expect(execs.every((e) => e.id === "cfg_a")).toBe(true);
		expect(outcome.tables).toEqual([
			{ table: "otel_traces", status: "applied", beforeHours: 730, afterHours: 4392 },
			{ table: "otel_traces_trace_id_ts", status: "applied", beforeHours: 730, afterHours: 4392 },
			{ table: "otel_logs", status: "applied", beforeHours: 730, afterHours: 4392 },
		]);
		expect(tables.get("otel_metrics_sum")).toContain("toIntervalHour(730)");
	});

	it("is idempotent: applying the same period again runs nothing", async () => {
		await applyLogRetention("cfg_a", 4392);
		execs.length = 0;
		const again = await applyLogRetention("cfg_a", 4392);
		expect(execs).toHaveLength(0);
		expect(again.tables.map((t) => t.status)).toEqual(["unchanged", "unchanged", "unchanged"]);
	});

	it("lowers the period again", async () => {
		freshDatabase(4392);
		const outcome = await applyLogRetention("cfg_a", 730);
		expect(outcome.ok).toBe(true);
		expect(execs.map((e) => e.query)).toEqual([
			"ALTER TABLE otel_traces MODIFY TTL toDateTime(Timestamp) + toIntervalHour(730)",
			"ALTER TABLE otel_traces_trace_id_ts MODIFY TTL toDateTime(Start) + toIntervalHour(730)",
			"ALTER TABLE otel_logs MODIFY TTL TimestampTime + toIntervalHour(730)",
		]);
	});

	it("skips a table that is not there yet", async () => {
		tables.delete("otel_logs");
		const outcome = await applyLogRetention("cfg_a", 4392);
		expect(outcome.ok).toBe(true);
		expect(outcome.tables.find((t) => t.table === "otel_logs")?.status).toBe("missing");
		expect(execs).toHaveLength(2);
	});

	it("reports a table it could not alter and still tries the rest", async () => {
		failExec = /otel_traces_trace_id_ts/;
		const outcome = await applyLogRetention("cfg_a", 4392);
		expect(outcome.ok).toBe(false);
		expect(outcome.tables.map((t) => t.status)).toEqual(["applied", "failed", "applied"]);
	});

	it("never throws when the database cannot be read", async () => {
		failRead = true;
		const outcome = await applyLogRetention("cfg_a", 4392);
		expect(outcome.ok).toBe(false);
		expect(outcome.tables.every((t) => t.status === "failed")).toBe(true);
		expect(execs).toHaveLength(0);
	});
});

describe("the EU AI Act check after the preset", () => {
	const check = async (id: string) => {
		const kept = await rawRetentionMs(id);
		const limits = [kept.traces, kept.logs].filter((ms): ms is number => typeof ms === "number");
		const traceRetentionDays = retentionDays(limits.length ? Math.min(...limits) : null);
		return CHECKS["logs.retained_six_months"]({ ...goodEvidence(), retention: { sources: 3, activeHolds: 0, traceRetentionDays } });
	};

	it("is a gap on the default, met once the tables keep six months, and a gap again after lowering", async () => {
		const before = await check("cfg_a");
		expect(before.status).toBe("gap");
		expect(before.evidence[0].href).toBe("/settings/data-retention?preset=eu_ai_act_logs#log-retention");
		// Applying clears the cached TTL, so the next read sees it.
		await applyLogRetention("cfg_a", 183 * 24);
		const after = await check("cfg_a");
		expect(after.status).toBe("met");
		expect(after.counts.traceRetentionDays).toBe(183);
		await applyLogRetention("cfg_a", 730);
		expect((await check("cfg_a")).status).toBe("gap");
	});

	it("counts the shorter of the traces and the log events", async () => {
		await applyLogRetention("cfg_a", 183 * 24);
		tables.set("otel_logs", ddl("TimestampTime", 730));
		__clearRawRetentionCache();
		expect((await check("cfg_a")).status).toBe("gap");
	});
});

describe("reconcileLogRetention", () => {
	it("applies a period someone chose, and leaves an environment on the default alone", async () => {
		jest.mocked(configuredLogRetention).mockResolvedValueOnce({ explicit: true, hours: 4392 });
		expect((await reconcileLogRetention("cfg_a"))?.ok).toBe(true);
		expect(execs).toHaveLength(3);
		execs.length = 0;
		jest.mocked(configuredLogRetention).mockResolvedValueOnce({ explicit: false, hours: 730 });
		expect(await reconcileLogRetention("cfg_a")).toBeNull();
		expect(execs).toHaveLength(0);
	});

	it("never throws", async () => {
		jest.mocked(configuredLogRetention).mockRejectedValueOnce(new Error("db down"));
		await expect(reconcileLogRetention("cfg_a")).resolves.toBeNull();
	});
});
