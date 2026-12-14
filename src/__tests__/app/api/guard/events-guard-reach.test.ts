/**
 * @jest-environment node
 *
 * SHIELD: CVE function guards — the SDK's guard reports (a shield360.rasp.guards
 * record with its own guards array) arrive on /api/guard/events. Each entry is
 * checked; one out of contract is dropped and counted, a malformed record never
 * fails the request or the other records, and the tenant is the key's.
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

const GUARDS = "shield360_rasp_guard_reach";
const entry = { id: "guard.cve_2021_23337.lodash_template", wrapped: true, version: "4.17.20", calls: 12, inputCalls: 3, firstCallAt: "2026-12-01T10:00:00.000Z" };
const guardRecord = (guards: unknown, attrs: Record<string, unknown> = { "shield360.rasp.app": "orders-api" }) => ({ name: "shield360.rasp.guards", time: "2026-12-01T10:00:05Z", attrs, guards });

describe("CVE function guard reports on /api/guard/events", () => {
	it("stores each checked guard for the record's app under the key's tenant", async () => {
		const res = await send({ resource, events: [component(), guardRecord([entry])] });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 1, unknown: 0, rejected: 0, guards: 1, guardsRejected: 0 });
		expect(rowsOf(GUARDS)).toEqual([expect.objectContaining({ app: "orders-api", guard_id: entry.id, wrapped: 1, calls: 12, input_calls: 3, database_config_id: TENANT })]);
		expect(rowsOf(COLLECTOR_TABLES.raspComponents)).toHaveLength(1);
	});

	it("takes the app from the resource when the record names none, never a tenant from the body", async () => {
		await send({ resource, events: [{ ...guardRecord([entry], {}), database_config_id: "cfg-other" }] });
		expect(rowsOf(GUARDS)).toEqual([expect.objectContaining({ app: "orders-api", database_config_id: TENANT })]);
	});

	it("drops entries out of contract and counts them, keeping the rest", async () => {
		const res = await send({ resource, events: [guardRecord([entry, { ...entry, id: "Bad Id" }, { ...entry, id: "guard.x.y", calls: -1 }, "junk"])] });
		expect(await res.json()).toMatchObject({ guards: 1, guardsRejected: 3, unknown: 0 });
	});

	it.each([
		["not an array", { a: 1 }],
		["missing", undefined],
		["more than 256", Array.from({ length: 257 }, () => entry)],
	])("ignores a record whose guards are %s, without failing the rest", async (_, guards) => {
		const res = await send({ resource, events: [component(), guardRecord(guards)] });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 1, guards: 0 });
		expect(rowsOf(GUARDS)).toEqual([]);
	});

	it("answers the report as stored when the guard table write fails", async () => {
		insert.mockImplementation(async (a: { table: string }) => (a.table === GUARDS ? { err: "boom" } : { err: null, data: {} }));
		const res = await send({ resource, events: [component(), guardRecord([entry])] });
		expect(res.status).toBe(200);
		expect(await res.json()).toMatchObject({ accepted: 1, guards: 0 });
	});
});
