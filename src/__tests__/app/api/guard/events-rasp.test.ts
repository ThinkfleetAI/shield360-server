/**
 * @jest-environment node
 *
 * SHIELD: runtime protection (RASP) — the SDK's RASP events and component
 * reports arrive on /api/guard/events beside guard decisions. Each is checked
 * field by field; one that fails is dropped and counted as rejected, never
 * stored in part. RASP rows go to their own tables only: they never reach the
 * guard decision table, its alerts, or the guard reports' reads. An enrolled
 * device cannot write them at all.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/security/guard/alerts", () => ({ notifyGuardDecisions: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/guard/model-alerts", () => ({ notifyUnapprovedModels: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/rasp/alerts", () => ({ notifyRaspEvents: jest.fn(async () => undefined) }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { raspSetting: { findMany: jest.fn() } } }));
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async () => ({
		settings: { storeContent: true, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true },
	})),
	raspRetentionFor: jest.fn(async () => ({ events: 60, components: 14, snippets: 7 })),
}));
// SHIELD: free app protection — the free tool's cap and retention (the hosted rule is tested in lib/base316/app-protection.test.ts).
const mockFree = { gate: null as null | ((n: number) => Promise<number>), days: null as number | null };
jest.mock("@/lib/billing/app-protection", () => ({
	protectionEventGate: jest.fn(async () => mockFree.gate),
	protectionRetentionDays: jest.fn(async () => mockFree.days),
}));

import { POST } from "@/app/api/guard/events/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import prisma from "@/lib/prisma";
import { connectorDataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { getGuardEventsReport } from "@/lib/platform/compliance/guard-events";
import { notifyGuardDecisions } from "@/lib/security/guard/alerts";
import { notifyRaspEvents } from "@/lib/security/rasp/alerts";

class TestResponse {
	status: number;
	private body: unknown;
	headers = { get: () => null };
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

const TENANT = "cfg-acme";
const insert = connectorDataCollector as jest.Mock;
const rowsOf = (table: string) => insert.mock.calls.filter(([a]) => a.table === table).flatMap(([a]) => a.values);
const ID = (n: number) => n.toString(16).padStart(32, "0");

const raspEvent = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.raspEvent,
	time: "2026-10-29T10:00:00Z",
	attrs: {
		"shield360.rasp.event_id": ID(1),
		"shield360.rasp.attack": "sql_injection",
		"shield360.rasp.rule": "sqli.userinput",
		"shield360.rasp.decision": "blocked",
		"shield360.rasp.mode": "block",
		"shield360.rasp.sink": "pg.query",
		"shield360.rasp.source": "request",
		"shield360.rasp.input_key": "query.id",
		"shield360.rasp.route": "/api/orders/:id",
		"shield360.rasp.method": "GET",
		"shield360.rasp.framework": "express",
		"shield360.rasp.config_version": "local",
		"shield360.rasp.language": "node",
		"shield360.rasp.count": 3,
		...attrs,
	},
});
const component = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.raspComponent,
	time: "2026-10-29T10:00:00Z",
	attrs: { "shield360.rasp.component.ecosystem": "npm", "shield360.rasp.component.name": "next", "shield360.rasp.component.version": "14.2.10", ...attrs },
});
const resource = { "service.name": "orders-api", "host.name": "pod-1" };
const send = async (body: unknown) =>
	(await POST(new Request("http://x/api/guard/events", { method: "POST", body: JSON.stringify(body) }))) as unknown as TestResponse;

beforeEach(() => {
	jest.clearAllMocks();
	mockFree.gate = null;
	mockFree.days = null;
	insert.mockResolvedValue({ err: null, data: {} });
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT }]);
	(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([]);
});

describe("RASP events on /api/guard/events", () => {
	it("stores a well-formed event in the RASP table, named for the resource's app", async () => {
		const res = await send({ resource, events: [raspEvent()] });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 1, rejected: 0, unknown: 0 });
		const [row] = rowsOf(COLLECTOR_TABLES.raspEvents);
		expect(row).toMatchObject({
			app: "orders-api",
			attack: "sql_injection",
			rule: "sqli.userinput",
			decision: "blocked",
			sink: "pg.query",
			route: "/api/orders/:id",
			input_key: "query.id",
			count: 3,
			collector_id: "sdk",
			database_config_id: TENANT,
		});
		expect(notifyRaspEvents).toHaveBeenCalledWith(TENANT, [expect.objectContaining({ attack: "sql_injection" })]);
		// The tenant's periods decide when the row and its snippet go, whatever the client sent.
		expect(row).toMatchObject({ expires_at: "2026-12-28 10:00:00", snippet_expires_at: "2026-11-05 10:00:00" });
	});

	it("never takes an expiry from the client", async () => {
		await send({ resource, events: [raspEvent({ expires_at: "2099-01-01 00:00:00", "shield360.rasp.expires_at": "2099-01-01 00:00:00" })] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0].expires_at).toBe("2026-12-28 10:00:00");
	});

	it("stores components in their own table", async () => {
		const res = await send({ resource, events: [component(), component({ "shield360.rasp.component.ecosystem": "runtime", "shield360.rasp.component.name": "node", "shield360.rasp.component.version": "24.22.0" })] });
		expect(await res.json()).toMatchObject({ accepted: 2, rejected: 0 });
		expect(rowsOf(COLLECTOR_TABLES.raspComponents)).toEqual([
			expect.objectContaining({ app: "orders-api", ecosystem: "npm", name: "next", version: "14.2.10" }),
			expect.objectContaining({ ecosystem: "runtime", name: "node", version: "24.22.0" }),
		]);
	});

	it.each([
		["an unknown attack type", { "shield360.rasp.attack": "made_up" }],
		["a rule of another attack type", { "shield360.rasp.rule": "cmdi.userinput" }],
		["an unknown decision", { "shield360.rasp.decision": "allowed" }],
		["a blocked XSS (monitor only)", { "shield360.rasp.attack": "xss", "shield360.rasp.rule": "xss.reflected" }],
		["a blocked decision in monitor mode", { "shield360.rasp.mode": "monitor" }],
		["a malformed sink", { "shield360.rasp.sink": "pg query;" }],
		["a missing sink", { "shield360.rasp.sink": "" }],
		["a route template that is too long", { "shield360.rasp.route": `/${"a".repeat(300)}` }],
		["a route that is not a path", { "shield360.rasp.route": "orders" }],
		["an input key with spaces", { "shield360.rasp.input_key": "query id" }],
		["an unknown source", { "shield360.rasp.source": "cookie_jar" }],
		["a malformed CVE", { "shield360.rasp.cve": "CVE-12" }],
		["a missing event id", { "shield360.rasp.event_id": "" }],
		["a malformed app", { "shield360.rasp.app": "bad\u0000app" }],
	])("rejects an event with %s", async (_label, attrs) => {
		const res = await send({ resource: "shield360.rasp.app" in attrs ? {} : resource, events: [raspEvent(attrs)] });
		expect(await res.json()).toMatchObject({ accepted: 0, rejected: 1, unknown: 0 });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)).toEqual([]);
	});

	it("rejects a component with a malformed name or version, or an unknown ecosystem", async () => {
		const res = await send({
			resource,
			events: [component({ "shield360.rasp.component.ecosystem": "hackage" }), component({ "shield360.rasp.component.name": "a b" }), component({ "shield360.rasp.component.version": "" })],
		});
		expect(await res.json()).toMatchObject({ accepted: 0, rejected: 3 });
	});

	it("drops a snippet unless the app's settings allow it", async () => {
		await send({ resource, events: [raspEvent({ "shield360.rasp.snippet": "abc" })] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0].snippet).toBe("");

		insert.mockClear();
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([{ app: "orders-api" }]);
		await send({ resource, events: [raspEvent({ "shield360.rasp.snippet": "abc" })] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0].snippet).toBe("abc");
		expect(prisma.raspSetting.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: TENANT, snippets: true }) }));
	});

	// SHIELD: RASP allow-list targets — kept only where the app reports targets, only on the allow-list rules.
	it("drops a target unless the app's settings report targets", async () => {
		const outbound = { "shield360.rasp.attack": "outbound", "shield360.rasp.rule": "outbound.not_allowed", "shield360.rasp.target": "api.example.com" };
		await send({ resource, events: [raspEvent(outbound)] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0].target).toBe("");
		insert.mockClear();
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([{ app: "orders-api" }]);
		await send({ resource, events: [raspEvent(outbound)] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0].target).toBe("api.example.com");
		expect(prisma.raspSetting.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: TENANT, reportTargets: true }) }));
	});

	it("never takes RASP attributes from the resource, which skips the record's checks", async () => {
		const sneaky = { ...resource, "shield360.rasp.target": "api.example.com", "shield360.rasp.snippet": "abc", "shield360.rasp.sql.dialect": "cobol" };
		await send({ resource: sneaky, events: [raspEvent()] });
		const [row] = rowsOf(COLLECTOR_TABLES.raspEvents);
		expect(row).toMatchObject({ target: "", snippet: "", sql_dialect: "", app: "orders-api" });
	});

	it("stores a SQL finding's dialect", async () => {
		await send({ resource, events: [raspEvent({ "shield360.rasp.sql.dialect": "postgres" })] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0].sql_dialect).toBe("postgres");
	});

	it("cuts a snippet to 64 characters", async () => {
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([{ app: "orders-api" }]);
		await send({ resource, events: [raspEvent({ "shield360.rasp.snippet": "x".repeat(200) })] });
		expect(String(rowsOf(COLLECTOR_TABLES.raspEvents)[0].snippet).length).toBeLessThanOrEqual(64);
	});
});

describe("RASP rows never affect guard decisions", () => {
	it("writes nothing to the guard decision table and raises no guard alert", async () => {
		await send({ resource, events: [raspEvent(), component()] });
		expect(rowsOf(COLLECTOR_TABLES.guardEvents)).toEqual([]);
		expect(insert.mock.calls.map(([a]) => a.table).sort()).toEqual([COLLECTOR_TABLES.raspComponents, COLLECTOR_TABLES.raspEvents].sort());
		expect(notifyGuardDecisions).not.toHaveBeenCalled();
	});

	it("keeps guard decisions in the same batch exactly as they were", async () => {
		const decision = { name: COLLECTOR_EVENTS.guardDecision, time: "2026-10-29T10:00:00Z", attrs: { "shield360.guard.event_id": "ev-1", "shield360.guard.action": "block", "shield360.guard.kinds": "ssn" } };
		const res = await send({ resource, events: [decision, raspEvent()] });
		expect(await res.json()).toMatchObject({ accepted: 2, byTable: { [COLLECTOR_TABLES.guardEvents]: 1, [COLLECTOR_TABLES.raspEvents]: 1 } });
		const guardRows = rowsOf(COLLECTOR_TABLES.guardEvents);
		expect(guardRows).toHaveLength(1);
		expect(guardRows[0]).toMatchObject({ event_id: "ev-1", action: "block", source: "sdk", app: "orders-api" });
		expect(Object.keys(guardRows[0]).some((k) => k.startsWith("attack") || k === "rule" || k === "sink")).toBe(false);
		expect(notifyGuardDecisions).toHaveBeenCalledWith(TENANT, guardRows);
	});

	it("the guard reports read the guard decision table only", async () => {
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [], err: null });
		await getGuardEventsReport(TENANT, { start: new Date("2026-10-22T00:00:00Z"), end: new Date("2026-10-29T00:00:00Z") }, {});
		const queries = (intelligenceDataCollector as jest.Mock).mock.calls.map(([a]) => String(a.query));
		expect(queries.length).toBeGreaterThan(0);
		for (const q of queries) {
			expect(q).toContain(COLLECTOR_TABLES.guardEvents);
			expect(q).not.toContain(COLLECTOR_TABLES.raspEvents);
			expect(q).not.toContain(COLLECTOR_TABLES.raspComponents);
		}
	});

	it("an enrolled device cannot write RASP records", async () => {
		const outcome = await ingestCollectorEvents({ events: [raspEvent(), component()], resource, tenantId: TENANT, collectorId: "device-123" });
		expect(outcome).toMatchObject({ accepted: 0, unknown: 2 });
		expect(insert).not.toHaveBeenCalled();
		const proxy = await ingestCollectorEvents({ events: [raspEvent()], resource, tenantId: TENANT, collectorId: "api" });
		expect(proxy).toMatchObject({ accepted: 0, unknown: 1 });
	});

	// SHIELD: OS package inventory — the controller's poll writes OS packages as package records, and nothing else.
	it("lets the controller write package records only", async () => {
		const os = component({ "shield360.rasp.app": "fairlyfam-web", "shield360.rasp.component.ecosystem": "debian:13", "shield360.rasp.component.name": "openssl", "shield360.rasp.component.version": "3.5.7-1~deb13u3" });
		const guard = { name: COLLECTOR_EVENTS.guardDecision, time: "2026-10-29T10:00:00Z", attrs: { "shield360.guard.action": "allow" } };
		const outcome = await ingestCollectorEvents({ events: [os, raspEvent(), guard], tenantId: TENANT, collectorId: "controller" });
		expect(outcome).toMatchObject({ accepted: 1, unknown: 2 });
		expect(insert).toHaveBeenCalledTimes(1);
		const [params, , tenant] = insert.mock.calls[0];
		expect(tenant).toBe(TENANT);
		expect(params.table).toBe(COLLECTOR_TABLES.raspComponents);
		expect(params.values[0]).toMatchObject({ app: "fairlyfam-web", ecosystem: "debian:13", name: "openssl", version: "3.5.7-1~deb13u3", collector_id: "controller", database_config_id: TENANT });
	});

	// SHIELD: virtual patching, OS layer — runtime containment events come from the controller's poll only.
	it("lets only the controller write containment events", async () => {
		const contained = { name: COLLECTOR_EVENTS.containmentEvent, time: "2026-11-24T10:00:00Z", attrs: { "shield360.containment.target": "fairlyfam-web", "shield360.containment.kind": "exec", "shield360.containment.action": "killed", "shield360.containment.exe": "/bin/sh", "shield360.containment.count": 2 } };
		for (const writer of ["sdk", "api", "device-123"]) {
			const outcome = await ingestCollectorEvents({ events: [contained], resource, tenantId: TENANT, collectorId: writer });
			expect(outcome).toMatchObject({ accepted: 0, unknown: 1 });
		}
		expect(insert).not.toHaveBeenCalled();
		const outcome = await ingestCollectorEvents({ events: [contained], tenantId: TENANT, collectorId: "controller" });
		expect(outcome).toMatchObject({ accepted: 1, unknown: 0 });
		const [params, , tenant] = insert.mock.calls[0];
		expect(tenant).toBe(TENANT);
		expect(params.table).toBe(COLLECTOR_TABLES.containmentEvents);
		expect(params.values[0]).toMatchObject({ app: "fairlyfam-web", kind: "exec", action: "killed", exe: "/bin/sh", count: 2, collector_id: "controller", database_config_id: TENANT });
	});
});

// SHIELD: free app protection — past the monthly cap, RASP events are not
// stored and the SDK is still answered with success; the SDK's own blocking
// never waited on this route. Components still pass; rows keep the plan's retention.
describe("RASP events on the free tool", () => {
	it("stores events up to the cap and drops the rest, answering 200", async () => {
		const gate = jest.fn(async (n: number) => Math.min(n, 1));
		mockFree.gate = gate;
		const res = await send({ resource, events: [raspEvent(), raspEvent({ "shield360.rasp.event_id": ID(2) }), component()] });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 2, rejected: 0, unknown: 0, notStored: 1 });
		expect(gate).toHaveBeenCalledWith(2);
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)).toHaveLength(1);
		expect(rowsOf(COLLECTOR_TABLES.raspComponents)).toHaveLength(1);
	});

	it("stores nothing past the cap, and still answers 200", async () => {
		mockFree.gate = async () => 0;
		const res = await send({ resource, events: [raspEvent()] });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 0, notStored: 1 });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)).toHaveLength(0);
	});

	it("keeps rows no longer than the plan's retention", async () => {
		mockFree.days = 7;
		await send({ resource, events: [raspEvent()] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0]).toMatchObject({ expires_at: "2026-11-05 10:00:00", snippet_expires_at: "2026-11-05 10:00:00" });
	});
});

// SHIELD: attack evidence — the input and the operation it reached are content: kept only where the
// app sends snippets and the environment stores content, masked and bounded on the server whatever the SDK did.
describe("RASP attack evidence on /api/guard/events", () => {
	const { contentPolicyFor } = jest.requireMock("@/lib/platform/retention/store") as { contentPolicyFor: jest.Mock };
	const evidence = {
		"shield360.rasp.payload": "1 OR 1=1 -- ana@acme.test",
		"shield360.rasp.operation": "SELECT * FROM orders WHERE id = 1 OR 1=1 -- ana@acme.test",
		"shield360.rasp.location": "src/routes/orders.ts:42",
	};
	const storing = (storeContent: boolean) =>
		contentPolicyFor.mockResolvedValue({ settings: { storeContent, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true } });
	afterEach(() => storing(true));

	it("stores nothing of the input or operation when the environment does not store content, whatever the SDK sends", async () => {
		storing(false);
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([{ app: "orders-api" }]);
		await send({ resource, events: [raspEvent(evidence)] });
		const [row] = rowsOf(COLLECTOR_TABLES.raspEvents);
		expect(row).toMatchObject({ payload: "", operation: "", attack: "sql_injection", input_key: "query.id" });
		// The code location is not content: kept.
		expect(row.location).toBe("src/routes/orders.ts:42");
	});

	it("stores nothing of them unless the app's settings send snippets", async () => {
		await send({ resource, events: [raspEvent(evidence)] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0]).toMatchObject({ payload: "", operation: "" });
	});

	it("with both, stores them masked again and bounded, emptied with the snippet", async () => {
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([{ app: "orders-api" }]);
		await send({ resource, events: [raspEvent({ ...evidence, "shield360.rasp.operation": `SELECT ${"name, ".repeat(2000)}` })] });
		const [row] = rowsOf(COLLECTOR_TABLES.raspEvents);
		expect(row.payload).toBe("1 OR 1=1 -- [email]");
		expect(String(row.operation).length).toBe(4096);
		expect(String(row.operation).endsWith(" [truncated]")).toBe(true);
		expect(row.snippet_expires_at).toBe("2026-11-05 10:00:00");
	});

	it("drops a malformed code location, keeping the event", async () => {
		await send({ resource, events: [raspEvent({ "shield360.rasp.location": "C:\\Users\\me\\app.ts:12; rm -rf /" })] });
		const [row] = rowsOf(COLLECTOR_TABLES.raspEvents);
		expect(row).toMatchObject({ location: "", attack: "sql_injection" });
	});

	it("never takes evidence from the resource", async () => {
		(prisma.raspSetting.findMany as jest.Mock).mockResolvedValue([{ app: "orders-api" }]);
		await send({ resource: { ...resource, "shield360.rasp.payload": "x", "shield360.rasp.operation": "y" }, events: [raspEvent()] });
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)[0]).toMatchObject({ payload: "", operation: "" });
	});

	it("refuses a caller without an app API key, storing nothing", async () => {
		(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "session", databaseConfigId: TENANT }]);
		const res = await send({ resource, events: [raspEvent(evidence)] });
		expect(res.status).toBeGreaterThanOrEqual(400);
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)).toHaveLength(0);
	});
});
