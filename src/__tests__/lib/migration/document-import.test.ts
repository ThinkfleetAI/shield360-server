jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { MigrationInputError, classify, parseExport, planExport } from "@/lib/migration/document";
import { applyAiTranslations, dashboardDefinition, importPlan, parseAiTranslations, parseSelection } from "@/lib/migration/import";
import { readAnswer, parseAiItems, validateAiExpr, translateWithAi } from "@/lib/migration/ai";
import { renderCollectorConfig, safeEndpoint } from "@/lib/migration/collector-config";
import { estimateBill, DATADOG_LIST_PRICES } from "@/lib/migration/bill";
import { DatadogPullError, apiBase, parsePullBody, pullFromDatadog } from "@/lib/migration/datadog-pull";
import { MIGRATION_MAX_BYTES, emptyDetected } from "@/lib/migration/types";
import { validateDefinition } from "@/lib/query-dashboards/validate";

// SHIELD: migration — upload limits and validation, planning, import, AI answers, collector config, the bill, the Datadog pull.

const dashboard = {
	title: "Web",
	widgets: [
		{ definition: { type: "timeseries", title: "Load", requests: [{ q: "avg:system.load.1{*} by {host}" }] }, layout: { x: 0, y: 0, width: 6, height: 2 } },
		{ definition: { type: "timeseries", title: "Smoothed", requests: [{ q: "ewma_10(avg:system.load.1{*})" }] }, layout: { x: 6, y: 0, width: 6, height: 2 } },
		{ definition: { type: "note", content: "x" } },
	],
};
const monitor = { name: "Load", type: "metric alert", query: "avg(last_5m):avg:system.load.1{*} > 4", options: { thresholds: { critical: 4 } } };
const slo = { name: "Avail", type: "metric", query: { numerator: "sum:trace.http.request.hits{service:web}.as_count() - sum:trace.http.request.errors{service:web}.as_count()", denominator: "sum:trace.http.request.hits{service:web}.as_count()" }, thresholds: [{ timeframe: "30d", target: 99.5 }] };

describe("upload limits and validation", () => {
	it("refuses empty, non-JSON, too large and too deep input", () => {
		const code = (f: () => unknown) => {
			try {
				f();
			} catch (e) {
				return e instanceof MigrationInputError ? e.status : -1;
			}
			return 0;
		};
		expect(code(() => parseExport(""))).toBe(400);
		expect(code(() => parseExport(42 as unknown))).toBe(400);
		expect(code(() => parseExport("{not json"))).toBe(400);
		expect(code(() => parseExport('"just a string"'))).toBe(400);
		expect(code(() => parseExport("x".repeat(MIGRATION_MAX_BYTES + 1)))).toBe(413);
		let deep = "0";
		for (let i = 0; i < 80; i++) deep = `[${deep}]`;
		expect(code(() => parseExport(deep))).toBe(400);
		expect(code(() => planExport(parseExport('{"hello": 1}')))).toBe(400);
	});

	it("reads dashboards, monitors and SLOs alone, in arrays and in list answers, and lists the rest", () => {
		const c = classify([dashboard, { monitors: [monitor] }, { data: [slo] }, { something: "else", name: "odd" }]);
		expect(c.dashboards).toHaveLength(1);
		expect(c.monitors).toHaveLength(1);
		expect(c.slos).toHaveLength(1);
		expect(c.skipped).toEqual([{ what: "odd", reason: expect.any(String) }]);
	});

	it("plans an export with counts by status", () => {
		const plan = planExport(parseExport(JSON.stringify({ dashboards: [dashboard], monitors: [monitor], slos: [slo] })));
		expect(plan.counts).toEqual({ ok: 3, review: 0, unsupported: 2 });
		expect(plan.detected.hostMetrics).toBe(true);
	});
});

describe("import", () => {
	const doc = JSON.stringify({ dashboards: [dashboard], monitors: [monitor], slos: [slo] });

	it("builds a dashboard the engine's validator accepts, leaving out unsupported panels with their reasons", () => {
		const plan = planExport(parseExport(doc));
		const { definition, skipped } = dashboardDefinition(plan.dashboards[0]);
		expect(definition.panels.map((p) => p.title)).toEqual(["Load"]);
		expect(skipped.map((s) => s.reason).join(" ")).toMatch(/ewma_10/);
		expect(skipped).toHaveLength(2);
		expect(() => validateDefinition(definition)).not.toThrow();
	});

	it("takes AI translations only when the engine accepts them, and marks them review", () => {
		const ai = parseAiTranslations({ "dd-0/w2#q1": "avg(system_cpu_load_average_1m)", "dd-0/w1#q1": "sum(", "bad id!": "up" });
		expect(Object.keys(ai)).toEqual(["dd-0/w2#q1"]);
		const plan = applyAiTranslations(planExport(parseExport(doc)), ai, []);
		const smoothed = plan.dashboards[0].panels[1];
		expect(smoothed).toMatchObject({ status: "review", queries: [{ ai: true, expr: "avg(system_cpu_load_average_1m)" }] });
		const { definition } = dashboardDefinition(plan.dashboards[0]);
		expect(definition.panels).toHaveLength(2);
		expect(definition.panels[1].description).toMatch(/translated by AI/);
	});

	it("saves the selection through the features' own create functions, each failing alone", async () => {
		const plan = planExport(parseExport(doc));
		const createDashboard = jest.fn(async () => ({ id: "d1" }));
		const createRule = jest.fn(async (b: Record<string, unknown>) => ({ id: "r1", name: String(b.name) }));
		const createSlo = jest.fn(async () => {
			throw Object.assign(new Error("No such service."), { status: 400 });
		});
		const result = await importPlan(plan, parseSelection({ dashboards: ["dd-0"], monitors: ["mon-0"], slos: ["slo-0"] }), { createDashboard, createRule, createSlo, canManageAlerts: true });
		expect(result.dashboards).toEqual([{ key: "dd-0", id: "d1", title: "Web", panels: 1, skipped: expect.any(Array) }]);
		expect(createRule).toHaveBeenCalledWith(expect.objectContaining({ type: "query_threshold", channelIds: [], enabled: true, params: expect.objectContaining({ threshold: 4 }) }));
		expect(result.rules).toEqual([{ id: "r1", name: "Load", monitor: "mon-0" }]);
		expect(result.failed).toEqual([{ what: "slo", name: "Avail", reason: "No such service." }]);
	});

	it("refuses rules and SLOs without alerts.manage, but still imports dashboards", async () => {
		const plan = planExport(parseExport(doc));
		const createRule = jest.fn();
		const result = await importPlan(plan, parseSelection({ dashboards: ["dd-0"], monitors: ["mon-0"] }), { createDashboard: async () => ({ id: "d1" }), createRule, createSlo: jest.fn(), canManageAlerts: false });
		expect(result.dashboards).toHaveLength(1);
		expect(createRule).not.toHaveBeenCalled();
		expect(result.failed[0].reason).toMatch(/manage alerts/);
	});

	it("bounds the selection", () => {
		expect(parseSelection({ dashboards: ["a", "a", 3, "x".repeat(65)] })).toEqual({ dashboards: ["a"], monitors: [], slos: [] });
		expect(parseSelection("nope")).toEqual({ dashboards: [], monitors: [], slos: [] });
	});
});

describe("the AI's part", () => {
	it("validates requests", () => {
		expect(() => parseAiItems({})).toThrow();
		expect(() => parseAiItems({ items: Array.from({ length: 21 }, (_, i) => ({ id: `a${i}`, dialect: "datadog", text: "x" })) })).toThrow(/20/);
		expect(() => parseAiItems({ items: [{ id: "a", dialect: "sql", text: "x" }] })).toThrow();
		expect(parseAiItems({ items: [{ id: "dd-0/w1#q1", dialect: "datadog", text: " avg:x{*} " }] })).toEqual([{ id: "dd-0/w1#q1", dialect: "datadog", text: "avg:x{*}" }]);
	});

	it("accepts only answers the engine accepts", () => {
		expect(validateAiExpr("sum(rate(spans_total[5m]))").expr).toBe("sum(rate(spans_total[5m]))");
		expect(validateAiExpr("`up`").expr).toBe("up");
		expect(validateAiExpr("label_replace(up, 'a', 'b', 'c', 'd')").expr).toBeNull();
		expect(validateAiExpr(42).expr).toBeNull();
		const items = [
			{ id: "a", dialect: "datadog" as const, text: "x" },
			{ id: "b", dialect: "datadog" as const, text: "y" },
			{ id: "c", dialect: "datadog" as const, text: "z" },
		];
		const answer = readAnswer('Here you go: {"a": "avg(up)", "b": "up or down", "c": null}', items);
		expect(answer.map((r) => r.expr)).toEqual(["avg(up)", null, null]);
	});

	it("runs through the analyst's task runner and reports a refusal", async () => {
		const run = jest.fn(async () => ({ status: "refused" as const, reason: "budget" as const }));
		const out = await translateWithAi({ organisationId: "o", databaseConfigId: "c" }, [{ id: "a", dialect: "datadog", text: "x" }], { run: run as never });
		expect(out).toEqual({ status: "refused", reason: expect.stringMatching(/budget/) });
		expect(run).toHaveBeenCalledWith(expect.objectContaining({ feature: "analyst.migration", maxSteps: 1 }));
	});
});

describe("collector config", () => {
	it("mirrors what the export collected, and never holds a key", () => {
		const detected = { ...emptyDetected(), hostMetrics: true, logs: true, kubernetes: true, customMetrics: ["checkout.orders"] };
		const yaml = renderCollectorConfig({ detected, endpoint: "https://app.example.com/some/path" });
		expect(yaml).toContain("hostmetrics:");
		expect(yaml).toContain("system.cpu.utilization:");
		expect(yaml).toContain("filelog:");
		expect(yaml).toContain("kubeletstats:");
		expect(yaml).toContain("# statsd:");
		expect(yaml).toContain('endpoint: "https://app.example.com/api/ingest/otlp"');
		expect(yaml).toContain("Bearer ${env:SHIELD360_API_KEY}");
		expect(yaml).toMatch(/receivers: \[otlp, hostmetrics, kubeletstats, k8s_cluster\]/);
		const bare = renderCollectorConfig({ detected: emptyDetected(), endpoint: "javascript:alert(1)" });
		expect(bare).not.toContain("hostmetrics:");
		expect(bare).toContain("https://YOUR-SHIELD360-HOST/api/ingest/otlp");
		expect(safeEndpoint("not a url")).toBe("https://YOUR-SHIELD360-HOST");
	});
});

describe("your bill", () => {
	it("uses the entered bill, else list prices, against the cheapest plan", () => {
		const est = estimateBill({ hosts: 10, apmHosts: 4, customMetrics: 1_500, logGb: 50 });
		const expected = 10 * DATADOG_LIST_PRICES.infraPerHost + 4 * DATADOG_LIST_PRICES.apmPerHost + 500 * DATADOG_LIST_PRICES.customMetricOverage + 50 * DATADOG_LIST_PRICES.logsPerGb;
		expect(est.datadog).toMatchObject({ source: "estimated", monthly: expected });
		// Ten computers, four apps, 50 GB of logs: Team $49 + 1 app $19 + 5 computers $35 + 40 GB of logs $20 = $123, below Business's $299.
		expect(est.shield360).toMatchObject({ tier: "team", monthly: 123 });
		expect(est.savings).toBe(Math.round((expected - 123) * 100) / 100);
		const entered = estimateBill({ monthlyBill: 5000, hosts: 2 });
		expect(entered.datadog).toMatchObject({ source: "entered", monthly: 5000 });
		expect(entered.shield360).toMatchObject({ tier: "free", monthly: 7 });
		expect(entered.observabilityPricePlaceholder).toBe(true);
		expect(estimateBill({}).savingsPercent).toBeNull();
	});
});

describe("Datadog pull", () => {
	const keys = { site: "datadoghq.eu", apiKey: "a".repeat(32), appKey: "b".repeat(40) };

	it("checks the site against the allow-list and the keys' shape", () => {
		expect(() => parsePullBody({ ...keys, site: "evil.example.com" })).toThrow(DatadogPullError);
		expect(() => parsePullBody({ ...keys, apiKey: "short" })).toThrow(DatadogPullError);
		expect(() => parsePullBody({ ...keys, dashboards: false, monitors: false, slos: false })).toThrow(DatadogPullError);
		expect(parsePullBody(keys)).toMatchObject({ site: "datadoghq.eu", dashboards: true });
		expect(apiBase("us3.datadoghq.com")).toBe("https://api.us3.datadoghq.com");
	});

	it("reads only from Datadog's API host, with the keys in headers, no redirects, and returns no keys", async () => {
		const calls: { url: string; init: RequestInit }[] = [];
		const fetchImpl = jest.fn(async (url: string, init: RequestInit) => {
			calls.push({ url, init });
			const body = url.endsWith("/api/v1/dashboard") ? { dashboards: [{ id: "abc-123" }, { id: "../etc" }] } : url.includes("/api/v1/dashboard/") ? dashboard : url.includes("/monitor") ? [monitor] : { data: [slo] };
			return new Response(JSON.stringify(body), { status: 200 });
		});
		const out = await pullFromDatadog(parsePullBody(keys), fetchImpl as never);
		expect(out.dashboards).toHaveLength(1);
		expect(calls.every((c) => c.url.startsWith("https://api.datadoghq.eu/api/v1/"))).toBe(true);
		expect(calls.every((c) => c.init.redirect === "error")).toBe(true);
		expect((calls[0].init.headers as Record<string, string>)["DD-API-KEY"]).toBe(keys.apiKey);
		expect(JSON.stringify(out)).not.toContain(keys.apiKey);
		expect(JSON.stringify(out)).not.toContain(keys.appKey);
	});

	it("says when Datadog refuses the keys, without repeating them", async () => {
		const fetchImpl = jest.fn(async () => new Response("{}", { status: 403 }));
		await expect(pullFromDatadog(parsePullBody(keys), fetchImpl as never)).rejects.toThrow(/refused the keys/);
		try {
			await pullFromDatadog(parsePullBody(keys), fetchImpl as never);
		} catch (e) {
			expect(String((e as Error).message)).not.toContain(keys.apiKey);
		}
	});
});
