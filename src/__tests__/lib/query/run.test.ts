jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, key: string) => new Set(Array.from(grants)).has(key);
	return {
		allows,
		allowsOrganisationWide: (p: { permissions: Iterable<string>; organisationPermissions?: Iterable<string> }, key: string) => allows(p.organisationPermissions ?? p.permissions, key),
		currentPrincipal: jest.fn(),
	};
});
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));
const held = new Map<string, Set<string>>();
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => true,
	holdsModule: jest.fn(async (org: string, module: string) => held.get(org)?.has(module) ?? false),
}));

import { QueryError } from "@/lib/query/errors";
import { QUERY_LIMITS, resetRateLimits, takeRateToken } from "@/lib/query/limits";
import { parseQueryRequest, runQueries, type RunDeps } from "@/lib/query/run";
import type { BuiltSql } from "@/lib/query/sql";

const T0 = Date.UTC(2026, 10, 1, 0, 0, 0);
const MIN = 60_000;

const ENGINEERING = ["workspace.engineering", "metrics.read", "traces.read", "logs.read"];
const SECURITY = ["workspace.security", "compliance.dataprotection.view"];
const FINANCE = ["workspace.finance", "costs.read"];

function principal(org: string, permissions: string[]) {
	return { userId: `u-${org}`, organisationId: org, roleKey: "custom", permissions: new Set(permissions) };
}

type Row = Record<string, unknown>;
/** A bucket row: label columns l0.., bucket b, and its statistics. */
const row = (labels: unknown[], b: number, stats: Partial<Record<"sv" | "sd" | "c" | "mn" | "mx" | "lv" | "ld" | "ldt", number>>): Row => {
	const out: Row = { b: String(b), sv: 0, sd: stats.sv ?? 0, c: 1, mn: 0, mx: 0, lv: 0, ld: 0, ldt: 0, ...stats };
	labels.forEach((l, i) => (out[`l${i}`] = l));
	return out;
};

function deps(p: ReturnType<typeof principal>, fetch: (built: BuiltSql) => Row[], extra: Partial<RunDeps> = {}): RunDeps & { calls: BuiltSql[] } {
	const calls: BuiltSql[] = [];
	return {
		tenant: `cfg_${p.organisationId}`,
		principal: p,
		reveal: { person: false, address: false },
		salt: "salt",
		fetch: async (built) => {
			calls.push(built);
			return fetch(built);
		},
		otelCatalog: jest.fn(async () => [
			{ name: "http.server.active_requests", type: "gauge" as const, monotonic: false },
			{ name: "http.server.requests", type: "sum" as const, monotonic: true },
		]),
		calls,
		...extra,
	};
}

const range = (queries: unknown[], formulas: unknown[] = [], minutes = 10) =>
	parseQueryRequest({ start: (T0 - minutes * MIN) / 1000, end: T0 / 1000, step: 60, queries, formulas });

beforeEach(() => {
	held.clear();
	held.set("eng", new Set(["observability"]));
	held.set("sec", new Set(["security"]));
	held.set("both", new Set(["observability", "security"]));
	held.set("fin", new Set(["finance"]));
	held.set("nosec", new Set(["observability"]));
	resetRateLimits();
});

describe("runQueries — evaluation", () => {
	it("rate over an event source: the sum of a window's events over its length", async () => {
		// 10 one-minute steps; the 5m window at step k is buckets k..k+4 (origin = start - 5m).
		const d = deps(principal("eng", ENGINEERING), () => Array.from({ length: 15 }, (_, b) => row(["api"], b, { sv: 6, sd: 6, c: 6 })));
		const out = await runQueries(range([{ name: "A", expr: "sum by (service) (rate(spans_total[5m]))" }]), d);
		expect(out.times).toHaveLength(11);
		expect(out.results[0].series).toEqual([{ labels: { service: "api" }, values: new Array(11).fill(30 / 300) }]);
		// Pushed down: one read, grouped by service in SQL.
		expect(d.calls).toHaveLength(1);
		expect(d.calls[0].sql).toContain("ServiceName AS l0");
		expect(d.calls[0].params).toMatchObject({ g2: MIN });
	});

	it("an event source's empty window is 0, not missing", async () => {
		const d = deps(principal("eng", ENGINEERING), () => [row(["api"], 10, { sv: 3, c: 3 })]);
		const out = await runQueries(range([{ name: "A", expr: "sum by (service) (increase(spans_total[5m]))" }]), d);
		expect(out.results[0].series[0].values).toEqual([0, 0, 0, 0, 0, 0, 3, 3, 3, 3, 3]);
	});

	it("counters: increase sums per-sample increases; irate uses the last two samples; empty windows are missing", async () => {
		const d = deps(principal("eng", ENGINEERING), () => [
			row([[["service.name", "api"]]], 4, { sd: 10, sv: 100, c: 1, ld: 10, ldt: 30_000, lv: 100 }),
			row([[["service.name", "api"]]], 5, { sd: 20, sv: 120, c: 1, ld: 20, ldt: 40_000, lv: 120 }),
		]);
		const out = await runQueries(range([{ name: "A", expr: "increase(http_server_requests[5m])" }, { name: "B", expr: "irate(http_server_requests[5m])" }]), d);
		expect(out.results[0].series).toEqual([{ labels: { "service.name": "api" }, values: [10, 30, 30, 30, 30, 20, null, null, null, null, null] }]);
		expect(out.results[1].series[0].values.slice(0, 2)).toEqual([10 / 30, 0.5]);
		// The metric resolved by its Prometheus-style name to the OTel sum.
		expect(d.calls[0].params).toMatchObject({ metric0: "http.server.requests" });
		expect(d.calls[0].sql).toContain("lagInFrame");
	});

	it("a bare gauge reads its last sample in the 5 minutes before each step and keeps its name", async () => {
		const d = deps(principal("eng", ENGINEERING), () => [row([[["service.name", "api"]]], 0, { lv: 7, c: 1 })]);
		const out = await runQueries(parseQueryRequest({ time: T0 / 1000, queries: [{ name: "A", expr: "http_server_active_requests" }] }), d);
		expect(out.results[0].series).toEqual([{ labels: { "service.name": "api", __name__: "http_server_active_requests" }, values: [7] }]);
	});

	it("an unknown OTel metric is an empty result, as in Prometheus", async () => {
		const d = deps(principal("eng", ENGINEERING), () => []);
		const out = await runQueries(range([{ name: "A", expr: "rate(nothing_sent_this[5m])" }]), d);
		expect(out.results[0].series).toEqual([]);
		expect(d.calls).toHaveLength(0);
	});

	it("histogram_quantile over span latency buckets", async () => {
		// 100 spans: 50 at most 0.1s, 90 at most 0.5s, all at most 1s.
		const le = { "0.1": 50, "0.5": 90, "1": 100, "+Inf": 100 } as Record<string, number>;
		const d = deps(principal("eng", ENGINEERING), () => Object.entries(le).map(([bound, n]) => row([bound], 0, { sv: n, c: n })));
		const out = await runQueries(parseQueryRequest({ time: T0 / 1000, queries: [{ name: "A", expr: "histogram_quantile(0.95, sum by (le) (increase(span_duration_seconds_bucket[5m])))" }] }), d);
		expect(out.results[0].series[0].labels).toEqual({});
		expect(out.results[0].series[0].values[0]).toBeCloseTo(0.75, 6);
	});

	it("topk keeps the k largest series at each step", async () => {
		const d = deps(principal("sec", SECURITY), () => [row(["a"], 0, { sv: 1 }), row(["b"], 0, { sv: 5 }), row(["c"], 0, { sv: 3 })]);
		const out = await runQueries(parseQueryRequest({ time: T0 / 1000, queries: [{ name: "A", expr: "topk(2, sum by (app) (increase(rasp_events_total[5m])))" }] }), d);
		expect(out.results[0].series.map((s) => [s.labels.app, s.values[0]])).toEqual([
			["b", 5],
			["c", 3],
		]);
	});

	it("arithmetic, comparisons and division by zero", async () => {
		const d = deps(principal("eng", ENGINEERING), (built) => (Object.values(built.params).includes("error") ? [row(["api"], 0, { sv: 0 })] : [row(["api"], 0, { sv: 4 })]));
		const out = await runQueries(
			parseQueryRequest({
				time: T0 / 1000,
				queries: [
					{ name: "A", expr: 'sum by (service) (increase(spans_total{status="error"}[5m])) / sum by (service) (increase(spans_total{status="error"}[5m]))' },
					{ name: "B", expr: "sum by (service) (increase(spans_total[5m])) > 3" },
					{ name: "C", expr: "sum by (service) (increase(spans_total[5m])) > bool 5" },
				],
			}),
			d
		);
		expect(out.results[0].series[0].values).toEqual(["NaN"]);
		expect(out.results[1].series[0].values).toEqual([4]);
		expect(out.results[2].series[0].values).toEqual([0]);
	});
});

describe("runQueries — formulas", () => {
	const ratio = () =>
		deps(principal("eng", ENGINEERING), (built) => {
			const errors = Object.values(built.params).includes("error");
			// Errors are missing at steps 2 and 3 (no samples): a gap, not zero, for a counter source? Events: zero.
			return Array.from({ length: 15 }, (_, b) => row([], b, { sv: errors ? 1 : 10, c: 1 }));
		});

	it("aligns named queries on the same steps", async () => {
		const out = await runQueries(
			range(
				[
					{ name: "A", expr: 'sum(increase(spans_total{status="error"}[5m]))', hidden: true },
					{ name: "B", expr: "sum(increase(spans_total[5m]))", hidden: true },
				],
				[{ name: "F1", expr: "A / B * 100" }]
			),
			ratio()
		);
		expect(out.results.map((r) => r.name)).toEqual(["F1"]);
		expect(out.results[0].series[0].values).toEqual(new Array(11).fill(10));
	});

	it("formulas may use earlier formulas and instant functions", async () => {
		const out = await runQueries(
			range(
				[
					{ name: "A", expr: 'sum(increase(spans_total{status="error"}[5m]))' },
					{ name: "B", expr: "sum(increase(spans_total[5m]))" },
				],
				[
					{ name: "F1", expr: "A - B" },
					{ name: "F2", expr: "clamp_min(abs(F1), 46)" },
				]
			),
			ratio()
		);
		expect(out.results.find((r) => r.name === "F2")?.series[0].values[0]).toBe(46);
	});

	it("fills gaps as asked: none, zero, previous", async () => {
		const gappy = deps(principal("eng", ENGINEERING), () => [row([[["k", "v"]]], 0, { lv: 2, c: 1 })]);
		const request = (fill: string) =>
			parseQueryRequest({ start: (T0 - 15 * MIN) / 1000, end: T0 / 1000, step: 300, queries: [{ name: "A", expr: "http_server_active_requests", hidden: true }], formulas: [{ name: "F", expr: "A + 1", fill }] });
		const none = await runQueries(request("none"), gappy);
		const zero = await runQueries(request("zero"), gappy);
		const previous = await runQueries(request("previous"), gappy);
		expect(none.results[0].series[0].values).toEqual([3, null, null, null]);
		expect(zero.results[0].series[0].values).toEqual([3, 1, 1, 1]);
		expect(previous.results[0].series[0].values).toEqual([3, 3, 3, 3]);
	});

	it("refuses names that are not queries, selectors with filters, and range functions", async () => {
		for (const expr of ["A / Z", 'A{x="y"}', "rate(A[5m])"]) {
			await expect(runQueries(range([{ name: "A", expr: "sum(increase(spans_total[5m]))" }], [{ name: "F", expr }]), ratio())).rejects.toMatchObject({ status: 400, code: "formula", ref: "F" });
		}
	});
});

describe("runQueries — sources are authorised per person, whatever page asks", () => {
	it("a Security-only person cannot read Engineering's OTel metrics or spans", async () => {
		for (const expr of ["rate(http_server_requests[5m])", "sum(rate(spans_total[5m]))", "sum(rate(log_records_total[5m]))"]) {
			const d = deps(principal("sec", SECURITY), () => [row([], 0, { sv: 1 })]);
			await expect(runQueries(range([{ name: "A", expr }]), d)).rejects.toMatchObject({ status: 403, code: "source_refused", ref: "A" });
			expect(d.calls).toHaveLength(0);
			expect(d.otelCatalog).not.toHaveBeenCalled();
		}
	});

	it("an Engineering-only person cannot read Security's, Finance's or Compliance's sources", async () => {
		for (const expr of ["sum(rate(edge_events_total[5m]))", "sum(increase(ai_usage_cost_usd_total[1h]))", "sum(increase(ai_interactions_total[1h]))"]) {
			const d = deps(principal("eng", ENGINEERING), () => [row([], 0, { sv: 1 })]);
			await expect(runQueries(range([{ name: "A", expr }]), d)).rejects.toMatchObject({ status: 403, code: "source_refused" });
			expect(d.calls).toHaveLength(0);
		}
	});

	it("a refused source inside a formula's queries refuses the whole request", async () => {
		const d = deps(principal("eng", ENGINEERING), () => [row([], 0, { sv: 1 })]);
		await expect(
			runQueries(range([{ name: "A", expr: "sum(rate(spans_total[5m]))" }, { name: "B", expr: "sum(rate(edge_events_total[5m]))" }], [{ name: "F", expr: "A / B" }]), d)
		).rejects.toMatchObject({ status: 403, ref: "B" });
	});

	it("a person holding Engineering and Security puts both in one formula", async () => {
		const d = deps(principal("both", [...ENGINEERING, ...SECURITY]), (built) => [row([], 0, { sv: built.sql.includes("ev_attrs") ? 2 : 8 })]);
		const out = await runQueries(
			parseQueryRequest({
				time: T0 / 1000,
				queries: [
					{ name: "errors", expr: 'sum(increase(spans_total{status="error"}[5m]))' },
					{ name: "attacks", expr: 'sum(increase(edge_events_total{category="waf"}[5m]))' },
				],
				formulas: [{ name: "F", expr: "attacks / errors" }],
			}),
			d
		);
		expect(out.results.find((r) => r.name === "F")?.series[0].values).toEqual([0.25]);
	});

	it("the role's permission is needed even inside a held workspace", async () => {
		const d = deps(principal("sec", ["workspace.security"]), () => []);
		await expect(runQueries(range([{ name: "A", expr: "sum(rate(rasp_events_total[5m]))" }]), d)).rejects.toMatchObject({ status: 403 });
	});

	it("a permission without the workspace is refused", async () => {
		const d = deps(principal("both", ["workspace.engineering", ...ENGINEERING, "compliance.dataprotection.view"]), () => []);
		await expect(runQueries(range([{ name: "A", expr: "sum(rate(rasp_events_total[5m]))" }]), d)).rejects.toMatchObject({ status: 403 });
	});

	it("a module the organization does not hold answers 402", async () => {
		const d = deps(principal("nosec", [...ENGINEERING, ...SECURITY]), () => []);
		await expect(runQueries(range([{ name: "A", expr: "sum(rate(rasp_events_total[5m]))" }]), d)).rejects.toMatchObject({ status: 402, code: "source_refused" });
	});

	it("Finance reads cost by basis", async () => {
		const d = deps(principal("fin", FINANCE), () => [row(["estimated"], 0, { sv: 1.25 })]);
		const out = await runQueries(parseQueryRequest({ time: T0 / 1000, queries: [{ name: "A", expr: "sum by (basis) (increase(ai_usage_cost_usd_total[1h]))" }] }), d);
		expect(out.results[0].series).toEqual([{ labels: { basis: "estimated" }, values: [1.25] }]);
	});
});

describe("runQueries — the caller's own data source only", () => {
	it("a request cannot name a data source or organization", () => {
		for (const field of ["databaseConfigId", "organisationId", "tenant", "projectId"]) {
			expect(() => parseQueryRequest({ [field]: "other", queries: [{ name: "A", expr: "x" }] })).toThrow(QueryError);
		}
	});

	it("collector reads are bound to the caller's tenant", async () => {
		const d = deps(principal("sec", SECURITY), () => []);
		await runQueries(range([{ name: "A", expr: "sum(rate(rasp_events_total[5m]))" }]), d);
		expect(Object.values(d.calls[0].params)).toContain("cfg_sec");
	});
});

describe("guards", () => {
	const d = () => deps(principal("eng", ENGINEERING), () => []);

	it("too many steps, too long a span, a grid too fine", async () => {
		expect(() => parseQueryRequest({ start: 0, end: 86_400 * 40, step: 3600, queries: [{ name: "A", expr: "x" }] })).toThrow(/at most 32 days/);
		await expect(runQueries(parseQueryRequest({ start: 0, end: 86_400, step: 30, queries: [{ name: "A", expr: "sum(rate(spans_total[5m]))" }] }), d())).rejects.toMatchObject({ code: "limit" });
		await expect(runQueries(parseQueryRequest({ start: 0, end: 3600 * 6, step: 61, queries: [{ name: "A", expr: "sum(rate(spans_total[5m]))" }] }), d())).rejects.toMatchObject({ code: "limit" });
		await expect(runQueries(parseQueryRequest({ start: 0, end: 600, step: 60, queries: [{ name: "A", expr: "sum(rate(spans_total[30d]))" }] }), d())).rejects.toMatchObject({ code: "limit" });
	});

	it("too many queries or formulas", () => {
		const queries = Array.from({ length: QUERY_LIMITS.maxQueries + 1 }, (_, i) => ({ name: `Q${i}`, expr: "x" }));
		expect(() => parseQueryRequest({ queries })).toThrow(QueryError);
	});

	it("a read wider than the row limit", async () => {
		const wide = deps(principal("eng", ENGINEERING), () => new Array(QUERY_LIMITS.maxFetchRows + 1).fill(row(["api"], 0, { sv: 1 })));
		await expect(runQueries(range([{ name: "A", expr: "sum by (service) (rate(spans_total[5m]))" }]), wide)).rejects.toMatchObject({ code: "limit" });
	});

	it("a result with too many series", async () => {
		const many = deps(principal("eng", ENGINEERING), () => Array.from({ length: QUERY_LIMITS.maxSeries + 1 }, (_, i) => row([`svc${i}`], 0, { sv: 1 })));
		await expect(runQueries(parseQueryRequest({ time: T0 / 1000, queries: [{ name: "A", expr: "sum by (service) (increase(spans_total[5m]))" }] }), many)).rejects.toMatchObject({ code: "limit" });
	});

	it("event sources need a function; rate needs a counter", async () => {
		await expect(runQueries(range([{ name: "A", expr: "spans_total" }]), d())).rejects.toMatchObject({ status: 400, code: "unsupported" });
		await expect(runQueries(range([{ name: "A", expr: "rate(http_server_active_requests[5m])" }]), d())).rejects.toMatchObject({ status: 400, code: "unsupported" });
		await expect(runQueries(range([{ name: "A", expr: "irate(spans_total[5m])" }]), d())).rejects.toMatchObject({ status: 400 });
	});

	it("rate limits an organization, not everyone", () => {
		for (let i = 0; i < QUERY_LIMITS.ratePerMinute; i++) takeRateToken("org-a", 1_000);
		expect(() => takeRateToken("org-a", 1_000)).toThrow(expect.objectContaining({ status: 429 }));
		expect(() => takeRateToken("org-b", 1_000)).not.toThrow();
		expect(() => takeRateToken("org-a", 1_000 + 60_000)).not.toThrow();
	});
});

describe("rollups", () => {
	it("reads the hourly rollup for whole-hour windows it covers", async () => {
		const rollupCovers = jest.fn(async () => true);
		const d = deps(principal("eng", ENGINEERING), () => [], { rollupCovers });
		await runQueries(parseQueryRequest({ start: (T0 - 24 * 3_600_000) / 1000, end: T0 / 1000, step: 3600, queries: [{ name: "A", expr: "sum by (service) (increase(spans_total[1h]))" }] }), d);
		expect(d.calls[0].sql).toContain("FROM shield360_trace_rollup_1h");
		const raw = deps(principal("eng", ENGINEERING), () => [], { rollupCovers });
		await runQueries(parseQueryRequest({ start: (T0 - 24 * 3_600_000) / 1000, end: T0 / 1000, step: 3600, queries: [{ name: "A", expr: "sum by (kind) (increase(spans_total[1h]))" }] }), raw);
		expect(raw.calls[0].sql).toContain("FROM otel_traces");
	});
});

describe("builder queries", () => {
	it("compile to the PromQL they stand for", async () => {
		const request = parseQueryRequest({
			time: T0 / 1000,
			queries: [{ name: "A", type: "builder", source: "spans_total", filters: [{ label: "service", op: "=", value: 'a"b' }], fn: "rate", range: "5m", aggregate: "sum", by: ["service"] }],
		});
		expect(request.queries[0].expr).toBe('sum by (service) (rate(spans_total{service="a\\"b"}[5m]))');
		const otel = parseQueryRequest({ time: 1, queries: [{ name: "A", type: "builder", source: "http.server.requests", fn: "increase", range: "1h", by: ["service.name"], aggregate: "sum" }] });
		expect(otel.queries[0].expr).toBe('sum by ("service.name") (increase({"http.server.requests"}[1h]))');
		expect(() => parseQueryRequest({ time: 1, queries: [{ name: "A", type: "builder", source: "x", fn: "rate" }] })).toThrow(QueryError);
	});
});
