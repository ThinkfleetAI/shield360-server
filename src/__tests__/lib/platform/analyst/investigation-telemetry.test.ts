// SHIELD: AI analyst — an investigation's read of the app's own telemetry:
// aggregates and masked templates only, bound to one app and window.

jest.mock("ai", () => ({ tool: (definition: unknown) => definition, jsonSchema: (schema: unknown) => schema }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/chat/tools", () => ({ getChatTools: jest.fn(() => ({})) }));
const mockServiceDetail = jest.fn();
jest.mock("@/lib/apm/read", () => ({ serviceDetail: (...a: unknown[]) => mockServiceDetail(...a) }));
const mockRead = jest.fn();
jest.mock("@/lib/behavior/clickhouse", () => ({ liveTenantIO: jest.fn(async () => ({ read: (...a: unknown[]) => mockRead(...a) })) }));

import { appLogQueries, appOfAlert, toAppHealthSummary } from "@/lib/platform/analyst/investigation/telemetry";
import { investigationTools, type InvestigationToolContext } from "@/lib/platform/analyst/investigation/tools";
import { Pseudonymiser } from "@/lib/platform/analyst/privacy";

const FIRED = new Date("2026-11-02T22:55:00Z");
const detail = (requests: number, errorRate: number, p95: number) => ({
	service: "demo-api",
	range: "1h",
	bucketSec: 60,
	series: [{ at: 1, requests, errorRate, p50: 10, p95, p99: p95 * 2 }],
	operations: [
		{ operation: "GET /api/health", requests: 500, perSecond: 0, errorRate: 0, p50: 1, p95: 2, p99: 3, timeShare: 0.1, apdex: 1 },
		{ operation: "POST /api/orders", requests: 100, perSecond: 0, errorRate: 0.3, p50: 50, p95: 900, p99: 1200, timeShare: 0.8, apdex: 0.5 },
	],
	databases: [{ target: "postgresql", operation: "SELECT orders", calls: 80, errorRate: 0.25, timeShare: 0.5, p50: 5, p95: 800, p99: 900 }],
	externals: [],
	partial: [],
});

it("finds the app an alert names", () => {
	expect(appOfAlert({ app: "demo-api", signal: "error_log_rate" })).toBe("demo-api");
	expect(appOfAlert({ "service.name": "ispector-worker" })).toBe("ispector-worker");
	expect(appOfAlert({ app: "" })).toBeNull();
	expect(appOfAlert(null)).toBeNull();
});

it("sums the hour around the alert against the hour before, worst operations first", () => {
	const s = toAppHealthSummary("demo-api", detail(600, 0.05, 900) as never, detail(600, 0.001, 120) as never, {
		aroundFrom: new Date(0),
		aroundTo: new Date(1),
		beforeFrom: new Date(0),
		beforeTo: new Date(1),
	});
	expect(s.around).toMatchObject({ requests: 600, errorRate: 0.05, p95: 900 });
	expect(s.before.errorRate).toBe(0.001);
	expect(s.worstOperations[0].operation).toBe("POST /api/orders");
	expect(s.dependencies[0]).toMatchObject({ kind: "database", target: "postgresql", errorRate: 0.25 });
});

describe("the tools", () => {
	const ctx = (): InvestigationToolContext => ({
		organisationId: "org",
		projectId: null,
		databaseConfigId: "cfg",
		alert: { id: "a1", kind: "behavior.finding", dedupeKey: "k", firedAt: FIRED },
		app: "demo-api",
		seen: { relatedAlerts: 0, earlierOccurrences: 0 },
	});

	it("reads the alert's app health for the hour around it and the hour before", async () => {
		mockServiceDetail.mockResolvedValueOnce(detail(600, 0.05, 900)).mockResolvedValueOnce(detail(600, 0.001, 120));
		const c = ctx();
		const tools = investigationTools(c, new Pseudonymiser(true)) as any;
		const out = await tools.get_app_health.execute({});
		expect(mockServiceDetail.mock.calls.map((call) => [call[0], call[1], call[2], (call[3] as Date).toISOString()])).toEqual([
			["cfg", "demo-api", "1h", "2026-11-02T23:10:00.000Z"],
			["cfg", "demo-api", "1h", "2026-11-02T22:10:00.000Z"],
		]);
		expect(out).toMatchObject({ success: true, app: "demo-api" });
		expect(c.seen.telemetryReads).toBe(1);
	});

	it("reads log counts and masked templates, bound to the app and window, and asks for an app when none is known", async () => {
		mockRead.mockResolvedValueOnce([{ total: 120, errors: 21, warnings: 7 }]).mockResolvedValueOnce([{ template: "Request timed out after <num> ms", level: "error", occurrences: 14, first: 1762123000, last: 1762123900 }]);
		const tools = investigationTools(ctx(), new Pseudonymiser(true)) as any;
		const out = await tools.get_app_logs.execute({ hours: 2 });
		expect(mockRead.mock.calls[0][1]).toEqual({ app: "demo-api", from: Math.floor(FIRED.getTime() / 1000) - 7200, to: Math.floor(FIRED.getTime() / 1000) + 900 });
		expect(out).toMatchObject({ success: true, errors: 21, templates: [{ template: "Request timed out after <num> ms", occurrences: 14 }] });
		const none = investigationTools({ ...ctx(), app: null }, new Pseudonymiser(true)) as any;
		expect(await none.get_app_logs.execute({})).toMatchObject({ success: false });
	});
});

const CLICKHOUSE = process.env.CLICKHOUSE_TEST_URL;
(CLICKHOUSE ? it : it.skip)("masks values in templates on ClickHouse and keeps to the app and window", async () => {
	const exec = async (sql: string, params: Record<string, unknown> = {}) => {
		const url = new URL(CLICKHOUSE!);
		url.searchParams.set("default_format", "JSON");
		for (const [k, v] of Object.entries(params)) url.searchParams.set(`param_${k}`, String(v));
		const res = await fetch(url, { method: "POST", body: sql });
		const text = await res.text();
		if (!res.ok) throw new Error(text);
		return text ? JSON.parse(text).data : [];
	};
	await exec("DROP TABLE IF EXISTS otel_logs");
	await exec(`CREATE TABLE otel_logs (Timestamp DateTime64(9), TimestampTime DateTime DEFAULT toDateTime(Timestamp), SeverityText LowCardinality(String), SeverityNumber UInt8, ServiceName LowCardinality(String), Body String, ResourceAttributes Map(LowCardinality(String), String), LogAttributes Map(LowCardinality(String), String)) ENGINE = MergeTree ORDER BY (ServiceName, TimestampTime)`);
	await exec(`INSERT INTO otel_logs (Timestamp, SeverityText, SeverityNumber, ServiceName, Body) VALUES
		('2026-11-02 22:50:00', 'ERROR', 17, 'demo-api', 'Request timed out after 30000 ms for order 8812'),
		('2026-11-02 22:51:00', 'ERROR', 17, 'demo-api', 'Request timed out after 30500 ms for order 9013'),
		('2026-11-02 22:52:00', 'WARN', 13, 'demo-api', 'slow query for ana.lima@acme.test took 900 ms'),
		('2026-11-02 22:53:00', 'INFO', 9, 'demo-api', 'ok'),
		('2026-11-02 22:53:00', 'ERROR', 17, 'billing', 'other app failed'),
		('2026-11-02 18:00:00', 'ERROR', 17, 'demo-api', 'too early')`);
	const q = appLogQueries("demo-api", new Date("2026-11-02T21:55:00Z"), new Date("2026-11-02T23:10:00Z"));
	const [counts] = await exec(q.counts.sql.replace(/FROM \S+/, "FROM otel_logs"), q.counts.params);
	expect(counts).toMatchObject({ total: "4", errors: "2", warnings: "1" });
	const templates = await exec(q.templates.sql.replace(/FROM \S+/, "FROM otel_logs"), q.templates.params);
	expect(templates[0]).toMatchObject({ level: "error", occurrences: "2" });
	expect(templates[0].template).not.toMatch(/30000|8812/);
	expect(JSON.stringify(templates)).not.toContain("ana.lima@acme.test");
});
