import { buildAppFlagsQuery, toAppFlags } from "@/lib/platform/flags/app-flags";

// SHIELD: feature flags — an app's flag evaluations, from its spans.

const since = new Date("2026-11-02T00:00:00Z");
const until = new Date("2026-11-03T00:00:00Z");

it("binds the service and the window, and reads only flag attributes", () => {
	const q = buildAppFlagsQuery("otel_traces", "orders'; DROP", since, until);
	expect(q.sql).not.toContain("DROP");
	expect(Object.values(q.params)).toContain("orders'; DROP");
	expect(q.sql).toContain("startsWith(k, 'shield360.flag.')");
});

it("also reads OpenTelemetry feature_flag events and attributes, each span once", () => {
	const q = buildAppFlagsQuery("otel_traces", "orders", since, until);
	expect(q.sql).toContain("ARRAY JOIN Events.Name AS en, Events.Attributes AS ea");
	expect(q.sql).toContain("en IN ('feature_flag.evaluation', 'feature_flag')");
	expect(q.sql).toContain("feature_flag.result.variant");
	expect(q.sql).toContain("SpanAttributes['feature_flag.key'] != ''");
	expect(q.sql).toContain("uniqExact(SpanId) AS spans");
});

it("groups rows into flags with variations, the most evaluated first", () => {
	const flags = toAppFlags([
		{ flag: "new-checkout", variation: "on", spans: 30, errors: 3, p95: 120 },
		{ flag: "new-checkout", variation: "off", spans: 70, errors: 1, p95: 90 },
		{ flag: "model-choice", variation: "gpt-4o-mini", spans: 5, errors: 0, p95: null },
	], 60);
	expect(flags.map((f) => [f.key, f.spans])).toEqual([["new-checkout", 100], ["model-choice", 5]]);
	expect(flags[0].variations[0]).toEqual({ variation: "on", spans: 30, errorRate: 0.1, p95: 120, perMinute: 0.5 });
	expect(flags[1].variations[0].p95).toBeNull();
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? it : it.skip)("runs on ClickHouse", async () => {
	const exec = async (sql: string, params: Record<string, unknown> = {}) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? JSON.parse(text).data : [];
	};
	await exec("DROP TABLE IF EXISTS otel_traces");
	await exec(`CREATE TABLE otel_traces (Timestamp DateTime64(9), SpanId String, ServiceName LowCardinality(String), SpanAttributes Map(LowCardinality(String), String), Duration UInt64, StatusCode LowCardinality(String), Events Nested(Name LowCardinality(String), Attributes Map(LowCardinality(String), String))) ENGINE = MergeTree ORDER BY Timestamp`);
	await exec(`INSERT INTO otel_traces VALUES
		('2026-11-02 12:00:00', 's1', 'orders', {'shield360.flag.new-checkout':'on'}, 100000000, 'Error', ['feature_flag.evaluation'], [{'feature_flag.key':'new-checkout','feature_flag.result.variant':'on'}]),
		('2026-11-02 12:00:01', 's2', 'orders', {'shield360.flag.new-checkout':'on'}, 100000000, 'Unset', [], []),
		('2026-11-02 12:00:02', 's3', 'orders', {'shield360.flag.new-checkout':'off','shield360.flag.model-choice':'mini'}, 50000000, 'Unset', [], []),
		('2026-11-02 12:00:03', 's4', 'billing', {'shield360.flag.new-checkout':'on'}, 50000000, 'Unset', [], []),
		('2026-11-02 12:00:04', 's5', 'orders', {'http.route':'/x'}, 50000000, 'Unset', ['feature_flag'], [{'feature_flag.key':'dark-mode','feature_flag.variant':'blue'}]),
		('2026-11-02 12:00:05', 's6', 'orders', {'feature_flag.key':'dark-mode','feature_flag.variant':'blue'}, 50000000, 'Unset', [], [])`);
	const q = buildAppFlagsQuery("otel_traces", "orders", since, until);
	const flags = toAppFlags(await exec(q.sql, q.params));
	expect(flags.map((f) => f.key)).toEqual(["new-checkout", "dark-mode", "model-choice"]);
	const on = flags[0].variations.find((v) => v.variation === "on")!;
	expect(on.spans).toBe(2);
	expect(on.errorRate).toBe(0.5);
});
