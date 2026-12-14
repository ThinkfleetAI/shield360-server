// SHIELD: spam filters — previews and suggestions read one hour at most,
// from a bounded sample, with every value and key a bound parameter.

import { buildSuggestions, looksLikeHealthCheck, previewQuery, previewSpamFilter, PREVIEW_SAMPLE_ROWS, suggestionQueries } from "@/lib/platform/spam-filters/preview";
import type { SpamFilterRuleInput } from "@/lib/platform/spam-filters/model";

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ tracesTableRef: async () => "tenant.otel_traces" }));
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn() }));

const now = new Date(Date.UTC(2026, 10, 9, 12));
const hostile = "x' OR 1=1 --";
const rule: SpamFilterRuleInput = {
	name: "r",
	signal: "spans",
	conditions: [
		{ field: "http.route", op: "equals", value: hostile },
		{ field: "span_attribute", key: "a.b", op: "contains", value: "y" },
		{ field: "span.name", op: "in", values: ["a", hostile] },
	],
	action: "drop",
	keepErrors: true,
	mode: "monitor",
	enabled: true,
};

it("binds every value and key, bounds the window to an hour and the rows read", () => {
	const q = previewQuery(rule, now);
	expect(q.sql).not.toContain(hostile);
	expect(q.sql).not.toContain("a.b");
	expect(q.params).toMatchObject({ v0: hostile, k1: "a.b", v1: "y", v2: ["a", hostile] });
	expect(q.sql).toContain("Timestamp >= toDateTime({from:UInt32}) AND Timestamp < toDateTime({to:UInt32})");
	expect(q.sql).toContain("LIMIT {cap:UInt32}");
	expect(Number(q.params.to) - Number(q.params.from)).toBe(3600);
	expect(q.params.cap).toBe(PREVIEW_SAMPLE_ROWS);
});

it("splits the row cap across the metric tables", () => {
	const q = previewQuery({ signal: "metrics", conditions: [{ field: "metric.name", op: "equals", value: "m" }] }, now);
	expect(q.sql.match(/LIMIT \{cap:UInt32\}/g)).toHaveLength(3);
	expect(Number(q.params.cap) * 3).toBeLessThanOrEqual(PREVIEW_SAMPLE_ROWS);
});

it("states log severity as bound level numbers", () => {
	const q = previewQuery({ signal: "logs", conditions: [{ field: "severity", op: "at_most", value: "DEBUG" }] }, now);
	expect(q.params).toMatchObject({ v0a: 1, v0b: 8 });
});

it("answers what the rule would drop after keep errors and sampling, on the tenant's own trace table", async () => {
	const run = jest.fn().mockResolvedValue([{ scanned: 1000, matched: 300, matchedErrors: 20 }]);
	const p = await previewSpamFilter("db1", { ...rule, action: "sample", keepPercent: 10 }, now, run);
	expect(run.mock.calls[0][0]).toContain("FROM tenant.otel_traces");
	expect(run.mock.calls[0][2]).toBe("db1");
	expect(p).toMatchObject({ matched: 300, matchedErrors: 20, wouldDrop: 252, capped: false });
	const capped = await previewSpamFilter("db1", rule, now, jest.fn().mockResolvedValue([{ scanned: PREVIEW_SAMPLE_ROWS, matched: 1, matchedErrors: 0 }]));
	expect(capped.capped).toBe(true);
});

it("suggestion reads are bounded too", () => {
	const q = suggestionQueries(now);
	for (const b of [q.spans, q.logs]) {
		expect(b.sql).toContain("LIMIT {cap:UInt32}");
		expect(b.sql).toContain("LIMIT {top:UInt32}");
	}
});

it("suggests monitor-only rules for health checks, large sources and debug logs", () => {
	expect(looksLikeHealthCheck("/healthz")).toBe(true);
	expect(looksLikeHealthCheck("GET /api/v1/ready")).toBe(true);
	expect(looksLikeHealthCheck("/orders")).toBe(false);
	const names = { healthCheck: (l: string) => `H ${l}`, noisy: (l: string) => `N ${l}`, debugLogs: (s: string) => `D ${s}` };
	const out = buildSuggestions(
		[
			{ service: "dashful", name: "GET", route: "/health", path: "/health", n: 16_000, total: 20_000 },
			{ service: "api", name: "SELECT", route: "", path: "", n: 3000, total: 20_000 },
			{ service: "api", name: "tiny", route: "", path: "", n: 10, total: 20_000 },
		],
		[
			{ service: "worker", level: 5, n: 500, total: 600 },
			{ service: "worker", level: 9, n: 100, total: 600 },
		],
		names
	);
	expect(out.map((s) => s.kind)).toEqual(["health_check", "noisy_span", "debug_logs"]);
	for (const s of out) expect(s.rule.mode).toBe("monitor");
	expect(out[0].rule).toMatchObject({ action: "drop", conditions: [{ field: "service.name", value: "dashful" }, { field: "http.route", value: "/health" }] });
	expect(out[1].rule).toMatchObject({ action: "sample", keepPercent: 10 });
	expect(out[2].rule.conditions[1]).toEqual({ field: "severity", op: "at_most", value: "DEBUG" });
});
