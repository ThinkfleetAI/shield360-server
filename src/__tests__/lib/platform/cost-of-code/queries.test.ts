jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async () => ({ table: "`tenant_db`.`otel_traces`", where: "1 = 1" })),
	queryScopedTracesSql: jest.fn(),
}));
jest.mock("@/lib/platform/collector/pricing", () => {
	const actual = jest.requireActual("@/lib/platform/collector/pricing");
	return { ...actual, loadModelPrices: jest.fn() };
});
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));

import { connectorDataCollector } from "@/lib/platform/common";
import { loadModelPrices } from "@/lib/platform/collector/pricing";
import { clampWindow, costOfCode, MAX_WINDOW_DAYS, queryParams, toCodePath, toVersionRow } from "@/lib/platform/cost-of-code/queries";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";

const query = queryScopedTracesSql as jest.Mock;
const prices = loadModelPrices as jest.Mock;

const NOW = new Date("2026-10-10T12:00:00Z");
const WINDOW = { start: new Date("2026-10-03T12:00:00Z"), end: new Date("2026-10-10T12:00:00Z") };

const pathRow = {
	service: "shop-api",
	entry: "POST /checkout",
	entry_kind: "route",
	operation: "chat",
	code_function: "",
	code_file: "",
	model: "gpt-4o",
	provider: "openai",
	calls: "100",
	traces: "50",
	cost: 7,
	example_trace_id: "t1",
	example_span_id: "s1",
};

const SHA_NEW = "b".repeat(40);
const SHA_OLD = "a".repeat(40);
const versionRows = [
	{ service: "shop-api", version: "1.5.0", revision: SHA_NEW, repository: "https://github.com/acme/shop", ref_name: "main", calls: "300", requests: "100", cost: 6, input_tokens: "30000", output_tokens: "3000", errors: "0", first_seen_ms: String(Date.parse("2026-10-08T12:00:00Z")), last_seen_ms: String(Date.parse("2026-10-10T12:00:00Z")), example_trace_id: "t2", example_span_id: "s2" },
	{ service: "shop-api", version: "1.4.2", revision: SHA_OLD, repository: "https://github.com/acme/shop", ref_name: "main", calls: "100", requests: "100", cost: 4, input_tokens: "20000", output_tokens: "2000", errors: "0", first_seen_ms: String(Date.parse("2026-10-03T12:00:00Z")), last_seen_ms: String(Date.parse("2026-10-08T12:00:00Z")), example_trace_id: "", example_span_id: "" },
];

function answer(sql: string) {
	if (sql.includes("AS total_cost")) return { err: null, data: [{ total_calls: "120", total_cost: 10, priced_calls: "120", cost_with_code: 2.5, cost_with_version: 5, cost_with_revision: 5, cost_with_repository: 4, cost_with_file: 2, services: "2" }] };
	if (sql.includes("AS first_seen_ms")) return { err: null, data: versionRows };
	if (sql.includes("AS max_attempts")) return { err: null, data: [] };
	if (sql.includes("AS wasted_cost")) return { err: null, data: [{ service: "shop-api", operation: "chat", model: "gpt-4o", provider: "openai", groups: "40", calls: "100", extra_calls: "60", cost: 5, wasted_cost: 3, content_matched_groups: "0", example_trace_ids: ["t1"], example_span_ids: ["s1"] }] };
	return { err: null, data: [pathRow, { ...pathRow, entry: "", entry_kind: "self", cost: 3, example_trace_id: "", example_span_id: "" }] };
}

beforeEach(() => {
	query.mockReset();
	prices.mockReset();
	query.mockImplementation(async (sql: string) => answer(sql));
	prices.mockResolvedValue([]);
});

describe("clampWindow", () => {
	it("keeps a window the traces still cover", () => {
		expect(clampWindow(WINDOW, NOW)).toEqual({ ...WINDOW, clamped: false });
	});
	it("shortens a window longer than trace retention, and one ending in the future", () => {
		const out = clampWindow({ start: new Date("2026-06-01T00:00:00Z"), end: new Date("2027-01-01T00:00:00Z") }, NOW);
		expect(out.clamped).toBe(true);
		expect(out.end).toEqual(NOW);
		expect((out.end.getTime() - out.start.getTime()) / 86_400_000).toBe(MAX_WINDOW_DAYS);
	});
});

describe("queryParams", () => {
	it("passes the window, its midpoint and the service as bound values", () => {
		expect(queryParams(WINDOW, "svc")).toEqual({
			start: "2026-10-03T12:00:00.000Z",
			end: "2026-10-10T12:00:00.000Z",
			mid: "2026-10-07T00:00:00.000Z",
			service: "svc",
		});
	});
});

describe("toCodePath", () => {
	it("coerces ClickHouse's strings and nulls, and drops an unknown entry kind", () => {
		const p = toCodePath({ ...pathRow, entry_kind: "weird", input_avg_first: null, example_span_id: "" });
		expect(p).toMatchObject({ calls: 100, traces: 50, cost: 7, entryKind: "unknown", inputAvgFirst: 0, example: null });
	});
});

describe("repository URLs on read", () => {
	it("drops credentials, query and fragment from stored values", () => {
		const raw = "https://x-access-token:ghp_secret@github.com/acme/api.git?token=abc#frag";
		expect(toCodePath({ ...pathRow, repository: raw }).repository).toBe("https://github.com/acme/api.git");
		expect(toVersionRow({ service: "api", repository: raw }).repository).toBe("https://github.com/acme/api.git");
		expect(toVersionRow({ service: "api", repository: "https://github.com/acme/api" }).repository).toBe("https://github.com/acme/api");
	});
});

describe("costOfCode", () => {
	it("reads the caller's own database with bound parameters only", async () => {
		await costOfCode("cfg-1", WINDOW, { service: "shop-api'; DROP TABLE x --", now: NOW });
		expect(traceReadScope).toHaveBeenCalledWith("cfg-1");
		expect(query).toHaveBeenCalledTimes(5);
		for (const [sql, , tenant, options] of query.mock.calls) {
			expect(tenant).toBe("cfg-1");
			expect(sql).toContain("`tenant_db`.`otel_traces`");
			expect(sql).not.toContain("DROP TABLE");
			expect(options.query_params).toEqual(expect.objectContaining({ service: "shop-api'; DROP TABLE x --" }));
			expect(options.clickhouse_settings.max_execution_time).toBeGreaterThan(0);
		}
		expect(prices).toHaveBeenCalledWith("cfg-1");
	});

	it("reports totals, coverage and findings", async () => {
		const report = await costOfCode("cfg-1", WINDOW, { now: NOW });
		expect(report.totals).toMatchObject({ cost: 10, calls: 120, services: 2 });
		// Listed cost is 7 (route) + 3 (no request); code and version shares come from the totals.
		expect(report.totals.coverage).toEqual({ entry: 0.7, route: 0.7, code: 0.25, version: 0.5, revision: 0.5, repository: 0.4, file: 0.2 });
		expect(report.paths).toHaveLength(2);
		expect(report.paths[1].example).toBeNull();
		expect(report.findings.map((f) => f.detector)).toEqual(["redundant_calls"]);
		expect(report.savings.monthlyHigh).toBeGreaterThan(0);
		expect(report.pricesAvailable).toBe(false);
		expect(report.window).toMatchObject({ days: 7, clamped: false });
	});

	it("compares builds per service and keeps AI-code data out without access", async () => {
		const report = await costOfCode("cfg-1", WINDOW, { now: NOW });
		expect(report.versions.map((v) => v.version)).toEqual(["1.5.0", "1.4.2"]);
		const [c] = report.comparisons;
		expect(c.latest.version).toBe("1.5.0");
		expect(c.latest.costPerRequest).toBeCloseTo(0.06);
		expect(c.previous?.costPerRequest).toBeCloseTo(0.04);
		expect(c.delta?.costPerRequestPct).toBeCloseTo(0.5);
		expect(c.release?.status).toBe("no_access");
		expect(report.authorship.status).toBe("no_access");
		expect(connectorDataCollector).not.toHaveBeenCalled();
	});

	it("attributes a release to the commits between its builds", async () => {
		const collector = connectorDataCollector as jest.Mock;
		collector.mockReset();
		collector.mockImplementation(async (params: { query: string; query_params: Record<string, unknown> }) => {
			if (params.query.includes("arrayExists")) {
				return { err: null, data: [
					{ repo_key: "github.com/acme/shop", commit_sha: SHA_NEW, committed_ms: "2000", added_lines: "10", agent_lines: "10" },
					{ repo_key: "github.com/acme/shop", commit_sha: SHA_OLD, committed_ms: "1000", added_lines: "5", agent_lines: "0" },
				] };
			}
			if (params.query.includes("committed_at <=")) {
				return { err: null, data: [
					{ repo_key: "github.com/acme/shop", commit_sha: SHA_NEW, committed_ms: "2000", added_lines: "10", agent_lines: "10" },
					{ repo_key: "github.com/acme/shop", commit_sha: "c".repeat(40), committed_ms: "1500", added_lines: "30", agent_lines: "0" },
				] };
			}
			return { err: null, data: [] };
		});
		const signal = new AbortController().signal;
		const report = await costOfCode("cfg-1", WINDOW, { now: NOW, canReadAiCode: true, repoKeys: ["github.com/acme/shop"], signal });
		const release = report.comparisons[0].release!;
		expect(release.status).toBe("attributed");
		expect(release.commits.map((x) => x.sha)).toEqual([SHA_NEW, "c".repeat(40)]);
		expect(release.agentShare).toBeCloseTo(10 / 40);
		for (const [params, kind, tenant] of collector.mock.calls) {
			expect(kind).toBe("query");
			expect(tenant).toBe("cfg-1");
			expect(params.query).toContain("= 'cfg-1'");
			expect(params.query).not.toContain(SHA_NEW);
			// The ledger reads get the same limits as the trace reads.
			expect(params.clickhouse_settings).toEqual(expect.objectContaining({ readonly: "1", max_threads: 4, max_memory_usage: "2000000000" }));
			expect(params.abort_signal).toBe(signal);
		}
		collector.mockReset();
	});

	it("keeps the cost report when the ledger cannot be read", async () => {
		const collector = connectorDataCollector as jest.Mock;
		collector.mockReset();
		collector.mockRejectedValue(new Error("down"));
		const report = await costOfCode("cfg-1", WINDOW, { now: NOW, canReadAiCode: true, repoKeys: ["github.com/acme/shop"] });
		expect(report.authorship.status).toBe("unavailable");
		expect(report.comparisons).toHaveLength(1);
		collector.mockReset();
	});

	it("bounds each statement with the widget limits and a thread cap, and passes the request's signal", async () => {
		const signal = new AbortController().signal;
		await costOfCode("cfg-1", WINDOW, { now: NOW, signal });
		for (const [, , , options] of query.mock.calls) {
			expect(options.clickhouse_settings).toEqual(
				expect.objectContaining({ readonly: "1", max_memory_usage: "2000000000", max_threads: 4, read_overflow_mode: "throw", cancel_http_readonly_queries_on_client_close: 1 })
			);
			expect(options.abort_signal).toBe(signal);
		}
	});

	it("runs at most two statements at a time", async () => {
		let inFlight = 0;
		let peak = 0;
		query.mockImplementation(async (sql: string) => {
			inFlight += 1;
			peak = Math.max(peak, inFlight);
			await new Promise((resolve) => setTimeout(resolve, 5));
			inFlight -= 1;
			return answer(sql);
		});
		await costOfCode("cfg-1", WINDOW, { now: NOW });
		expect(query).toHaveBeenCalledTimes(5);
		expect(peak).toBe(2);
	});

	it("starts no further statement once the request is aborted", async () => {
		const controller = new AbortController();
		query.mockImplementation(async (sql: string) => {
			controller.abort();
			return answer(sql);
		});
		await expect(costOfCode("cfg-1", WINDOW, { now: NOW, signal: controller.signal })).rejects.toThrow();
		expect(query.mock.calls.length).toBeLessThanOrEqual(2);
	});

	it("carries on without a price table", async () => {
		prices.mockRejectedValue(new Error("no table"));
		await expect(costOfCode("cfg-1", WINDOW, { now: NOW })).resolves.toMatchObject({ pricesAvailable: false });
	});

	it("fails loudly when a query fails, so the route can answer", async () => {
		query.mockImplementation(async () => ({ err: "Code: 241. Memory limit exceeded", data: [] }));
		await expect(costOfCode("cfg-1", WINDOW, { now: NOW })).rejects.toThrow("Memory limit");
	});
});
