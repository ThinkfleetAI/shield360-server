/**
 * @jest-environment node
 *
 * SHIELD: infrastructure — the Kubernetes tab (nodes, namespaces, workloads,
 * pods) and the host, node and pod details bind every value a person chose,
 * bound every read by time and LIMIT, name the workload from the telemetry
 * before guessing it from the pod name, and (with CLICKHOUSE_TEST_URL) run on
 * a real ClickHouse with the exporter's own tables.
 */
const mockRead = jest.fn();
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: (...a: unknown[]) => mockRead(...a) }));
jest.mock("@/lib/platform/clickhouse/errors", () => ({ isMissingTable: (err: unknown) => String(err).includes("UNKNOWN_TABLE") }));
const mockSpans = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: async () => ({ table: "db.otel_traces", where: "1 = 1" }),
	queryScopedTracesSql: (...a: unknown[]) => mockSpans(...a),
}));

import {
	DETAIL_ROWS,
	DETAIL_WINDOW_MS,
	MAX_PODS,
	WORKLOAD_LOOKUP_MS,
	buildDetailEventsQuery,
	buildDetailLogsQuery,
	buildNodePodsQuery,
	buildDetailSpansQuery,
	buildGaugeSeriesQuery,
	buildNetworkSeriesQuery,
	buildNodesQuery,
	buildPodsQuery,
	buildWorkloadLookupQuery,
} from "@/lib/infrastructure/kube-sql";
import { inferWorkload, infraDetail, kubeOverview, rollUp, workloadServices } from "@/lib/infrastructure/kube-read";
import { parseDetailRequest } from "@/lib/infrastructure/detail-request";
import { otelTableQueries } from "@/lib/platform/otlp/schema";
import { tabsFor, type KubePod } from "@/lib/infrastructure/shared";

const NOW = new Date("2026-11-03T12:00:00Z");
const HOUR = { since: new Date(NOW.getTime() - 3_600_000), until: NOW };
const WEEK = { since: new Date(NOW.getTime() - 30 * 86_400_000), until: NOW };
const EVIL = "x' OR 1=1 --";

beforeEach(() => {
	mockRead.mockReset();
	mockSpans.mockReset();
});

describe("queries", () => {
	it("bind the target and never splice it into SQL", () => {
		const pod = { kind: "pod" as const, name: EVIL, namespace: EVIL };
		for (const q of [
			buildGaugeSeriesQuery(pod, ["k8s.pod.cpu.usage"], HOUR, 60),
			buildNetworkSeriesQuery(pod, "k8s.pod.network.io", HOUR, 60),
			buildDetailLogsQuery(pod, HOUR),
			buildDetailSpansQuery("otel_traces", pod, HOUR),
			buildDetailEventsQuery(pod, HOUR),
			buildWorkloadLookupQuery(HOUR, [EVIL]),
		]) {
			expect(q.sql).not.toContain("1=1");
			expect(Object.values(q.params)).toContainEqual(expect.anything());
			expect(JSON.stringify(q.params)).toContain("OR 1=1");
			expect(q.sql).toMatch(/LIMIT \d+$/);
		}
	});

	it("bound the window: metrics a week, detail lists a day, the workload lookup six hours", () => {
		const since = (q: { params: Record<string, unknown> }) => Math.min(...Object.values(q.params).filter((v): v is number => typeof v === "number" && v > 1e9));
		expect(NOW.getTime() - since(buildPodsQuery(WEEK))).toBeLessThanOrEqual(7 * 86_400_000);
		expect(NOW.getTime() - since(buildNodesQuery(WEEK))).toBeLessThanOrEqual(7 * 86_400_000);
		expect(NOW.getTime() / 1000 - since(buildDetailLogsQuery({ kind: "host", name: "h" }, WEEK))).toBeLessThanOrEqual(DETAIL_WINDOW_MS / 1000);
		expect(NOW.getTime() - since(buildDetailSpansQuery("t", { kind: "host", name: "h" }, WEEK))).toBeLessThanOrEqual(DETAIL_WINDOW_MS);
		expect(NOW.getTime() / 1000 - since(buildDetailEventsQuery({ kind: "node", name: "n" }, WEEK))).toBeLessThanOrEqual(DETAIL_WINDOW_MS / 1000);
		expect(NOW.getTime() / 1000 - since(buildWorkloadLookupQuery(WEEK, ["p"]))).toBeLessThanOrEqual(WORKLOAD_LOOKUP_MS / 1000);
	});

	it("read logs without events, and events only", () => {
		expect(buildDetailLogsQuery({ kind: "host", name: "h" }, HOUR).sql).toContain("['log.source'] != 'k8s_event'");
		const events = buildDetailEventsQuery({ kind: "pod", name: "p", namespace: "n" }, HOUR).sql;
		expect(events).toContain("['log.source'] = 'k8s_event'");
		expect(events).toContain("= 'Pod'");
		expect(buildDetailEventsQuery({ kind: "host", name: "h" }, HOUR).sql).toContain("= 'Node'");
	});

	it("read spans from the scope's own table, requests only", () => {
		const q = buildDetailSpansQuery("tenant.otel_traces", { kind: "node", name: "n" }, HOUR);
		expect(q.sql).toContain("FROM tenant.otel_traces");
		expect(q.sql).toContain("ParentSpanId = ''");
		expect(q.sql).toContain(`LIMIT ${DETAIL_ROWS}`);
	});
});

describe("workloads", () => {
	it("are guessed from generated pod names only when nothing names them", () => {
		expect(inferWorkload("checkout-7d9f8b6c4d-x2k9p")).toEqual({ kind: "Deployment", name: "checkout", inferred: true });
		expect(inferWorkload("report-29000000-abcde")).toEqual({ kind: "CronJob", name: "report", inferred: true });
		expect(inferWorkload("postgres-0")).toEqual({ kind: "StatefulSet", name: "postgres", inferred: true });
		expect(inferWorkload("fluent-bit-x7k2p")).toEqual({ kind: null, name: "fluent-bit", inferred: true });
		expect(inferWorkload("standalone")).toBeNull();
	});

	it("roll pods up into namespaces and workloads, counting only reporting pods' usage", () => {
		const pod = (over: Partial<KubePod>): KubePod => ({
			uid: Math.random().toString(),
			name: "p",
			namespace: "shop",
			node: "n1",
			cluster: "",
			workload: { kind: "Deployment", name: "web", inferred: false },
			cpuCores: 0.5,
			memoryBytes: 100,
			lastSeen: null,
			reporting: true,
			...over,
		});
		const { namespaces, workloads } = rollUp([pod({}), pod({}), pod({ reporting: false }), pod({ namespace: "ops", workload: null })]);
		expect(namespaces).toEqual([
			{ name: "shop", pods: 3, workloads: 1, cpuCores: 1, memoryBytes: 200 },
			{ name: "ops", pods: 1, workloads: 0, cpuCores: 0.5, memoryBytes: 100 },
		]);
		expect(workloads).toEqual([{ namespace: "shop", kind: "Deployment", name: "web", inferred: false, pods: 3, cpuCores: 1, memoryBytes: 200 }]);
	});
});

describe("kubeOverview", () => {
	it("names workloads from metrics, then container logs, then the pod name; counts pods per node", async () => {
		mockRead.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("FROM otel_logs")) return { data: [{ namespace: "shop", pod: "api-abcdef12-zz9zz", deployment: "api" }] };
			if (query.includes("GROUP BY uid"))
				return {
					data: [
						{ uid: "1", pod: "web-1", namespace: "shop", node: "n1", statefulset: "web", cpuCores: 0.2, memoryBytes: 10, lastSeen: "2026-11-03 11:59:00.000000000", reporting: 1 },
						{ uid: "2", pod: "api-abcdef12-zz9zz", namespace: "shop", node: "n1", cpuCores: 0.1, memoryBytes: 5, lastSeen: "2026-11-03 11:59:00", reporting: 1 },
						{ uid: "3", pod: "db-0", namespace: "data", node: "n2", cpuCores: null, memoryBytes: 1, lastSeen: "2026-11-03 11:00:00", reporting: 0 },
					],
				};
			return { data: [{ node: "n1", cpuCores: 1.5, memoryBytes: 300, memoryAvailable: 700, diskBytes: 50, diskCapacity: 100, lastSeen: "2026-11-03 11:59:00", reporting: 1 }] };
		});
		const out = await kubeOverview("cfg_a", "1h", NOW);
		expect(out.pods.map((p) => p.workload)).toEqual([
			{ kind: "StatefulSet", name: "web", inferred: false },
			{ kind: "Deployment", name: "api", inferred: false },
			{ kind: "StatefulSet", name: "db", inferred: true },
		]);
		expect(out.nodes).toEqual([
			expect.objectContaining({ name: "n1", memory: 0.3, disk: 0.5, pods: 2 }),
			// n2 has no node metrics; its pod is not reporting, so it is not listed either.
		]);
		expect(out.truncated).toBe(false);
		// Every read went to the caller's own config.
		for (const call of mockRead.mock.calls) expect(call[2]).toBe("cfg_a");
	});

	it("reads a database no metric reached as empty, and says when the pod list is cut", async () => {
		mockRead.mockResolvedValueOnce({ err: "UNKNOWN_TABLE otel_metrics_gauge" }).mockResolvedValueOnce({ err: "UNKNOWN_TABLE" });
		expect(await kubeOverview("cfg_a", "1h", NOW)).toMatchObject({ nodes: [], pods: [], namespaces: [], workloads: [], truncated: false });
		mockRead.mockReset();
		mockRead.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("GROUP BY uid") ? { data: Array.from({ length: MAX_PODS + 1 }, (_, i) => ({ uid: String(i), pod: `p${i}`, namespace: "n", statefulset: "s", reporting: 1 })) } : { data: [] }
		);
		const out = await kubeOverview("cfg_a", "1h", NOW);
		expect(out.truncated).toBe(true);
		expect(out.pods).toHaveLength(MAX_PODS);
	});
});

describe("infraDetail", () => {
	it("reads a pod's metrics as labelled charts and a failing one as partial", async () => {
		mockRead.mockImplementation(async ({ query, query_params }: { query: string; query_params: Record<string, unknown> }) => {
			if (query.includes("otel_metrics_sum")) return { err: "Code: 159. TIMEOUT_EXCEEDED" };
			const names = JSON.stringify(query_params);
			return { data: [{ at: 1, series: names.includes("cpu") ? "k8s.pod.cpu.usage" : "k8s.pod.memory.working_set", value: 2 }] };
		});
		const out = await infraDetail("cfg_a", { kind: "pod", name: "web-1", namespace: "shop" }, "metrics", "1h", NOW);
		expect(out.charts?.map((c) => [c.key, c.unit, c.series])).toEqual([
			["cpu", "cores", ["cpu"]],
			["memory", "bytes", ["memory"]],
			["network", "bytesPerSecond", []],
		]);
		expect(out.partial).toEqual(["network"]);
	});

	it("reads a host's traces from the trace scope, a day at most", async () => {
		mockSpans.mockResolvedValue({ data: [{ at: "2026-11-03 11:00:00.000000000", traceId: "t", spanId: "s", service: "web", name: "GET /", durationMs: 12.5, error: 1 }] });
		const out = await infraDetail("cfg_a", { kind: "host", name: "web-1" }, "traces", "7d", NOW);
		expect(out.spans).toEqual([{ at: "2026-11-03T11:00:00.000Z", traceId: "t", spanId: "s", service: "web", name: "GET /", durationMs: 12.5, error: true }]);
		expect(new Date(out.until).getTime() - new Date(out.since).getTime()).toBe(DETAIL_WINDOW_MS);
		expect(mockSpans.mock.calls[0][0]).toContain("FROM db.otel_traces");
		expect(mockSpans.mock.calls[0][2]).toBe("cfg_a");
	});
});

// SHIELD: a host's or node's own pods — their list, and their logs and requests.
describe("a node's pods", () => {
	const podRows = [
		{ name: "web-1", namespace: "shop", cpuCores: 0.2, memoryBytes: 1000, reporting: 1 },
		{ name: "api-7", namespace: "shop", cpuCores: null, memoryBytes: null, reporting: 0 },
	];

	it("lists the pods that ran on a node, bound to that node", async () => {
		mockRead.mockReset();
		mockRead.mockResolvedValue({ data: podRows });
		const out = await infraDetail("cfg_a", { kind: "node", name: "i-0abc" }, "pods", "1h", NOW);
		expect(out.pods).toEqual([
			{ name: "web-1", namespace: "shop", cpuCores: 0.2, memoryBytes: 1000, reporting: true },
			{ name: "api-7", namespace: "shop", cpuCores: null, memoryBytes: null, reporting: false },
		]);
		const { query, query_params } = mockRead.mock.calls[0][0];
		expect(query).toContain("['k8s.node.name'] = {");
		expect(query).not.toContain("i-0abc");
		expect(Object.values(query_params)).toContain("i-0abc");
	});

	it("reads a host's requests including those its pods sent, by pod name or hostname", async () => {
		mockRead.mockReset();
		mockRead.mockResolvedValue({ data: podRows });
		mockSpans.mockReset();
		mockSpans.mockResolvedValue({ data: [] });
		await infraDetail("cfg_a", { kind: "host", name: "i-0abc" }, "traces", "1h", NOW);
		const [sql, , , opts] = mockSpans.mock.calls[0];
		expect(sql).toMatch(/\['k8s\.pod\.name'\] IN \{\w+:Array\(String\)\} OR ResourceAttributes\['host\.name'\] IN/);
		expect(Object.values(opts.query_params)).toContainEqual(["web-1", "api-7"]);
	});

	it("still reads a host's logs when its pods cannot be read", async () => {
		mockRead.mockReset();
		mockRead.mockImplementation(async ({ query }: { query: string }) => (query.includes("otel_metrics_gauge") ? { err: "Code: 159. TIMEOUT_EXCEEDED" } : { data: [{ body: "hi" }] }));
		const out = await infraDetail("cfg_a", { kind: "host", name: "i-0abc" }, "logs", "1h", NOW);
		expect(out.logs).toHaveLength(1);
	});

	it("matches a pod's records that name it only as their hostname", () => {
		const { sql } = buildDetailLogsQuery({ kind: "pod", name: "web-1", namespace: "shop" }, HOUR);
		expect(sql).toMatch(/ResourceAttributes\['host\.name'\] = \{\w+:String\} AND ResourceAttributes\['k8s\.pod\.name'\] = ''/);
	});

	it("has no Pods tab for a pod", () => {
		expect(tabsFor("pod")).not.toContain("pods");
		expect(tabsFor("node")).toContain("pods");
	});
});

describe("parseDetailRequest", () => {
	const parse = (q: string) => parseDetailRequest(new URLSearchParams(q));
	it("accepts a host, node or pod and defaults the tab and range", () => {
		expect(parse("kind=host&name=web-1")).toEqual({ target: { kind: "host", name: "web-1" }, tab: "metrics", range: "1h" });
		expect(parse("kind=pod&name=web-1&namespace=shop&tab=events&range=24h")).toEqual({ target: { kind: "pod", name: "web-1", namespace: "shop" }, tab: "events", range: "24h" });
	});
	it("refuses an unknown kind, a bad name and a pod without a valid namespace", () => {
		expect(parse("kind=cluster&name=a")).toHaveProperty("error");
		expect(parse("kind=host&name=")).toHaveProperty("error");
		expect(parse("kind=host&name=a%0Ab")).toHaveProperty("error");
		expect(parse("kind=pod&name=a")).toHaveProperty("error");
		expect(parse("kind=pod&name=a&namespace=Bad_NS")).toHaveProperty("error");
	});
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? it : it.skip)("runs on ClickHouse with the exporter's tables", async () => {
	const exec = async (sql: string, params: Record<string, unknown> = {}) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, Array.isArray(v) ? `[${v.map((x) => `'${String(x).replace(/'/g, "\\'")}'`).join(",")}]` : String(v));
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? JSON.parse(text).data : [];
	};
	await exec("DROP DATABASE IF EXISTS s360_kube_test");
	await exec("CREATE DATABASE s360_kube_test");
	const db = new URL(CLICKHOUSE!);
	db.searchParams.set("database", "s360_kube_test");
	const run = async (sql: string, params: Record<string, unknown> = {}) => {
		const url = new URL(db);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, Array.isArray(v) ? `[${v.map((x) => `'${String(x).replace(/'/g, "\\'")}'`).join(",")}]` : String(v));
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? JSON.parse(text).data : [];
	};
	for (const ddl of otelTableQueries()) await run(ddl);

	const t = (minAgo: number) => new Date(NOW.getTime() - minAgo * 60_000).toISOString().replace("T", " ").replace("Z", "");
	const pod = "{'k8s.pod.uid':'u1','k8s.pod.name':'web-1','k8s.namespace.name':'shop','k8s.node.name':'n1','host.name':'n1'}";
	const node = "{'k8s.node.name':'n1','host.name':'n1','k8s.cluster.name':'c1'}";
	await run(`INSERT INTO otel_metrics_gauge (ResourceAttributes, ServiceName, MetricName, TimeUnix, Value) VALUES
		(${pod}, 'web', 'k8s.pod.cpu.usage', '${t(10)}', 0.4), (${pod}, 'web', 'k8s.pod.cpu.usage', '${t(1)}', 0.2),
		(${pod}, 'web', 'k8s.pod.memory.working_set', '${t(1)}', 1000),
		(${node}, '', 'k8s.node.cpu.usage', '${t(1)}', 1.5), (${node}, '', 'k8s.node.memory.working_set', '${t(1)}', 300),
		(${node}, '', 'k8s.node.memory.available', '${t(1)}', 700), (${node}, '', 'k8s.node.filesystem.usage', '${t(1)}', 10),
		(${node}, '', 'k8s.node.filesystem.capacity', '${t(1)}', 40), ({'host.name':'n1'}, '', 'system.cpu.load_average.1m', '${t(1)}', 0.7)`);
	await run(`INSERT INTO otel_metrics_sum (ResourceAttributes, ServiceName, MetricName, Attributes, TimeUnix, Value) VALUES
		(${pod}, 'web', 'k8s.pod.network.io', {'interface':'eth0','direction':'receive'}, '${t(3)}', 1000),
		(${pod}, 'web', 'k8s.pod.network.io', {'interface':'eth0','direction':'receive'}, '${t(2)}', 7000),
		(${pod}, 'web', 'k8s.pod.network.io', {'interface':'eth0','direction':'receive'}, '${t(1)}', 13000)`);
	await run(`INSERT INTO otel_logs (Timestamp, ServiceName, SeverityText, Body, ResourceAttributes, LogAttributes) VALUES
		('${t(2)}', 'web', 'INFO', 'hello', {'k8s.pod.name':'web-1','k8s.namespace.name':'shop','k8s.deployment.name':'web','log.source':'container','host.name':'n1'}, {}),
		('${t(2)}', '', 'Warning', 'Back-off restarting', {'log.source':'k8s_event','k8s.object.kind':'Pod','k8s.object.name':'web-1'}, {'k8s.namespace.name':'shop','k8s.event.reason':'BackOff','k8s.event.count':'3'})`);
	await run(`INSERT INTO otel_traces (Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName, ResourceAttributes, Duration, StatusCode) VALUES
		('${t(2)}', 'tr1', 'sp1', '', 'GET /', 'Server', 'web', {'k8s.pod.name':'web-1','k8s.namespace.name':'shop'}, 5000000, 'Error')`);

	const q = async (x: { sql: string; params: Record<string, unknown> }) => run(x.sql, x.params);
	const pods = await q(buildPodsQuery(HOUR));
	expect(pods).toEqual([expect.objectContaining({ uid: "u1", pod: "web-1", namespace: "shop", node: "n1", cpuCores: 0.2, memoryBytes: 1000, reporting: 1 })]);
	const nodes = await q(buildNodesQuery(HOUR));
	expect(nodes).toEqual([expect.objectContaining({ node: "n1", cluster: "c1", cpuCores: 1.5, memoryBytes: 300, memoryAvailable: 700, diskBytes: 10, diskCapacity: 40 })]);
	expect(await q(buildWorkloadLookupQuery(HOUR, ["web-1"]))).toEqual([expect.objectContaining({ pod: "web-1", deployment: "web" })]);
	const target = { kind: "pod" as const, name: "web-1", namespace: "shop" };
	expect(await q(buildGaugeSeriesQuery(target, ["k8s.pod.cpu.usage"], HOUR, 60))).toHaveLength(2);
	const net = await q(buildNetworkSeriesQuery(target, "k8s.pod.network.io", HOUR, 60));
	expect(net.map((r: { value: number }) => r.value)).toEqual([100, 100]);
	expect(await q(buildGaugeSeriesQuery({ kind: "host", name: "n1" }, ["system.cpu.load_average.1m"], HOUR, 60))).toEqual([expect.objectContaining({ value: 0.7 })]);
	expect(await q(buildDetailLogsQuery(target, HOUR))).toEqual([expect.objectContaining({ body: "hello", service: "web" })]);
	expect(await q(buildDetailEventsQuery(target, HOUR))).toEqual([expect.objectContaining({ reason: "BackOff", object: "Pod/web-1", count: "3", type: "Warning" })]);
	expect(await q(buildDetailSpansQuery("otel_traces", target, HOUR))).toEqual([expect.objectContaining({ traceId: "tr1", durationMs: 5, error: 1 })]);
	// SHIELD: the node's pods, and its requests through them (the span names only the pod).
	expect(await q(buildNodePodsQuery("n1", HOUR))).toEqual([expect.objectContaining({ name: "web-1", namespace: "shop", cpuCores: 0.2, reporting: 1 })]);
	expect(await q(buildDetailSpansQuery("otel_traces", { kind: "node", name: "n1" }, HOUR))).toEqual([]);
	expect(await q(buildDetailSpansQuery("otel_traces", { kind: "node", name: "n1" }, HOUR, ["web-1"]))).toEqual([expect.objectContaining({ traceId: "tr1" })]);
	await exec("DROP DATABASE s360_kube_test");
}, 60_000);

// SHIELD: apps that send only service.name, matched by their pods' workload names.
describe("apps that name only their service", () => {
	it("derives each pod's workload name once", () => {
		expect(workloadServices(["ispector-saas-59bdf74789-88l8k", "ispector-saas-59bdf74789-abcde", "efs-csi-node-4xsvr", "plain"])).toEqual(["efs-csi-node", "ispector-saas"]);
	});

	it("matches them only when they carry no host or pod, and says which services matched", async () => {
		mockRead.mockReset();
		mockRead.mockImplementation(async ({ query }: { query: string }) =>
			query.includes("otel_metrics_gauge") ? { data: [{ name: "ispector-saas-59bdf74789-88l8k", namespace: "ispector-prod", reporting: 1 }] } : { data: [] }
		);
		const out = await infraDetail("cfg_a", { kind: "node", name: "i-0abc" }, "logs", "1h", NOW);
		expect(out.matchedServices).toEqual(["ispector-saas"]);
		const { query, query_params } = mockRead.mock.calls[1][0];
		expect(query).toMatch(/ServiceName IN \{\w+:Array\(String\)\} AND ResourceAttributes\['host\.name'\] = '' AND ResourceAttributes\['k8s\.pod\.name'\] = ''/);
		expect(Object.values(query_params)).toContainEqual(["ispector-saas"]);
	});
});
