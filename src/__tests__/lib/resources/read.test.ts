/**
 * @jest-environment node
 *
 * SHIELD: resource merging — the fragment reads bind every value a person
 * chose, read only the allowed attributes, name their time column and are
 * LIMITed; one resource's read runs on the caller's own database, finds the
 * same machine under another name by host.id, and keeps a table that fails
 * out of the answer without failing it. The Infrastructure list shows each
 * machine once.
 */
const mockRead = jest.fn();
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: (...a: unknown[]) => mockRead(...a) }));
jest.mock("@/lib/platform/clickhouse/errors", () => ({ isMissingTable: (err: unknown) => String(err).includes("UNKNOWN_TABLE") }));
const mockSpans = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: async (tenantId: string) => ({ table: `db_${tenantId}.otel_traces`, where: "1 = 1" }),
	queryScopedTracesSql: (...a: unknown[]) => mockSpans(...a),
}));
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (permission: string, handler: object) => Object.assign(handler, { permission }),
}));
jest.mock("@/lib/alerts/scope", () => {
	class AlertError extends Error {
		constructor(
			message: string,
			readonly status = 400
		) {
			super(message);
		}
	}
	return { AlertError, alertScope: jest.fn() };
});

import { alertScope } from "@/lib/alerts/scope";
import * as Route from "@/app/api/telemetry/infrastructure/resource/route";
import { FRAGMENT_KEYS, FRAGMENT_WINDOW_MS, MAX_FRAGMENTS, MAX_LIST_FRAGMENTS, MAX_MATCH_VALUES, buildFragmentsQuery, buildHostIdentityQuery } from "@/lib/resources/sql";
import { dedupe, fragmentOf, resourceOf } from "@/lib/resources/read";
import { hostResourcesByName, mergeEntityRows } from "@/lib/resources/entities";
import { infraOverview } from "@/lib/infrastructure/read";
import { buildCurrentQuery } from "@/lib/infrastructure/sql";
import type { InfraEntity } from "@/lib/infrastructure/shared";

const NOW = new Date("2026-11-09T12:00:00Z");
const HOUR = { since: new Date(NOW.getTime() - 3_600_000), until: NOW };
const WEEK = { since: new Date(NOW.getTime() - 7 * 86_400_000), until: NOW };
const ch = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "000000");

beforeEach(() => {
	mockRead.mockReset();
	mockSpans.mockReset();
});

describe("fragment queries", () => {
	it("bind every chosen value and read only the allowed attributes", () => {
		const q = buildFragmentsQuery("logs", "otel_logs", HOUR, { hostNames: ["web-01' OR 1=1 --"], pods: [{ namespace: "shop", name: "web-1" }] })!;
		expect(q.sql).not.toContain("web-01");
		expect(q.sql).not.toContain("shop");
		expect(Object.values(q.params)).toEqual(expect.arrayContaining([["web-01' OR 1=1 --"], "web-1", "shop"]));
		// Only listed keys; never the whole map.
		expect(q.sql).not.toMatch(/SELECT[^]*\bResourceAttributes\b(?!\[)/);
		for (const key of FRAGMENT_KEYS) expect(q.sql).toContain(`ResourceAttributes['${key}'] AS \`${key}\``);
	});

	it("name the time column, clamp the window per table and LIMIT", () => {
		const metrics = buildFragmentsQuery("metrics", "otel_metrics_gauge", WEEK, { hostIds: ["m-1"] })!;
		expect(metrics.sql).toMatch(/TimeUnix >= fromUnixTimestamp64Milli\(\{p\d+:Int64\}\)/);
		expect(Math.min(...Object.values(metrics.params).filter((v): v is number => typeof v === "number"))).toBe(NOW.getTime() - FRAGMENT_WINDOW_MS.metrics);
		expect(metrics.sql).toContain(`LIMIT ${MAX_FRAGMENTS}`);
		const logs = buildFragmentsQuery("logs", "otel_logs", WEEK, { hostIds: ["m-1"] })!;
		expect(logs.sql).toMatch(/TimestampTime >= toDateTime\(\{p\d+:UInt32\}\)/);
		expect(Object.values(logs.params)).toContain(Math.floor((NOW.getTime() - FRAGMENT_WINDOW_MS.logs) / 1000));
		const traces = buildFragmentsQuery("traces", "db.otel_traces", WEEK, { nodeNames: ["n1"] })!;
		expect(traces.sql).toContain("FROM db.otel_traces");
		expect(traces.sql).toMatch(/Timestamp >= fromUnixTimestamp64Milli/);
	});

	it("read the SDKs' point-level host.name only on metrics", () => {
		expect(buildFragmentsQuery("metrics", "otel_metrics_gauge", HOUR, { hostNames: ["web-01"] })!.sql).toContain("Attributes['host.name']");
		expect(buildFragmentsQuery("logs", "otel_logs", HOUR, { hostNames: ["web-01"] })!.sql).not.toContain(" Attributes['host.name']");
	});

	it("match at most MAX_MATCH_VALUES values, and nothing when given nothing", () => {
		const many = Array.from({ length: 50 }, (_, i) => `h${i}`);
		const q = buildFragmentsQuery("metrics", "otel_metrics_gauge", HOUR, { hostIds: many })!;
		expect(Object.values(q.params).find(Array.isArray)).toHaveLength(MAX_MATCH_VALUES);
		expect(buildFragmentsQuery("metrics", "otel_metrics_gauge", HOUR, { hostIds: [] })).toBeNull();
		expect(buildFragmentsQuery("metrics", "otel_metrics_gauge", HOUR, { pods: [{ namespace: "", name: "x" }] })).toBeNull();
	});

	it("let the list name a host from the SDKs' point-level host.name when the resource has none", () => {
		const { sql } = buildCurrentQuery("process_cpu", HOUR);
		expect(sql).toContain("ResourceAttributes['k8s.node.name'] != '', ResourceAttributes['k8s.node.name'], Attributes['host.name']");
	});

	it("bound the list's identity read to the metric names, the recent window and a LIMIT", () => {
		const q = buildHostIdentityQuery(WEEK, ["system.cpu.utilization"]);
		expect(q.sql).toMatch(/MetricName IN \{p\d+:Array\(String\)\}/);
		expect(q.sql).toContain(`LIMIT ${MAX_LIST_FRAGMENTS}`);
		expect(Object.values(q.params)).toContain(NOW.getTime() - FRAGMENT_WINDOW_MS.metrics);
	});
});

const fragmentRow = (attrs: Record<string, string>, scopes: string[] = [], lastSeen = ch(NOW)) => ({ ...attrs, scopes, n: "3", lastSeen });

describe("resourceOf", () => {
	it("reads only the caller's database, finds the machine under its other name by host.id, and merges it", async () => {
		mockRead.mockImplementation(async (body: { query: string; query_params: Record<string, unknown> }, _kind: string, tenantId: string) => {
			expect(tenantId).toBe("cfg-a");
			const values = JSON.stringify(body.query_params);
			if (body.query.includes("FROM otel_metrics_gauge") && values.includes("web-01")) {
				return { data: [fragmentRow({ "host.id": "m-1", "host.name": "web-01", "os.type": "linux" }, ["x/hostmetricsreceiver/cpuscraper"])] };
			}
			if (body.query.includes("FROM otel_logs") && values.includes("m-1")) {
				return { data: [fragmentRow({ "host.id": "m-1", "host.name": "web-01.corp.example.com", "shield360.collector.id": "c-9" })] };
			}
			return { data: [] };
		});
		mockSpans.mockImplementation(async (sql: string, scope: { table: string }, tenantId: string) => {
			expect(tenantId).toBe("cfg-a");
			expect(sql).toContain(`FROM ${scope.table}`);
			return { data: [] };
		});
		const view = await resourceOf("cfg-a", { kind: "host", name: "web-01" }, NOW);
		expect(view.resource).toMatchObject({ id: "host:host.id=m-1", sources: ["collector", "device"], names: ["web-01", "web-01.corp.example.com"] });
		expect(view.resource!.attributes.find((a) => a.key === "host.name")!.conflict).toBe(true);
		expect(view.others).toEqual([]);
		expect(view.partial).toBeUndefined();
		// Two passes of three reads: metrics and logs on the connection, traces through the scope.
		expect(mockRead).toHaveBeenCalledTimes(4);
		expect(mockSpans).toHaveBeenCalledTimes(2);
	});

	it("keeps a different machine with the same name apart, and names a table that failed", async () => {
		mockRead.mockImplementation(async (body: { query: string }) => {
			if (body.query.includes("FROM otel_logs")) return { err: "boom" };
			return {
				data: [fragmentRow({ "host.id": "a", "host.name": "web-01", "cloud.provider": "aws" }), fragmentRow({ "host.id": "b", "host.name": "web-01", "cloud.provider": "azure" }, [], ch(new Date(NOW.getTime() - 60_000)))],
			};
		});
		mockSpans.mockResolvedValue({ err: "UNKNOWN_TABLE otel_traces" });
		const view = await resourceOf("cfg-a", { kind: "host", name: "web-01" }, NOW);
		expect(view.resource!.id).toBe("host:host.id=a");
		expect(view.others.map((r) => r.id)).toEqual(["host:host.id=b"]);
		expect(view.partial).toEqual(["logs"]);
	});

	it("reads a pod once, by namespace and name", async () => {
		mockRead.mockResolvedValue({ data: [fragmentRow({ "k8s.pod.uid": "u1", "k8s.pod.name": "web-1", "k8s.namespace.name": "shop" }, ["x/kubeletstatsreceiver"])] });
		mockSpans.mockResolvedValue({ data: [] });
		const view = await resourceOf("cfg-a", { kind: "pod", name: "web-1", namespace: "shop" }, NOW);
		expect(view.resource).toMatchObject({ id: "pod:k8s.pod.uid=u1", sources: ["kubernetes"] });
		expect(mockRead).toHaveBeenCalledTimes(2);
	});

	it("dedupes a fragment read twice, keeping every source", () => {
		const f = fragmentOf(fragmentRow({ "host.id": "m-1" }));
		const g = { ...f, sources: ["sdk" as const] };
		expect(dedupe([f, g])).toEqual([expect.objectContaining({ sources: ["collector", "sdk"], count: 6 })]);
	});
});

describe("GET /api/telemetry/infrastructure/resource", () => {
	const scope = alertScope as jest.Mock;

	it("needs observability.read", () => {
		expect((Route.GET as unknown as { permission: string }).permission).toBe("observability.read");
	});

	it("refuses a malformed target with 400 before reading anything", async () => {
		const res = await Route.GET(new Request("http://x/api/telemetry/infrastructure/resource?kind=pod&name=web-1&namespace=Bad_NS"));
		expect(res.status).toBe(400);
		const bad = await Route.GET(new Request("http://x/api/telemetry/infrastructure/resource?kind=cluster&name=x"));
		expect(bad.status).toBe(400);
		expect(mockRead).not.toHaveBeenCalled();
	});

	it("reads the scope's own database, whatever the query string says", async () => {
		scope.mockResolvedValue({ organisationId: "org", projectId: "p", databaseConfigId: "cfg-own" });
		mockRead.mockResolvedValue({ data: [] });
		mockSpans.mockResolvedValue({ data: [] });
		const res = await Route.GET(new Request("http://x/api/telemetry/infrastructure/resource?kind=host&name=web-01&databaseConfigId=cfg-other"));
		expect(res.status).toBe(200);
		expect((await res.json()).data).toMatchObject({ resource: null, others: [] });
		for (const call of mockRead.mock.calls) expect(call[2]).toBe("cfg-own");
		for (const call of mockSpans.mock.calls) expect(call[2]).toBe("cfg-own");
	});
});

describe("the Infrastructure list shows each machine once", () => {
	const row = (name: string, over: Partial<InfraEntity> = {}): InfraEntity => ({ name, services: [], lastSeen: null, ...over });

	it("merges two names of one host.id under the freshest, and keeps the other as an alias", () => {
		const byName = hostResourcesByName([
			{ entity: "web-01", "host.id": "m-1", "host.name": "web-01", scopes: ["x/hostmetricsreceiver"], lastSeen: ch(NOW) },
			{ entity: "web-01.corp", "host.id": "m-1", "host.name": "web-01.corp", "shield360.collector.id": "c-1", lastSeen: ch(NOW) },
			{ entity: "db-01", "host.id": "m-2", "host.name": "db-01", lastSeen: ch(NOW) },
		]);
		const rows = mergeEntityRows(
			[
				row("web-01", { cpu: 0.5, services: ["web"], lastSeen: "2026-11-09T12:00:00.000Z" }),
				row("db-01", { cpu: 0.2 }),
				row("web-01.corp", { memory: 0.4, disk: 0.1, services: ["agent"], lastSeen: "2026-11-09T11:00:00.000Z" }),
			],
			byName
		);
		expect(rows.map((r) => r.name)).toEqual(["web-01", "db-01"]);
		expect(rows[0]).toMatchObject({ aliases: ["web-01.corp"], cpu: 0.5, memory: 0.4, disk: 0.1, services: ["web", "agent"], sources: ["collector", "device"] });
		expect(rows[0].sharedName).toBeUndefined();
	});

	it("flags a name two machines share, without merging anything into it", () => {
		const byName = hostResourcesByName([
			{ entity: "web-01", "host.id": "a", "host.name": "web-01", lastSeen: ch(NOW) },
			{ entity: "web-01", "host.id": "b", "host.name": "web-01", lastSeen: ch(NOW) },
		]);
		const rows = mergeEntityRows([row("web-01", { cpu: 0.9 })], byName);
		expect(rows).toEqual([expect.objectContaining({ name: "web-01", cpu: 0.9, sharedName: true })]);
		expect(rows[0].aliases).toBeUndefined();
	});

	it("lists as before when the identity read fails", async () => {
		mockRead.mockImplementation(async (body: { query: string }) => {
			if (body.query.includes("AS entity, ResourceAttributes['host.id']")) return { err: "timeout" };
			if (body.query.includes("system.cpu.utilization") || JSON.stringify(body).includes("system.cpu.utilization")) {
				return { data: body.query.includes("groupUniqArray(5)(service)") ? [{ entity: "web-01", services: ["web"], value: 0.5, lastSeen: ch(NOW) }] : [] };
			}
			return { data: [] };
		});
		const overview = await infraOverview("cfg-a", "1h", {}, NOW);
		expect(overview.hosts.map((h) => h.name)).toContain("web-01");
		for (const call of mockRead.mock.calls) expect(call[2]).toBe("cfg-a");
	});
});
