jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { parsePromQl } from "@/lib/query/promql/parse";
import { planGrafanaDashboard, translateGrafanaExpr, preprocessGrafana } from "@/lib/migration/grafana";
import { planMonitor, planSlo, parseMetricMonitor, monitorWithAiQuery } from "@/lib/migration/datadog-monitor";
import { planDatadogDashboard } from "@/lib/migration/datadog-dashboard";
import { emptyDetected } from "@/lib/migration/types";
import { parseQueryThresholdParams } from "@/lib/alerts/rules/query-threshold-shared";

// SHIELD: migration — Grafana dashboards, Datadog dashboards, monitors → alert rules, SLOs.

describe("Grafana PromQL", () => {
	it("keeps Prometheus queries, writing the interval macros out", () => {
		const r = translateGrafanaExpr('sum by (job) (rate(http_requests_total{job="api"}[$__rate_interval]))', []);
		expect(r.expr).toBe('sum by (job) (rate(http_requests_total{job="api"}[5m]))');
		expect(() => parsePromQl(r.expr!)).not.toThrow();
	});

	it("makes variables dashboard variables and writes constants out", () => {
		const vars = [
			{ name: "job", ours: "job" },
			{ name: "Instance", ours: "instance" },
			{ name: "cluster", ours: null, constant: "prod" },
		];
		expect(preprocessGrafana('up{job=~"$job", instance=~"${Instance:regex}", cluster="$cluster"}', vars, [])).toBe('up{job=~"$job", instance=~"$instance", cluster="prod"}');
		expect(preprocessGrafana('up{job=~"[[job]]"}', vars, [])).toBe('up{job=~"$job"}');
	});

	it("drops a matcher on a variable with nothing to choose, and says so", () => {
		const notes: string[] = [];
		expect(preprocessGrafana('up{job="api", node=~"$node"}', [{ name: "node", ours: null }], notes)).toBe('up{job="api"}');
		expect(notes.join(" ")).toMatch(/\$node/);
	});

	it("renames node_exporter metrics to hostmetrics", () => {
		const r = translateGrafanaExpr('100 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100', []);
		expect(r.expr).toBe('100 - avg by ("host.name") (rate(system_cpu_time{state="idle"}[5m])) * 100');
		expect(() => parsePromQl(r.expr!)).not.toThrow();
		expect(r.notes.join(" ")).toMatch(/node_exporter/);
		expect(translateGrafanaExpr("node_load1", []).expr).toBe("system_cpu_load_average_1m");
	});

	it("refuses what the engine does not support, with its reason, and offers it to the AI", () => {
		const r = translateGrafanaExpr('label_replace(up, "x", "$1", "job", "(.*)")', []);
		expect(r.expr).toBeNull();
		expect(r.reason).toMatch(/refused/);
		expect(r.aiCandidate).toBe(true);
		expect(translateGrafanaExpr("a or b", []).expr).toBeNull();
	});
});

describe("Grafana dashboards", () => {
	const dashboard = {
		dashboard: {
			title: "API",
			templating: {
				list: [
					{ name: "job", type: "query", query: "label_values(up, job)", multi: true, includeAll: true },
					{ name: "env", type: "custom", query: "prod,staging" },
					{ name: "ds", type: "datasource" },
				],
			},
			panels: [
				{ id: 1, type: "timeseries", title: "Requests", gridPos: { x: 0, y: 0, w: 12, h: 8 }, targets: [{ refId: "A", expr: 'sum(rate(http_requests_total{job=~"$job"}[$__rate_interval]))', legendFormat: "{{job}}" }], fieldConfig: { defaults: { unit: "reqps" } } },
				{ id: 2, type: "stat", title: "Up", gridPos: { x: 12, y: 0, w: 12, h: 8 }, targets: [{ refId: "A", expr: "sum(up)" }], options: { reduceOptions: { calcs: ["lastNotNull"] } }, fieldConfig: { defaults: { thresholds: { steps: [{ color: "green", value: null }, { color: "red", value: 1 }] } } } },
				{ type: "row", title: "More", panels: [{ id: 3, type: "logs", title: "Logs", targets: [{ refId: "A", expr: '{app="api"} |= "error"', datasource: { type: "loki" } }] }] },
				{ id: 4, type: "text", title: "Notes" },
				{ id: 5, type: "table", title: "Weird", targets: [{ refId: "A", expr: "label_replace(up, \"a\", \"b\", \"c\", \"d\")" }] },
			],
		},
	};

	it("maps panels, grid, units, thresholds and variables; lists the rest with reasons", () => {
		const plan = planGrafanaDashboard(dashboard, 0, emptyDetected());
		expect(plan.title).toBe("API");
		expect(plan.variables.map((v) => v.name)).toEqual(["job", "env"]);
		expect(plan.variables[0]).toMatchObject({ kind: "query", source: "up", labelKey: "job", multi: true });
		const [requests, up, logs, text, weird] = plan.panels;
		expect(requests).toMatchObject({ status: "ok", viz: "timeseries", grid: { x: 0, y: 0, w: 6, h: 8 }, options: { unit: "reqps", legend: "{{job}}" } });
		expect(requests.queries[0].expr).toBe('sum(rate(http_requests_total{job=~"$job"}[5m]))');
		expect(up).toMatchObject({ status: "ok", viz: "stat", options: { reduce: "last", thresholds: [{ value: 1, color: "error" }] } });
		expect(logs.status).toBe("unsupported");
		expect(text).toMatchObject({ status: "unsupported" });
		expect(text.reason).toMatch(/Text/);
		expect(weird.status).toBe("unsupported");
		expect(weird.queries[0].aiCandidate).toBe(true);
	});
});

describe("Datadog dashboards", () => {
	const raw = {
		title: "Web",
		layout_type: "ordered",
		template_variables: [{ name: "env", prefix: "env", available_values: ["prod", "staging"], default: "prod" }],
		widgets: [
			{ definition: { type: "timeseries", title: "CPU", requests: [{ q: "avg:system.cpu.user{$env} by {host}", display_type: "line" }] }, layout: { x: 0, y: 0, width: 4, height: 2 } },
			{
				definition: {
					type: "query_value",
					title: "Error rate",
					precision: 2,
					requests: [
						{
							response_format: "scalar",
							queries: [
								{ data_source: "metrics", name: "query1", query: "sum:trace.http.request.errors{service:web}.as_count()", aggregator: "sum" },
								{ data_source: "metrics", name: "query2", query: "sum:trace.http.request.hits{service:web}.as_count()", aggregator: "sum" },
							],
							formulas: [{ formula: "query1 / query2 * 100", number_format: { unit: { type: "canonical_unit", unit_name: "percent" } } }],
							conditional_formats: [{ comparator: ">", value: 5, palette: "white_on_red" }],
						},
					],
				},
				layout: { x: 4, y: 0, width: 4, height: 2 },
			},
			{ definition: { type: "group", title: "Logs", widgets: [{ definition: { type: "timeseries", title: "Errors", requests: [{ queries: [{ data_source: "logs", name: "q", search: { query: "service:web status:error" }, compute: { aggregation: "count" }, group_by: [{ facet: "service" }] }], display_type: "bars" }] }, layout: { x: 0, y: 0, width: 6, height: 2 } }] }, layout: { x: 0, y: 2, width: 12, height: 3 } },
			{ definition: { type: "note", content: "hello" } },
			{ definition: { type: "timeseries", title: "Smoothed", requests: [{ q: "ewma_10(avg:system.load.1{*})" }] } },
			{ definition: { type: "hostmap", requests: { fill: { q: "avg:system.cpu.user{*} by {host}" } } } },
		],
	};

	it("maps widgets, formulas, variables, groups and logs; lists the rest", () => {
		const detected = emptyDetected();
		const plan = planDatadogDashboard(raw, 0, detected);
		expect(plan.variables).toEqual([{ name: "env", label: "env", kind: "custom", values: ["prod", "staging"], multi: false, includeAll: true }]);
		const [cpu, rate, logs, note, smoothed, hostmap] = plan.panels;
		expect(cpu).toMatchObject({ status: "ok", viz: "timeseries", options: { unit: "percent" }, grid: { x: 0, y: 0, w: 4, h: 8 } });
		expect(cpu.queries[0].expr).toBe('avg by ("host.name") (system_cpu_utilization{state="user", "deployment.environment"="$env"}) * 100');
		expect(rate).toMatchObject({ viz: "stat", options: { unit: "percent", decimals: 2, reduce: "sum", thresholds: [{ value: 5, color: "error" }] } });
		expect(rate.queries.every((q) => q.hidden)).toBe(true);
		expect(rate.formulas[0].expr).toBe("(query1 / query2) * 100");
		expect(rate.status).toBe("review");
		expect(logs).toMatchObject({ status: "ok", viz: "bar", grid: { x: 0, y: 8 } });
		expect(logs.queries[0].expr).toBe('sum by (service) (increase(log_records_total{service="web", severity="error"}[5m]))');
		expect(note.status).toBe("unsupported");
		expect(smoothed).toMatchObject({ status: "unsupported" });
		expect(smoothed.queries[0].aiCandidate).toBe(true);
		expect(hostmap.reason).toMatch(/Host maps/);
		expect(detected).toMatchObject({ hostMetrics: true, apm: true, logs: true });
	});
});

describe("Datadog monitors → query-threshold rules", () => {
	it("maps a metric monitor with critical and warning thresholds", () => {
		const item = planMonitor(
			{ name: "High CPU", type: "metric alert", query: "avg(last_5m):avg:system.cpu.user{env:prod} by {host} > 90", options: { thresholds: { critical: 90, warning: 80 }, renotify_interval: 30, notify_no_data: true } },
			0,
			emptyDetected()
		);
		expect(item.status).toBe("ok");
		expect(item.rules).toHaveLength(2);
		expect(item.rules[0]).toMatchObject({
			type: "query_threshold",
			severity: "critical",
			cooldownMinutes: 30,
			params: { reduce: "avg", windowMinutes: 5, op: ">", threshold: 90, expr: 'avg by ("host.name") (system_cpu_utilization{state="user", "deployment.environment"="prod"}) * 100' },
		});
		expect(item.rules[1]).toMatchObject({ severity: "warning", params: { threshold: 80 } });
		expect(item.notes.join(" ")).toMatch(/No-data/);
		expect(item.notes.join(" ")).toMatch(/per group/);
		for (const rule of item.rules) expect(parseQueryThresholdParams(rule.params)[0]).toBeNull();
	});

	it("reads windows, aggregations and comparisons", () => {
		const p = parseMetricMonitor("sum(last_1h):sum:trace.http.request.errors{service:web}.as_count() >= 100");
		expect(p).toMatchObject({ reduce: "sum", windowMinutes: 60, op: ">=", threshold: 100, expr: 'sum(increase(spans_total{kind="server", service="web", status="error"}[1m]))' });
		expect(parseMetricMonitor("min(last_1d):avg:system.disk.in_use{*} by {host} < 0.1")).toMatchObject({ reduce: "min", windowMinutes: 1440, op: "<" });
	});

	it("maps log count monitors", () => {
		const item = planMonitor({ name: "Errors", type: "log alert", query: 'logs("service:web status:error").index("*").rollup("count").by("service").last("10m") > 50', options: { thresholds: { critical: 50 } } }, 1, emptyDetected());
		expect(item.status).toBe("ok");
		expect(item.rules[0].params).toMatchObject({ reduce: "sum", windowMinutes: 10, threshold: 50, expr: 'sum by (service) (increase(log_records_total{service="web", severity="error"}[1m]))' });
	});

	it("lists unsupported monitors with the reason", () => {
		const cases: [Record<string, unknown>, RegExp][] = [
			[{ name: "a", type: "service check", query: '"http.can_connect".over("*").last(2).count_by_status()' }, /uptime monitor/],
			[{ name: "b", type: "composite", query: "123 && 456" }, /Composite/],
			[{ name: "c", type: "metric alert", query: "change(avg(last_5m),last_5m):avg:system.load.1{*} > 2" }, /two windows/],
			[{ name: "d", type: "metric alert", query: "avg(last_5m):cumsum(avg:system.load.1{*}) > 2" }, /cumsum/],
			[{ name: "e", type: "metric alert", query: "avg(last_9d):avg:system.load.1{*} > 2" }, /window/],
			[{ name: "f", type: "synthetics alert", query: "x" }, /uptime/],
		];
		for (const [raw, reason] of cases) {
			const item = planMonitor(raw, 0, emptyDetected());
			expect(item.status).toBe("unsupported");
			expect(item.reason).toMatch(reason);
		}
	});

	it("rebuilds a monitor from an AI translation, always as review", () => {
		const item = monitorWithAiQuery({ name: "x", type: "metric alert", query: "avg(last_15m):cumsum(avg:system.load.1{*}) > 2" }, 3, "avg(system_cpu_load_average_1m)");
		expect(item).toMatchObject({ status: "review", query: { ai: true }, rules: [{ params: { expr: "avg(system_cpu_load_average_1m)", windowMinutes: 15, op: ">", threshold: 2 } }] });
	});
});

describe("Datadog SLOs", () => {
	it("maps a metric SLO of hits less errors over hits to availability", () => {
		const item = planSlo(
			{
				name: "Web availability",
				type: "metric",
				query: { numerator: "sum:trace.http.request.hits{service:web}.as_count() - sum:trace.http.request.errors{service:web}.as_count()", denominator: "sum:trace.http.request.hits{service:web}.as_count()" },
				thresholds: [{ timeframe: "30d", target: 99.9 }],
			},
			0
		);
		expect(item).toMatchObject({ status: "ok", slo: { service: "web", indicator: "availability", target: 99.9, windowDays: 30 } });
	});

	it("maps a latency time-slice SLO for review and lists the rest", () => {
		const latency = planSlo(
			{ name: "Fast", type: "time_slice", sli_specification: { time_slice: { query: { queries: [{ query: "p95:trace.http.request.duration{service:web}" }] }, comparator: "<", threshold: 0.3 } }, thresholds: [{ timeframe: "7d", target: 99 }] },
			1
		);
		expect(latency).toMatchObject({ status: "review", slo: { indicator: "latency", latencyThresholdMs: 300, windowDays: 7, target: 99 } });
		expect(planSlo({ name: "m", type: "monitor", monitor_ids: [1], thresholds: [{ timeframe: "7d", target: 99 }] }, 2).status).toBe("unsupported");
		expect(planSlo({ name: "r", type: "metric", query: { numerator: "sum:a{*}", denominator: "sum:b{*}" }, thresholds: [{ timeframe: "7d", target: 99 }] }, 3).reason).toMatch(/good requests/);
	});
});
