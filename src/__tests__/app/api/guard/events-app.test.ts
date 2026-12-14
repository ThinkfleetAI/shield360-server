/**
 * @jest-environment node
 *
 * SHIELD: security per app — the app on a guard decision is platform-owned:
 * the SDK route names it from the report (record, resource service.name, or
 * an older SDK's client label), only well-formed names are kept, and an
 * enrolled device can never attribute its records to an app.
 */
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn() }));
jest.mock("@/lib/security/guard/alerts", () => ({ notifyGuardDecisions: jest.fn(async () => undefined) }));
jest.mock("@/lib/security/guard/model-alerts", () => ({ notifyUnapprovedModels: jest.fn(async () => undefined) }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async () => ({
		settings: { storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true },
	})),
}));

import { POST } from "@/app/api/guard/events/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { connectorDataCollector } from "@/lib/platform/common";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { COLLECTOR_EVENTS, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";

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
const rows = () => insert.mock.calls.filter(([a]) => a.table === COLLECTOR_TABLES.guardEvents).flatMap(([a]) => a.values);
const decision = (attrs: Record<string, string> = {}) => ({
	name: COLLECTOR_EVENTS.guardDecision,
	time: "2026-10-29T10:00:00Z",
	attrs: { "shield360.guard.event_id": "ev-1", "shield360.guard.action": "block", "shield360.guard.kinds": "ssn", ...attrs },
});
const send = async (body: unknown) =>
	(await POST(new Request("http://x/api/guard/events", { method: "POST", body: JSON.stringify(body) }))) as unknown as TestResponse;

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null, data: {} });
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT }]);
});

describe("SDK guard reports", () => {
	it("keep the app the SDK names on the record", async () => {
		expect((await send({ events: [decision({ "shield360.guard.client": "bot", "shield360.guard.app": "checkout-api" })] })).status).toBe(200);
		expect(rows()[0]).toMatchObject({ source: "sdk", client: "bot", app: "checkout-api" });
	});

	it("take the resource's service.name, then an older SDK's client label", async () => {
		await send({ resource: { "service.name": "billing" }, events: [decision({ "shield360.guard.client": "bot" })] });
		await send({ events: [decision({ "shield360.guard.client": "support-bot" })] });
		expect(rows().map((r) => r.app)).toEqual(["billing", "support-bot"]);
	});

	it("drop a name that could not be a service name", async () => {
		await send({ resource: { "service.name": "x'); DROP TABLE t; --" }, events: [decision({ "shield360.guard.app": "bad\\name" })] });
		expect(rows()[0].app).toBe("");
	});
});

describe("other writers", () => {
	it("an enrolled device cannot name an app, on the record or its resource", async () => {
		await ingestCollectorEvents({
			events: [decision({ "shield360.guard.app": "checkout-api" })],
			resource: { "host.name": "laptop" },
			tenantId: TENANT,
			collectorId: "dev-1",
		});
		expect(rows()[0].app).toBe("");
	});

	it("injection detections from a device carry no app either", async () => {
		await ingestCollectorEvents({
			events: [{ name: COLLECTOR_EVENTS.injectionDetection, time: "2026-10-29T10:00:00Z", attrs: { "shield360.injection.event_id": "i-1", "shield360.injection.app": "checkout-api" } }],
			tenantId: TENANT,
			collectorId: "dev-1",
		});
		const [row] = insert.mock.calls.filter(([a]) => a.table === COLLECTOR_TABLES.injectionEvents).flatMap(([a]) => a.values);
		expect(row.app).toBe("");
	});
});
