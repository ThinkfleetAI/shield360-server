jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { applyControls, compileControls } from "@/lib/ingest-controls/engine";
import { parseCapInput, parseLabelRuleInput, type Cap, type LabelRule } from "@/lib/ingest-controls/model";
import { capThresholds, capUseFromRows } from "@/lib/ingest-controls/store";
import { buildUsageMeter, projectMonthEnd, type UsageRow } from "@/lib/ingest-controls/usage";
import { buildSuggestions, cardinalityView, clearCardinalityCache, CARDINALITY_LIMITS, boundedHours, type Read } from "@/lib/ingest-controls/cardinality";
import { ingestControlsSection } from "@/lib/ingest-controls/collector";
import { renderCollectorRemoteConfig } from "@/lib/platform/ingest/collector-config";
import { DEFAULT_INGEST_PIPELINE_POLICY } from "@/lib/platform/ingest/pipeline";

// SHIELD: ingest caps — the engine (caps, sampling, label drops, counting),
// cap use across pods, alerts at 80/100%, the usage meter's arithmetic, the
// cardinality view's bounded reads, and the collector's section.

const cap = (over: Partial<Cap> = {}): Cap => ({ id: "cap1aaaaaa", signal: "spans", service: "", dailyLimit: null, keepPercent: 100, overflowKeepPercent: 0, keepErrors: true, enabled: true, ...over });
const attr = (key: string, value: string) => ({ key, value: { stringValue: value } });

function traces(service: string, n: number, errors = 0) {
	return {
		resourceSpans: [
			{
				resource: { attributes: [attr("service.name", service)] },
				scopeSpans: [{ spans: Array.from({ length: n }, (_, i) => ({ traceId: i.toString(16).padStart(32, "0"), name: "GET /", attributes: [attr("user.id", "u"), attr("http.route", "/")], ...(i < errors ? { status: { code: 2 } } : {}) })) }],
			},
		],
	};
}
const spanCount = (req: ReturnType<typeof traces>) => req.resourceSpans.reduce((s, r) => s + r.scopeSpans.reduce((t, ss) => t + ss.spans.length, 0), 0);

describe("caps at ingest", () => {
	it("keeps up to the daily limit, counting what was capped", () => {
		const compiled = compileControls([cap({ dailyLimit: 5, keepErrors: false })], []);
		const req = traces("web", 8);
		const out = applyControls(compiled, "traces", req, () => 0);
		expect(spanCount(req)).toBe(5);
		expect(out.usage.get("web")).toMatchObject({ received: 8, kept: 5, capped: 3, sampled: 0 });
		expect(out.capKept.get("cap1aaaaaa")).toBe(5);
		// What other pods already kept today counts too.
		const later = traces("web", 4);
		applyControls(compiled, "traces", later, () => 3);
		expect(spanCount(later)).toBe(2);
	});

	it("keeps errors past the cap, and past it keeps the overflow share", () => {
		const req = traces("web", 10, 3);
		applyControls(compileControls([cap({ dailyLimit: 1 })], []), "traces", req, () => 1);
		expect(spanCount(req)).toBe(3);
		const many = traces("web", 400);
		const out = applyControls(compileControls([cap({ dailyLimit: 1, overflowKeepPercent: 50, keepErrors: false })], []), "traces", many, () => 1);
		const kept = out.usage.get("web")!.kept;
		expect(kept).toBeGreaterThan(120);
		expect(kept).toBeLessThan(280);
		expect(kept + out.usage.get("web")!.capped).toBe(400);
	});

	it("samples by trace, the same on every pod and batch", () => {
		const compiled = compileControls([cap({ keepPercent: 30 })], []);
		const a = traces("web", 500);
		const b = traces("web", 500);
		applyControls(compiled, "traces", a, () => 0);
		applyControls(compiled, "traces", b, () => 0);
		expect(a.resourceSpans[0].scopeSpans[0].spans.map((s) => s.traceId)).toEqual(b.resourceSpans[0].scopeSpans[0].spans.map((s) => s.traceId));
		expect(spanCount(a)).toBeGreaterThan(100);
		expect(spanCount(a)).toBeLessThan(200);
	});

	it("prefers a service's own cap over the every-service one", () => {
		const compiled = compileControls([cap({ dailyLimit: 1, keepErrors: false }), cap({ id: "cap2aaaaaa", service: "search", dailyLimit: 100 })], []);
		const req = { resourceSpans: [...traces("web", 5).resourceSpans, ...traces("search", 5).resourceSpans] };
		const out = applyControls(compiled, "traces", req, () => 0);
		expect(out.usage.get("web")!.kept).toBe(1);
		expect(out.usage.get("search")!.kept).toBe(5);
	});

	it("counts everything and changes nothing without controls", () => {
		const req = traces("web", 7);
		const out = applyControls(compileControls([], []), "traces", req, () => 0);
		expect(spanCount(req)).toBe(7);
		expect(out.usage.get("web")).toMatchObject({ received: 7, kept: 7 });
		expect(req.resourceSpans[0].scopeSpans[0].spans[0].attributes).toHaveLength(2);
	});

	it("drops labels from spans, logs and one metric's data points", () => {
		const rules: LabelRule[] = [
			{ id: "l1aaaaaaaa", signal: "spans", metric: "", label: "user.id", enabled: true },
			{ id: "l2aaaaaaaa", signal: "metrics", metric: "http.server.duration", label: "url.full", enabled: true },
		];
		const compiled = compileControls([], rules);
		const req = traces("web", 2);
		const out = applyControls(compiled, "traces", req, () => 0);
		expect(req.resourceSpans[0].scopeSpans[0].spans[0].attributes.map((a) => a.key)).toEqual(["http.route"]);
		expect(out.usage.get("web")!.labelsDropped).toBe(2);
		const metrics = {
			resourceMetrics: [
				{
					resource: { attributes: [attr("service.name", "web")] },
					scopeMetrics: [
						{
							metrics: [
								{ name: "http.server.duration", histogram: { dataPoints: [{ attributes: [attr("url.full", "https://x/1"), attr("method", "GET")] }] } },
								{ name: "other", gauge: { dataPoints: [{ attributes: [attr("url.full", "https://x/1")] }] } },
							],
						},
					],
				},
			],
		};
		applyControls(compiled, "metrics", metrics, () => 0);
		const [named, other] = metrics.resourceMetrics[0].scopeMetrics[0].metrics as { histogram?: { dataPoints: { attributes: unknown[] }[] }; gauge?: { dataPoints: { attributes: unknown[] }[] } }[];
		expect(named.histogram!.dataPoints[0].attributes).toHaveLength(1);
		expect(other.gauge!.dataPoints[0].attributes).toHaveLength(1);
	});

	it("caps metric data points and keeps ERROR logs, counting log bytes", () => {
		const metrics = { resourceMetrics: [{ resource: { attributes: [] }, scopeMetrics: [{ metrics: [{ name: "cpu", sum: { dataPoints: Array.from({ length: 6 }, (_, i) => ({ attributes: [attr("cpu", String(i))] })) } }] }] }] };
		const out = applyControls(compileControls([cap({ signal: "metrics", dailyLimit: 4 })], []), "metrics", metrics, () => 0);
		expect((metrics.resourceMetrics[0].scopeMetrics[0].metrics[0] as { sum: { dataPoints: unknown[] } }).sum.dataPoints).toHaveLength(4);
		expect(out.usage.get("(unknown)")).toMatchObject({ received: 6, kept: 4, capped: 2 });
		const logs = { resourceLogs: [{ resource: { attributes: [attr("service.name", "api")] }, scopeLogs: [{ logRecords: [{ severityNumber: 17, body: { stringValue: "boom" } }, { severityNumber: 9, body: { stringValue: "ok" } }] }] }] };
		const lo = applyControls(compileControls([cap({ signal: "logs", dailyLimit: 1 })], []), "logs", logs, () => 1);
		expect(logs.resourceLogs[0].scopeLogs[0].logRecords).toHaveLength(1);
		expect(lo.usage.get("api")).toMatchObject({ kept: 1, capped: 1 });
		expect(lo.usage.get("api")!.bytes).toBeGreaterThan(64);
	});
});

describe("cap settings", () => {
	it("validates caps and label rules", () => {
		expect(parseCapInput({ signal: "spans" })[0]).toMatch(/daily limit/);
		expect(parseCapInput({ signal: "spans", keepPercent: 0 })[0]).toBeTruthy();
		expect(parseCapInput({ signal: "spans", dailyLimit: 1.5 })[0]).toBeTruthy();
		expect(parseCapInput({ signal: "spans", dailyLimit: 10, overflowKeepPercent: 100 })[0]).toBeTruthy();
		expect(parseCapInput({ signal: "logs", service: "api", dailyLimit: "1000", keepPercent: 50 })[1]).toMatchObject({ dailyLimit: 1000, keepPercent: 50, keepErrors: true, enabled: true });
		expect(parseLabelRuleInput({ signal: "logs", label: "shield360.edge.rule" })[0]).toBeTruthy();
		expect(parseLabelRuleInput({ signal: "logs", label: "x", metric: "m" })[0]).toBeTruthy();
		expect(parseLabelRuleInput({ signal: "metrics", label: "pod.uid", metric: "k8s.pod.cpu" })[1]).toEqual({ signal: "metrics", label: "pod.uid", metric: "k8s.pod.cpu", enabled: true });
	});

	it("reads a cap's use today from every pod's rows", () => {
		const caps = [cap(), cap({ id: "cap2aaaaaa", service: "search" }), cap({ id: "cap3aaaaaa", signal: "logs" })];
		const used = capUseFromRows(caps, [
			{ signal: "spans", service: "web", kept: BigInt(10) },
			{ signal: "spans", service: "search", kept: BigInt(4) },
			{ signal: "logs", service: "web", kept: BigInt(7) },
		]);
		expect(used.get("cap1aaaaaa")).toBe(10);
		expect(used.get("cap2aaaaaa")).toBe(4);
		expect(used.get("cap3aaaaaa")).toBe(7);
	});

	it("alerts at 80% and 100%", () => {
		expect(capThresholds(79, 100, false)).toEqual([]);
		expect(capThresholds(80, 100, false)).toEqual([80]);
		expect(capThresholds(100, 100, false)).toEqual([80, 100]);
		expect(capThresholds(10, 100, true)).toEqual([80, 100]);
	});
});

describe("usage meter", () => {
	const now = new Date("2026-11-11T12:00:00Z");
	const row = (day: string, signal: string, service: string, kept: number, extra: Partial<UsageRow> = {}): UsageRow => ({ day, signal, service, received: kept, kept, capped: 0, sampled: 0, labelsDropped: 0, bytes: 0, ...extra });

	it("adds days, projects the month's end and compares with the plan", () => {
		const rows = [row("2026-11-01", "spans", "web", 100_000), row("2026-11-02", "spans", "api", 50_000, { received: 60_000, capped: 10_000 }), row("2026-11-03", "logs", "web", 1_000, { bytes: 2e9 }), row("2026-10-31", "spans", "web", 999)];
		const meter = buildUsageMeter(rows, now, { spansPerMonth: 1_000_000, logGbPerMonth: 10 });
		expect(meter.days).toHaveLength(11);
		expect(meter.since).toBe("2026-11-01");
		const spans = meter.signals.find((s) => s.signal === "spans")!;
		expect(spans).toMatchObject({ kept: 150_000, received: 160_000, capped: 10_000, included: 1_000_000, includedUnit: "records", usedPercent: 15 });
		// 150k over 10.5 days, for 30 days.
		expect(spans.projected).toBe(Math.round(150_000 + (150_000 / (10.5 * 86_400_000)) * (19.5 * 86_400_000)));
		const logs = meter.signals.find((s) => s.signal === "logs")!;
		expect(logs).toMatchObject({ included: 10, includedUnit: "gb", usedPercent: 20 });
		expect(meter.signals.find((s) => s.signal === "metrics")!.included).toBeNull();
		expect(meter.services[0]).toEqual({ service: "web", signal: "spans", kept: 100_000, received: 100_000 });
	});

	it("has no allowance outside a plan, and no projection in the first hour", () => {
		const meter = buildUsageMeter([], now, null);
		expect(meter.signals.every((s) => s.included === null && s.usedPercent === null)).toBe(true);
		expect(projectMonthEnd(10, new Date("2026-11-01T00:30:00Z"), null)).toBeNull();
	});
});

describe("cardinality view", () => {
	beforeEach(() => clearCardinalityCache());

	it("reads bounded windows with limits, bound parameters, and caches", async () => {
		const sqls: { sql: string; params: Record<string, unknown> }[] = [];
		const read: Read = async (sql, params) => {
			sqls.push({ sql, params });
			if (sql.includes("GROUP BY metric")) return [{ metric: "http.server.duration", series: 5000, points: 9 }];
			if (sql.includes("MetricName = {metric:String}")) return [{ label: "url.full", values: 4800, top: ["https://x/1"] }];
			if (sql.includes("otel_logs")) return null;
			return [{ label: "url.full", values: 4800, metrics: 1, top: [] }];
		};
		const view = await cardinalityView("db1", 1, new Set(), read, 1_000);
		expect(sqls.every((s) => /LIMIT \{limit:UInt16\}/.test(s.sql) && /INTERVAL \{hours:UInt8\} HOUR/.test(s.sql))).toBe(true);
		expect(sqls.every((s) => !s.sql.includes("http.server.duration"))).toBe(true);
		expect(view.partial).toBe(true);
		expect(view.metrics).toEqual([{ metric: "http.server.duration", type: "gauge", series: 15000, points: 27 }]);
		expect(view.suggestions).toEqual([{ signal: "metrics", metric: "http.server.duration", label: "url.full", values: 4800, reason: "values" }]);
		const count = sqls.length;
		await cardinalityView("db1", 1, new Set(), read, 2_000);
		expect(sqls.length).toBe(count);
		await cardinalityView("db1", 1, new Set(), read, 2_000 + CARDINALITY_LIMITS.cacheMs);
		expect(sqls.length).toBeGreaterThan(count);
		expect(boundedHours(48)).toBe(1);
		expect(boundedHours(6)).toBe(6);
	});

	it("does not suggest what is already dropped or protected", () => {
		const metrics = [{ metric: "m", type: "sum", series: 1, points: 1 }];
		const per = new Map([["m", [{ label: "le", values: 9999, metrics: 1, top: [] }, { label: "user.id", values: 9999, metrics: 1, top: [] }]]]);
		expect(buildSuggestions(metrics, per, [], new Set(["metrics|m|user.id"]))).toEqual([]);
	});
});

describe("collector section", () => {
	it("renders caps and label drops for the processor, and is off without them", () => {
		expect(ingestControlsSection(undefined, "shield360.ingest.controlled")).toEqual(["    ingest_controls:", "      enabled: false"]);
		const lines = ingestControlsSection({ caps: [cap({ dailyLimit: 1000, service: 'we"b' })], labels: [{ id: "l", signal: "logs", metric: "", label: "request.id", enabled: true }] }, "shield360.ingest.controlled");
		expect(lines).toContain('          service: "we\\"b"');
		expect(lines).toContain("          daily_limit: 1000");
		expect(lines).toContain('          label: "request.id"');
		const config = renderCollectorRemoteConfig(DEFAULT_INGEST_PIPELINE_POLICY, undefined, undefined, undefined, { caps: [cap({ dailyLimit: 5 })], labels: [] });
		expect(config).toContain("    ingest_controls:\n      enabled: true");
	});
});
