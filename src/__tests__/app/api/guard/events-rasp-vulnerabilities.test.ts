/**
 * @jest-environment node
 *
 * SHIELD: passive IAST — vulnerability reports arrive on /api/guard/events
 * beside RASP events. Each is checked field by field; one that fails is
 * dropped and counted as rejected. They go to their own table, keyed by
 * fingerprint, with the tenant's RASP events period; an enrolled device
 * cannot write them.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/security/guard/alerts", () => ({ notifyGuardDecisions: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/guard/model-alerts", () => ({ notifyUnapprovedModels: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/rasp/alerts", () => ({ notifyRaspEvents: jest.fn(async () => undefined) }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { raspSetting: { findMany: jest.fn(async () => []) } } }));
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async () => ({ settings: { storeContent: true, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true } })),
	raspRetentionFor: jest.fn(async () => ({ events: 60, components: 14, snippets: 7 })),
}));

import { POST } from "@/app/api/guard/events/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { connectorDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { notifyRaspEvents } from "@/lib/security/rasp/alerts";
import { raspVulnFingerprint } from "@/lib/security/rasp/vulnerabilities";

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

const insert = connectorDataCollector as jest.Mock;
const rowsOf = (table: string) => insert.mock.calls.filter(([a]) => a.table === table).flatMap(([a]) => a.values);
const FP = raspVulnFingerprint("/api/orders/:id", "pg.query", "query.email", "vuln.sql_concat");
const vuln = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.raspVulnerability,
	time: "2026-10-29T10:00:00Z",
	attrs: {
		"shield360.rasp.kind": "vulnerability",
		"shield360.rasp.event_id": "b".repeat(32),
		"shield360.rasp.rule": "vuln.sql_concat",
		"shield360.rasp.sink": "pg.query",
		"shield360.rasp.source": "request",
		"shield360.rasp.input_key": "query.email",
		"shield360.rasp.route": "/api/orders/:id",
		"shield360.rasp.method": "GET",
		"shield360.rasp.language": "node",
		"shield360.rasp.vuln.fingerprint": FP,
		"shield360.rasp.vuln.position": "string",
		"shield360.rasp.vuln.location": "src/routes/orders.ts:42",
		"shield360.rasp.count": "2",
		...attrs,
	},
});
const resource = { "service.name": "orders-api", "host.name": "pod-1", "deployment.environment": "staging" };
const send = async (body: unknown) => (await POST(new Request("http://x/api/guard/events", { method: "POST", body: JSON.stringify(body) }))) as unknown as TestResponse;

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null, data: {} });
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: "cfg-acme" }]);
});

describe("vulnerability reports on /api/guard/events", () => {
	it("stores a well-formed report in its own table, with the environment and the events period", async () => {
		const res = await send({ resource, events: [vuln()] });
		expect(await res.json()).toMatchObject({ accepted: 1, rejected: 0, unknown: 0 });
		const [row] = rowsOf(COLLECTOR_TABLES.raspVulnerabilities);
		expect(row).toMatchObject({
			app: "orders-api",
			fingerprint: FP,
			rule: "vuln.sql_concat",
			input_key: "query.email",
			location: "src/routes/orders.ts:42",
			environment: "staging",
			count: 2,
			database_config_id: "cfg-acme",
			collector_id: "sdk",
			expires_at: "2026-12-28 10:00:00",
		});
		expect(rowsOf(COLLECTOR_TABLES.raspEvents)).toEqual([]);
		expect(notifyRaspEvents).not.toHaveBeenCalled();
	});

	it("rejects a report whose fingerprint is not its own, and stores nothing of it", async () => {
		const res = await send({ resource, events: [vuln({ "shield360.rasp.input_key": "query.id" })] });
		expect(await res.json()).toMatchObject({ accepted: 0, rejected: 1 });
		expect(rowsOf(COLLECTOR_TABLES.raspVulnerabilities)).toEqual([]);
	});

	it("cannot be written by an enrolled device", async () => {
		const out = await ingestCollectorEvents({ events: [vuln()], resource, tenantId: "cfg-acme", collectorId: "device-1" });
		expect(out).toMatchObject({ accepted: 0, unknown: 1 });
	});
});
