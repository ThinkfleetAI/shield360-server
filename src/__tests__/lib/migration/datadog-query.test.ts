jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));

import { parsePromQl } from "@/lib/query/promql/parse";
import { parseQueryRequest } from "@/lib/query/run";
import { Unmapped, parseScope, splitQueries, translateDatadogQuery } from "@/lib/migration/datadog-query";

// SHIELD: migration — Datadog metric queries → the query engine's PromQL.
// Every golden translation must also be accepted by the engine's own parser
// and request validator.

const t = (q: string, options?: Parameters<typeof translateDatadogQuery>[1]) => translateDatadogQuery(q, options).expr;

function accepted(expr: string) {
	expect(() => parsePromQl(expr)).not.toThrow();
	expect(() => parseQueryRequest({ queries: [{ name: "q", expr }] })).not.toThrow();
}

const GOLDEN: [string, string][] = [
	// Host metrics: OTel names, fixed state matchers, the percentage scale.
	["avg:system.cpu.user{*}", 'avg(system_cpu_utilization{state="user"}) * 100'],
	["avg:system.cpu.user{env:prod} by {host}", 'avg by ("host.name") (system_cpu_utilization{state="user", "deployment.environment"="prod"}) * 100'],
	["max:system.cpu.idle{host:web-1,env:prod} by {host}", 'max by ("host.name") (system_cpu_utilization{state="idle", "host.name"="web-1", "deployment.environment"="prod"}) * 100'],
	["avg:system.load.1{*} by {host}", 'avg by ("host.name") (system_cpu_load_average_1m)'],
	["sum:system.mem.used{env:prod}", 'sum(system_memory_usage{state="used", "deployment.environment"="prod"})'],
	["avg:system.mem.total{*} by {host}", 'avg by ("host.name") (sum by ("host.name") (system_memory_usage))'],
	["max:system.disk.in_use{device:/dev/sda1} by {host,device}", 'max by ("host.name", device) (system_filesystem_utilization{device="/dev/sda1"})'],
	// Rates of OTel counters.
	["sum:system.net.bytes_rcvd{*} by {host}", 'sum by ("host.name") (rate(system_network_io{direction="receive"}[5m]))'],
	["sum:system.io.rkb_s{*}", 'sum(rate(system_disk_io{direction="read"}[5m])) * 0.0009765625'],
	// Rollups.
	["avg:system.cpu.user{*}.rollup(max, 60)", 'avg(max_over_time(system_cpu_utilization{state="user"}[1m])) * 100'],
	["avg:system.load.5{*}.rollup(avg, 3600)", "avg(avg_over_time(system_cpu_load_average_5m[1h]))"],
	["max:system.load.15{*}.rollup(120)", "max(avg_over_time(system_cpu_load_average_15m[2m]))"],
	// Negation, wildcards, IN, OR on one tag.
	["avg:system.cpu.user{!env:staging}", 'avg(system_cpu_utilization{state="user", "deployment.environment"!="staging"}) * 100'],
	["avg:system.cpu.user{host:web-*}", 'avg(system_cpu_utilization{state="user", "host.name"=~"web-.*"}) * 100'],
	["avg:system.cpu.user{env IN (prod, staging)}", 'avg(system_cpu_utilization{state="user", "deployment.environment"=~"prod|staging"}) * 100'],
	["avg:system.cpu.user{env NOT IN (dev)}", 'avg(system_cpu_utilization{state="user", "deployment.environment"!~"dev"}) * 100'],
	["avg:system.cpu.user{(host:a OR host:b)}", 'avg(system_cpu_utilization{state="user", "host.name"=~"a|b"}) * 100'],
	["avg:system.cpu.user{env:prod AND NOT host:db}", 'avg(system_cpu_utilization{state="user", "deployment.environment"="prod", "host.name"!="db"}) * 100'],
	// APM: spans_total and the duration sources.
	["sum:trace.http.request.hits{service:web}.as_count()", 'sum(increase(spans_total{kind="server", service="web"}[5m]))'],
	["sum:trace.http.request.hits{service:web,env:prod} by {resource_name}", 'sum by (operation) (rate(spans_total{kind="server", service="web", environment="prod"}[5m]))'],
	["sum:trace.flask.request.errors{service:api}.as_count()", 'sum(increase(spans_total{kind="server", service="api", status="error"}[5m]))'],
	[
		"avg:trace.http.request.duration{service:web} by {service}",
		'sum by (service) (rate(span_duration_seconds_sum{kind="server", service="web"}[5m])) / sum by (service) (rate(span_duration_seconds_count{kind="server", service="web"}[5m]))',
	],
	["p95:trace.http.request.duration{service:web}", 'histogram_quantile(0.95, sum by (le) (rate(span_duration_seconds_bucket{kind="server", service="web"}[5m])))'],
	["avg:trace.http.request.duration.by.service.99p{service:web}", 'histogram_quantile(0.99, sum by (le) (rate(span_duration_seconds_bucket{kind="server", service="web"}[5m])))'],
	// Arithmetic between queries and with numbers.
	[
		"sum:trace.http.request.errors{service:web}.as_count() / sum:trace.http.request.hits{service:web}.as_count() * 100",
		'(sum(increase(spans_total{kind="server", service="web", status="error"}[5m])) / sum(increase(spans_total{kind="server", service="web"}[5m]))) * 100',
	],
	["100 - avg:system.cpu.idle{*}", '100 - (avg(system_cpu_utilization{state="idle"}) * 100)'],
	["(avg:system.load.1{*} + avg:system.load.5{*}) / 2", "(avg(system_cpu_load_average_1m) + avg(system_cpu_load_average_5m)) / 2"],
	// Functions.
	["abs(avg:system.load.1{*})", "abs(avg(system_cpu_load_average_1m))"],
	["log10(sum:system.net.bytes_sent{*})", 'log10(sum(rate(system_network_io{direction="transmit"}[5m])))'],
	["top(avg:system.cpu.user{*} by {host}, 10, 'mean', 'desc')", 'topk(10, avg by ("host.name") (system_cpu_utilization{state="user"}) * 100)'],
	["top(avg:system.load.1{*} by {host}, 5, 'max', 'asc')", 'bottomk(5, avg by ("host.name") (system_cpu_load_average_1m))'],
	["top5_max(avg:system.load.1{*} by {host})", 'topk(5, avg by ("host.name") (system_cpu_load_average_1m))'],
	["clamp_max(avg:system.load.1{*}, 10)", "clamp_max(avg(system_cpu_load_average_1m), 10)"],
	["week_before(sum:system.net.bytes_rcvd{*})", 'sum(rate(system_network_io{direction="receive"}[5m] offset 1w))'],
	["timeshift(sum:trace.http.request.hits{service:web}.as_count(), -3600)", 'sum(increase(spans_total{kind="server", service="web"}[5m] offset 1h))'],
	["per_minute(sum:trace.http.request.hits{service:web})", 'sum(rate(spans_total{kind="server", service="web"}[5m])) * 60'],
	// Custom (DogStatsD) metrics keep their names and tags.
	["sum:checkout.orders{env:prod,region:us-east-1}.as_count()", 'sum(increase(checkout_orders{"deployment.environment"="prod", "cloud.region"="us-east-1"}[5m]))'],
	["avg:queue.depth{queue:emails} by {queue}", 'avg by (queue) (queue_depth{queue="emails"})'],
	["sum:api.requests{*}.as_rate()", "sum(rate(api_requests[5m]))"],
	["p99:payment.latency{service:pay}", 'histogram_quantile(0.99, sum by (le) (rate(payment_latency_bucket{"service.name"="pay"}[5m])))'],
	// Kubernetes.
	["sum:kubernetes.memory.usage{kube_namespace:prod} by {pod_name}", 'sum by ("k8s.pod.name") (k8s_pod_memory_usage{"k8s.namespace.name"="prod"})'],
];

describe("Datadog query → PromQL (golden)", () => {
	it.each(GOLDEN)("%s", (dd, promql) => {
		const out = t(dd);
		expect(out).toBe(promql);
		accepted(out);
	});

	it("covers by-grouping, rollups, arithmetic, functions and every target kind", () => {
		expect(GOLDEN.length).toBeGreaterThanOrEqual(40);
	});
});

describe("Datadog query translation details", () => {
	it("uses the window it is given (monitors read one-minute windows)", () => {
		expect(t("sum:trace.http.request.hits{service:web}.as_count()", { windowSeconds: 60 })).toBe('sum(increase(spans_total{kind="server", service="web"}[1m]))');
	});

	it("notes approximations so the item is reviewed", () => {
		const r = translateDatadogQuery("avg:system.mem.pct_usable{*}");
		expect(r.notes.some((n) => n.approximate)).toBe(true);
		const exact = translateDatadogQuery("avg:system.load.1{*}");
		expect(exact.notes.some((n) => n.approximate)).toBe(false);
		expect(translateDatadogQuery("top(avg:system.load.1{*} by {host}, 3, 'mean', 'desc')").notes.some((n) => n.approximate)).toBe(true);
	});

	it("writes template variables as dashboard variables and drops ones with nothing to choose", () => {
		const variables = [
			{ name: "env", prefix: "env", ours: "env" },
			{ name: "Host", prefix: "host", ours: "" },
		];
		expect(t("avg:system.load.1{$env} by {host}", { variables })).toBe('avg by ("host.name") (system_cpu_load_average_1m{"deployment.environment"="$env"})');
		expect(t("avg:system.load.1{env:$env.value,$Host}", { variables })).toBe('avg(system_cpu_load_average_1m{"deployment.environment"="$env"})');
	});

	it("formulas reference the queries by name", () => {
		expect(t("query1 / query2 * 100", { refs: new Set(["query1", "query2"]) })).toBe("(query1 / query2) * 100");
		expect(t("abs(a - b)", { refs: new Set(["a", "b"]) })).toBe("abs(a - b)");
	});

	it("lists every metric it reads", () => {
		expect(translateDatadogQuery("avg:system.load.1{*} + sum:checkout.orders{*}").metrics.sort()).toEqual(["checkout.orders", "system.load.1"]);
	});

	it("escapes values safely", () => {
		const out = t("avg:queue.depth{queue:a\\b}");
		expect(out).toBe('avg(queue_depth{queue="a\\\\b"})');
		accepted(out);
	});
});

describe("Datadog query: what cannot be mapped is refused with a reason", () => {
	const refused: [string, RegExp][] = [
		["cumsum(sum:api.requests{*})", /cumsum/],
		["anomalies(avg:system.load.1{*}, 'basic', 2)", /anomalies/],
		["ewma_5(avg:system.load.1{*})", /ewma_5/],
		["avg:system.cpu.user{env:prod OR host:a}", /OR/],
		["avg:system.cpu.user{production}", /key/],
		["sum:trace.http.request.hits{http.status_code:500}", /http\.status_code/],
		["avg:trace.http.request.apdex{service:web}", /Apdex/],
		["avg:system.load.1{$missing}", /\$missing/],
		["avg:system.load.1{*}.rollup(percentile, 60)", /rollup/],
		["avg:system.load.1{", /could not be read/],
		["", /empty/],
	];
	it.each(refused)("%s", (q, reason) => {
		let err: unknown;
		try {
			translateDatadogQuery(q);
		} catch (e) {
			err = e;
		}
		expect(err).toBeInstanceOf(Unmapped);
		expect((err as Unmapped).reason).toMatch(reason);
	});

	it("marks what the AI must not be offered", () => {
		try {
			translateDatadogQuery("avg:trace.http.request.apdex{service:web}");
		} catch (e) {
			expect((e as Unmapped).aiCandidate).toBe(false);
		}
		try {
			translateDatadogQuery("cumsum(sum:api.requests{*})");
		} catch (e) {
			expect((e as Unmapped).aiCandidate).toBe(true);
		}
	});
});

describe("scopes and legacy requests", () => {
	it("reads scopes", () => {
		expect(parseScope("*")).toEqual([]);
		expect(parseScope("env:prod,!host:a")).toEqual([
			{ key: "env", op: "=", value: "prod" },
			{ key: "host", op: "!=", value: "a" },
		]);
		expect(parseScope("url:http://x/y")).toEqual([{ key: "url", op: "=", value: "http://x/y" }]);
	});

	it("splits a legacy q into its queries", () => {
		expect(splitQueries("avg:a{x:1,y:2} by {h}, sum:b{*}")).toEqual(["avg:a{x:1,y:2} by {h}", "sum:b{*}"]);
		expect(splitQueries("top(avg:a{*} by {h}, 5, 'mean', 'desc')")).toHaveLength(1);
	});
});
