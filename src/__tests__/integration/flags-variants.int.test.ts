/**
 * SHIELD: feature flags — the per-variant view and the experiment aggregates
 * against a real ClickHouse, with the repository's own DDL (otel_traces from
 * examples/kubernetes/clickhouse.yaml, shield360_evaluation from its
 * migration), a small dataset whose answers are worked out by hand, and the
 * aggregates fed through the experiment statistics.
 *
 * Skipped unless SHIELD360_CH_INTEGRATION=1. Either over HTTP:
 *
 *   docker run -d -p 18223:8123 -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:24.4.1
 *   SHIELD360_CH_INTEGRATION=1 INIT_DB_HOST=localhost INIT_DB_PORT=18223 \
 *   npx jest src/__tests__/integration/flags-variants.int.test.ts
 *
 * or inside a container with no network, through `docker exec`:
 *
 *   docker run -d --name flags-ch --network none -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:24.4.1
 *   SHIELD360_CH_INTEGRATION=1 SHIELD360_CH_EXEC_CONTAINER=flags-ch \
 *   npx jest src/__tests__/integration/flags-variants.int.test.ts
 *
 * The dataset, all within the last hour:
 *   premium  4 traces: a stamped request span (50 ms) + one model call each,
 *            costs 0.018 / 0.02 / 0.022 / 0.02, 1000 ms, the 4th failed;
 *            app.score 1..4; 2 converted; evaluations pass, pass, fail, fail
 *            (hallucination 0.1, 0.2, 0.8, 0.9)
 *   cheap    5 traces, one model call each, costs 0.004 / 0.005 / 0.006 /
 *            0.005 / 0.005, 200..1000 ms, none failed; app.score 2; 1
 *            converted; hallucination pass ×4 (0.1), fail ×1 (0.7), plus a
 *            failed manual_feedback (1.0) on the second call
 *   plain    2 traces with only the stamped span (10 ms), one failed: a flag
 *            that is not about AI still has calls
 *   noise    a model call in a trace without the flag; a stamped trace two
 *            days ago; another flag's stamped trace
 */
import { execFileSync } from "child_process";
import { readFileSync } from "fs";
import { join } from "path";
import { createClient, type ClickHouseClient } from "@clickhouse/client";

const enabled = process.env.SHIELD360_CH_INTEGRATION === "1";
const describeIf = enabled ? describe : describe.skip;
const container = process.env.SHIELD360_CH_EXEC_CONTAINER || "";
const database = `flags_variants_${Date.now().toString(36)}`;
const TABLE = `${database}.otel_traces`;

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(), queryScopedTracesSql: jest.fn() }));
const captured: string[] = [];
jest.mock("@/clickhouse/migrations/migration-helper", () => ({
	__esModule: true,
	default: jest.fn(async ({ queries }: { queries: string[] }) => {
		captured.push(...queries);
		return { migrationExist: false, queryResults: [] };
	}),
}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/flags/store", () => ({}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import CreateEvaluationMigration from "@/clickhouse/migrations/create-evaluation-migration";
import { experimentAggregates, variantMetrics } from "@/lib/platform/flags/variants";
import { analyse } from "@/lib/platform/flags/experiments";
import { twoProportionTest, welchTest } from "@/lib/platform/flags/stats";
import type { ExperimentMetric } from "@/lib/platform/flags/types";

jest.setTimeout(120_000);

let http: ClickHouseClient | null = null;

/** Runs one statement; JSONEachRow rows for a SELECT. Bound parameters are passed as such, never spliced. */
async function run(query: string, params: Record<string, unknown> = {}): Promise<Record<string, unknown>[]> {
	if (container) {
		const args = ["exec", "-i", container, "clickhouse-client", "--database", database, "--format", "JSONEachRow"];
		for (const [k, v] of Object.entries(params)) args.push(`--param_${k}=${String(v)}`);
		const out = execFileSync("docker", args, { input: query, encoding: "utf8" });
		return out
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
	}
	if (!/^\s*(SELECT|WITH)\b/i.test(query)) {
		await http!.command({ query, query_params: params });
		return [];
	}
	const result = await http!.query({ query, format: "JSONEachRow", query_params: params });
	return (await result.json()) as Record<string, unknown>[];
}

const sql = (v: string) => `'${v.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const KEY = "support-model";
const ATTR = `shield360.flag.${KEY}`;
const now = new Date();
const at = (minutesAgo: number) => new Date(now.getTime() - minutesAgo * 60_000).toISOString().replace("T", " ").replace("Z", "");
const WINDOW = { from: new Date(now.getTime() - 2 * 3_600_000), to: new Date(now.getTime() + 3_600_000) };

type Span = { trace: string; span: string; ts: string; ms: number; status?: string; attrs: Record<string, string> };
const spans: Span[] = [];
const evals: { span: string; name: string; verdict: string; score: number }[] = [];

function dataset() {
	const premiumCost = ["0.018", "0.02", "0.022", "0.02"];
	const premiumEval: [string, number][] = [["no", 0.1], ["no", 0.2], ["yes", 0.8], ["yes", 0.9]];
	premiumCost.forEach((cost, i) => {
		const t = `p${i}`.padEnd(32, "0");
		spans.push({ trace: t, span: `p${i}root`, ts: at(30), ms: 50, attrs: { [ATTR]: "premium", ...(i < 2 ? { "app.converted": "true" } : {}) } });
		spans.push({ trace: t, span: `p${i}llm`, ts: at(30), ms: 1000, status: i === 3 ? "STATUS_CODE_ERROR" : "STATUS_CODE_OK", attrs: { "gen_ai.system": "openai", "gen_ai.usage.cost": cost, "app.score": String(i + 1) } });
		evals.push({ span: `p${i}llm`, name: "hallucination", verdict: premiumEval[i][0], score: premiumEval[i][1] });
	});
	const cheapCost = ["0.004", "0.005", "0.006", "0.005", "0.005"];
	cheapCost.forEach((cost, i) => {
		const t = `c${i}`.padEnd(32, "0");
		spans.push({ trace: t, span: `c${i}root`, ts: at(20), ms: 30, attrs: { [ATTR]: "cheap", ...(i === 0 ? { "app.converted": "true" } : {}) } });
		spans.push({ trace: t, span: `c${i}llm`, ts: at(20), ms: 200 * (i + 1), attrs: { "gen_ai.system": "openai", "gen_ai.usage.cost": cost, "app.score": "2" } });
		evals.push({ span: `c${i}llm`, name: "hallucination", verdict: i === 4 ? "yes" : "no", score: i === 4 ? 0.7 : 0.1 });
	});
	evals.push({ span: "c1llm", name: "manual_feedback", verdict: "yes", score: 1 });
	for (let i = 0; i < 2; i++) spans.push({ trace: `n${i}`.padEnd(32, "0"), span: `n${i}root`, ts: at(10), ms: 10, status: i ? "Error" : "STATUS_CODE_OK", attrs: { [ATTR]: "plain" } });
	spans.push({ trace: "x1".padEnd(32, "0"), span: "x1llm", ts: at(10), ms: 5000, attrs: { "gen_ai.system": "openai", "gen_ai.usage.cost": "9" } });
	spans.push({ trace: "x2".padEnd(32, "0"), span: "x2root", ts: at(2 * 24 * 60), ms: 10, attrs: { [ATTR]: "premium" } });
	spans.push({ trace: "x3".padEnd(32, "0"), span: "x3root", ts: at(10), ms: 10, attrs: { "shield360.flag.other-flag": "premium" } });
}

const otelTracesDdl = () => {
	const yaml = readFileSync(join(__dirname, "../../../../../examples/kubernetes/clickhouse.yaml"), "utf8");
	const match = /--query "\s*(CREATE TABLE IF NOT EXISTS otel_traces\s*\([\s\S]*?)\n\s*"\n/.exec(yaml);
	if (!match) throw new Error("otel_traces DDL not found");
	return match[1].replace(/\\`/g, "`");
};

describeIf("feature flag variants and experiments (ClickHouse integration)", () => {
	beforeAll(async () => {
		if (!container) {
			const url = `http://${process.env.INIT_DB_HOST}:${process.env.INIT_DB_PORT}`;
			const auth = { username: process.env.INIT_DB_USERNAME || "default", password: process.env.INIT_DB_PASSWORD || "" };
			const bootstrap = createClient({ url, ...auth });
			await bootstrap.command({ query: `CREATE DATABASE ${database}` });
			await bootstrap.close();
			http = createClient({ url, ...auth, database });
		} else {
			execFileSync("docker", ["exec", container, "clickhouse-client", "-q", `CREATE DATABASE ${database}`]);
		}
		await run(otelTracesDdl());
		await CreateEvaluationMigration();
		expect(captured).toHaveLength(1);
		await run(captured[0]);
		dataset();
		const rows = spans
			.map((s) => `(${sql(s.ts)}, ${sql(s.trace)}, ${sql(s.span)}, '', 'span', 'svc', map(${Object.entries(s.attrs).map(([k, v]) => `${sql(k)}, ${sql(v)}`).join(", ")}), ${s.ms * 1_000_000}, ${sql(s.status ?? "STATUS_CODE_OK")})`)
			.join(",\n");
		await run(`INSERT INTO otel_traces (Timestamp, TraceId, SpanId, ParentSpanId, SpanName, ServiceName, SpanAttributes, Duration, StatusCode) VALUES ${rows}`);
		// A {key: value} literal: map('k', 0.1) in VALUES does not convert to Map(…, Float32) and is stored empty.
		const evalRows = evals
			.map((e) => `(${sql(e.span)}, map('source', 'test'), [${sql(e.name)}], ['c'], [''], [${sql(e.verdict)}], {${sql(e.name)}: ${e.score}})`)
			.join(",\n");
		await run(`INSERT INTO shield360_evaluation (span_id, meta, \`evaluationData.evaluation\`, \`evaluationData.classification\`, \`evaluationData.explanation\`, \`evaluationData.verdict\`, scores) VALUES ${evalRows}`);
	});

	afterAll(async () => {
		if (container) execFileSync("docker", ["exec", container, "clickhouse-client", "-q", `DROP DATABASE IF EXISTS ${database}`]);
		else if (http) {
			await http.command({ query: `DROP DATABASE IF EXISTS ${database}` });
			await http.close();
		}
	});

	const deps = { read: run, table: TABLE };

	it("gives each variation its traces, calls, cost, latency, errors and evaluations", async () => {
		const { variants, evaluationsAvailable } = await variantMetrics("cfg", KEY, WINDOW, deps);
		expect(evaluationsAvailable).toBe(true);
		const by = Object.fromEntries(variants.map((v) => [v.variation, v]));
		expect(Object.keys(by).sort()).toEqual(["cheap", "plain", "premium"]);

		expect(by.premium).toMatchObject({ traces: 4, calls: 4, errorRate: 0.25, evaluations: 4, evalPassRate: 0.5 });
		expect(by.premium.costPerCall).toBeCloseTo(0.02, 10);
		expect(by.premium.latencyP50Ms).toBeCloseTo(1000, 6);
		expect(by.premium.latencyP95Ms).toBeCloseTo(1000, 6);
		expect(by.premium.evalMeanScore).toBeCloseTo(0.5, 6);

		// Six evaluations: five hallucination, one manual feedback.
		expect(by.cheap).toMatchObject({ traces: 5, calls: 5, errorRate: 0, evaluations: 6 });
		expect(by.cheap.costPerCall).toBeCloseTo(0.005, 10);
		expect(by.cheap.evalPassRate).toBeCloseTo(4 / 6, 10);
		expect(by.cheap.evalMeanScore).toBeCloseTo((0.1 * 4 + 0.7 + 1) / 6, 6);
		// quantile() interpolates: 200..1000 ms gives 600 at the median and 960 at p95.
		expect(by.cheap.latencyP50Ms).toBeCloseTo(600, 6);
		expect(by.cheap.latencyP95Ms).toBeCloseTo(960, 6);

		// No model call in these traces: the stamped spans are the calls.
		expect(by.plain).toMatchObject({ traces: 2, calls: 2, errorRate: 0.5, evaluations: 0, evalPassRate: null });
		expect(by.plain.costPerCall).toBe(0);
		expect(by.plain.latencyP50Ms).toBeCloseTo(10, 6);
	});

	const aggregates = async (metric: ExperimentMetric) => Object.fromEntries((await experimentAggregates("cfg", KEY, metric, WINDOW, deps)).map((a) => [a.variation, a]));

	it("aggregates cost per call and runs Welch's t-test on it", async () => {
		const metric: ExperimentMetric = { kind: "cost", direction: "decrease" };
		const a = await aggregates(metric);
		expect(a.premium).toMatchObject({ n: 4 });
		expect(a.premium.mean).toBeCloseTo(0.02, 10);
		expect(a.premium.variance).toBeCloseTo(8e-6 / 3, 12);
		expect(a.cheap).toMatchObject({ n: 5 });
		expect(a.cheap.mean).toBeCloseTo(0.005, 10);
		expect(a.cheap.variance).toBeCloseTo(5e-7, 12);
		const result = analyse(metric, "premium", 3, Object.values(a), ["premium", "cheap"]);
		expect(result.test).toBe("welch_t");
		const cheap = result.arms.find((x) => x.variation === "cheap")!;
		expect(cheap.difference).toBeCloseTo(-0.015, 10);
		// By hand: t = −17.1312, df = 3.9017, p = 8.111e−5.
		const t = welchTest({ n: 4, mean: a.premium.mean!, variance: a.premium.variance! }, { n: 5, mean: a.cheap.mean!, variance: a.cheap.variance! })!;
		expect(t.t).toBeCloseTo(-17.1312, 3);
		expect(t.df).toBeCloseTo(3.9017, 3);
		expect(cheap.pValue).toBeCloseTo(8.111e-5, 6);
		expect(cheap).toMatchObject({ significant: true, better: true, sufficient: true });
	});

	it("aggregates latency, a numeric attribute and error rate per call", async () => {
		const latency = await aggregates({ kind: "latency", direction: "decrease" });
		expect(latency.cheap).toMatchObject({ n: 5 });
		expect(latency.cheap.mean).toBeCloseTo(600, 6);
		expect(latency.cheap.variance).toBeCloseTo(100000, 3);
		expect(latency.premium.variance).toBeCloseTo(0, 6);
		expect(latency.plain).toMatchObject({ n: 2 });

		const score: ExperimentMetric = { kind: "attribute", attribute: "app.score", direction: "increase" };
		const s = await aggregates(score);
		expect(s.premium).toMatchObject({ n: 4 });
		expect(s.premium.mean).toBeCloseTo(2.5, 10);
		expect(s.premium.variance).toBeCloseTo(5 / 3, 10);
		expect(s.cheap.mean).toBeCloseTo(2, 10);
		expect(s.plain).toBeUndefined();
		// By hand: t = −0.7746, df = 3, p = 0.4950.
		const r = analyse(score, "premium", 3, Object.values(s), ["premium", "cheap"]);
		expect(r.arms[1].pValue).toBeCloseTo(0.495, 3);
		expect(r.arms[1].significant).toBe(false);

		const errors: ExperimentMetric = { kind: "error_rate", direction: "decrease" };
		const e = await aggregates(errors);
		expect(e.premium).toMatchObject({ n: 4, successes: 1 });
		expect(e.cheap).toMatchObject({ n: 5, successes: 0 });
		expect(e.plain).toMatchObject({ n: 2, successes: 1 });
		// Fewer than 5 successes: no p-value, however low the minimum sample.
		const r2 = analyse(errors, "premium", 1, Object.values(e), ["premium", "cheap"]);
		expect(r2.sufficient).toBe(false);
		expect(r2.arms[1].pValue).toBeNull();
	});

	it("counts conversions per trace from an attribute, and per evaluation", async () => {
		const attr = await aggregates({ kind: "conversion_attribute", attribute: "app.converted", value: "true", direction: "increase" });
		expect(attr.premium).toMatchObject({ n: 4, successes: 2 });
		expect(attr.cheap).toMatchObject({ n: 5, successes: 1 });
		expect(attr.plain).toMatchObject({ n: 2, successes: 0 });

		const metric: ExperimentMetric = { kind: "conversion_evaluation", evaluation: "hallucination", direction: "increase" };
		const ev = await aggregates(metric);
		expect(ev.premium).toMatchObject({ n: 4, successes: 2 });
		expect(ev.cheap).toMatchObject({ n: 5, successes: 4 });
		// By hand: pooled z = 0.94868, p = 0.34278.
		const z = twoProportionTest({ n: 4, successes: 2 }, { n: 5, successes: 4 })!;
		expect(z.z).toBeCloseTo(0.94868, 4);
		expect(z.pValue).toBeCloseTo(0.34278, 4);
		// Too few failures in cheap for the normal approximation: insufficient, no p-value.
		const r = analyse(metric, "premium", 3, Object.values(ev), ["premium", "cheap"]);
		expect(r.sufficient).toBe(false);
		expect(r.arms[1].pValue).toBeNull();

		const any = await aggregates({ kind: "conversion_evaluation", direction: "increase" });
		expect(any.cheap).toMatchObject({ n: 6, successes: 4 });
	});

	it("binds a hostile value instead of running it", async () => {
		const a = await aggregates({ kind: "conversion_attribute", attribute: "app.converted", value: "true' OR 1=1 --", direction: "increase" });
		expect(a.premium).toMatchObject({ n: 4, successes: 0 });
	});
});
