jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
}));

import { intelligenceDataCollector } from "@/lib/platform/common";
import {
	getCollectorActivity,
	getUsageOverTime,
	getVisibilityBreakdown,
	getVisibilityOptions,
	getVisibilitySummary,
	parseWindow,
} from "@/lib/platform/collector/queries";

const collector = intelligenceDataCollector as jest.Mock;

beforeEach(() => jest.clearAllMocks());

describe("parseWindow", () => {
	it("defaults to the last seven days", () => {
		const [err, window] = parseWindow({});
		expect(err).toBeNull();
		const days = (window!.end.getTime() - window!.start.getTime()) / 86400000;
		expect(Math.round(days)).toBe(7);
	});

	it("accepts the dashboard's filter shape", () => {
		const [err, window] = parseWindow({
			timeLimit: { start: "2026-09-01T00:00:00.000Z", end: "2026-09-08T00:00:00.000Z" },
		});
		expect(err).toBeNull();
		expect(window!.start.toISOString()).toBe("2026-09-01T00:00:00.000Z");
	});

	it("rejects a backwards or absurd range", () => {
		expect(parseWindow({ timeLimit: { start: "2026-09-08", end: "2026-09-01" } })[0]).toEqual(
			expect.any(String)
		);
		expect(parseWindow({ timeLimit: { start: "2000-01-01", end: "2026-09-01" } })[0]).toEqual(
			expect.any(String)
		);
	});

	it("ignores unparseable dates rather than putting them in a query", () => {
		const [err, window] = parseWindow({ timeLimit: { start: "'; DROP TABLE x --", end: "" } });
		expect(err).toBeNull();
		expect(window!.start.getTime()).toBeLessThan(window!.end.getTime());
	});
});

describe("getVisibilitySummary", () => {
	it("reads the window and the period before it, and returns numbers", async () => {
		collector.mockResolvedValue({
			data: [{ cur_responses: "12", prev_responses: "8", cur_output_tokens: "500", cur_machines: "2" }],
			err: null,
		});

		const summary = await getVisibilitySummary(
			{ start: new Date("2026-09-08T00:00:00Z"), end: new Date("2026-09-15T00:00:00Z") },
			"db-1"
		);

		expect(summary.responses).toBe(12);
		expect(summary.previous_responses).toBe(8);
		expect(summary.machines).toBe(2);
		// Absent aggregates read as zero, never NaN.
		expect(summary.lines_added).toBe(0);

		const queries = collector.mock.calls.map(([params]) => params.query);
		expect(queries.some((q: string) => q.includes("shield360_collector_usage FINAL"))).toBe(true);
		// An alias that repeats the column it reads makes ClickHouse reject the
		// query as an aggregate inside an aggregate.
		for (const query of queries) {
			for (const [, fn, column, alias] of query.matchAll(
				/(sumIf|countIf|uniqExactIf)\((\w+),[^)]*\)[^A]*AS (\w+)/g
			)) {
				expect(alias).not.toBe(column);
				expect(`${fn}:${alias}`).not.toContain(`:${column}`);
			}
		}
		// The previous period is one window earlier.
		expect(queries[0]).toContain("2026-09-01 00:00:00");
		expect(queries[0]).toContain("2026-09-15 00:00:00");
	});

	it("surfaces a query failure instead of reporting zeros", async () => {
		collector.mockResolvedValue({ data: null, err: "UNKNOWN_TABLE" });
		await expect(
			getVisibilitySummary(
				{ start: new Date("2026-09-08Z"), end: new Date("2026-09-09Z") },
				"db-1"
			)
		).rejects.toThrow(/UNKNOWN_TABLE/);
	});
});

describe("getUsageOverTime", () => {
	it("pivots rows into one column per tool, filling gaps with zero", async () => {
		collector.mockResolvedValue({
			data: [
				{ bucket: "09/14 10:00", tool: "claude-code", responses: "5" },
				{ bucket: "09/14 11:00", tool: "claude-code", responses: "2" },
				{ bucket: "09/14 11:00", tool: "codex", responses: "3" },
			],
			err: null,
		});

		const result = await getUsageOverTime(
			{ start: new Date("2026-09-14T10:00:00Z"), end: new Date("2026-09-14T12:00:00Z") },
			"db-1"
		);

		expect(result.tools.sort()).toEqual(["claude-code", "codex"]);
		expect(result.series).toEqual([
			{ bucket: "09/14 10:00", "claude-code": 5, codex: 0 },
			{ bucket: "09/14 11:00", "claude-code": 2, codex: 3 },
		]);
	});

	it("buckets by hour for short ranges and by day for long ones", async () => {
		collector.mockResolvedValue({ data: [], err: null });
		await getUsageOverTime(
			{ start: new Date("2026-09-14T00:00:00Z"), end: new Date("2026-09-15T00:00:00Z") },
			"db-1"
		);
		expect(collector.mock.calls[0][0].query).toContain("INTERVAL 1 hour");

		collector.mockClear();
		await getUsageOverTime(
			{ start: new Date("2026-08-01T00:00:00Z"), end: new Date("2026-09-15T00:00:00Z") },
			"db-1"
		);
		expect(collector.mock.calls[0][0].query).toContain("INTERVAL 1 day");
	});
});

describe("tenant isolation", () => {
	const window = {
		start: new Date("2026-09-08T00:00:00Z"),
		end: new Date("2026-09-15T00:00:00Z"),
	};

	// Every read of these tables has to name its tenant. The tables are shared
	// between customers, so a query that does not is not a narrower answer —
	// it is everyone's data.
	const readers: [string, (tenantId: string) => Promise<unknown>][] = [
		["getVisibilitySummary", (t) => getVisibilitySummary(window, t)],
		["getUsageOverTime", (t) => getUsageOverTime(window, t)],
		["getVisibilityBreakdown", (t) => getVisibilityBreakdown(window, t)],
		["getCollectorActivity", (t) => getCollectorActivity(window, t)],
	];

	it.each(readers)("%s filters every query by the tenant", async (_name, run) => {
		collector.mockResolvedValue({ data: [], err: null });
		await run("db-1");

		expect(collector).toHaveBeenCalled();
		for (const [params, , dbConfigId] of collector.mock.calls) {
			expect(params.query).toContain("database_config_id = 'db-1'");
			// Reading through the tenant's own connection as well, so a
			// dedicated or on-premise ClickHouse is queried where it lives.
			expect(dbConfigId).toBe("db-1");
		}
	});

	it.each(readers)("%s refuses to run without a tenant", async (_name, run) => {
		collector.mockResolvedValue({ data: [], err: null });
		await expect(run("")).rejects.toThrow(/tenant/i);
		expect(collector).not.toHaveBeenCalled();
	});

	// An id is never escaped into a query, it is refused, so no caller-shaped
	// value can reach the database even if one were passed in.
	it.each(["db-1' OR '1'='1", "db 1", "../../etc", "x".repeat(65)])(
		"refuses the malformed tenant %s",
		async (tenantId) => {
			await expect(getVisibilitySummary(window, tenantId)).rejects.toThrow(/tenant/i);
			expect(collector).not.toHaveBeenCalled();
		}
	);
});

describe("narrowing to a person or computer", () => {
	const window = { start: new Date("2026-09-08T00:00:00Z"), end: new Date("2026-09-15T00:00:00Z") };

	it("applies to every overview query, beside the tenant", async () => {
		collector.mockResolvedValue({ data: [], err: null });
		const subject = { userName: "alice", hostName: "mbp-7" };
		await getVisibilitySummary(window, "db-1", subject);
		await getUsageOverTime(window, "db-1", subject);
		await getVisibilityBreakdown(window, "db-1", subject);
		expect(collector.mock.calls.length).toBeGreaterThan(0);
		for (const [{ query }] of collector.mock.calls) {
			expect(query).toContain("database_config_id = 'db-1'");
			expect(query).toContain("user_name = 'alice'");
			expect(query).toContain("host_name = 'mbp-7'");
		}
	});

	it("lists the people and computers to choose from", async () => {
		collector.mockResolvedValue({
			data: [
				{ user_name: "bob", host_name: "mbp-7" },
				{ user_name: "alice", host_name: "mbp-7" },
				{ user_name: "alice", host_name: "desk-2" },
				{ user_name: "", host_name: "build-1" },
			],
			err: null,
		});
		const options = await getVisibilityOptions(window, "db-1");
		expect(options.people).toEqual(["alice", "bob"]);
		expect(options.machines).toEqual(["build-1", "desk-2", "mbp-7"]);
		expect(options.pairs).toHaveLength(4);
		// Every branch of the union carries the tenant.
		const { query } = collector.mock.calls[0][0];
		expect(query.split("database_config_id = 'db-1'").length - 1).toBe(4);
	});
});
