/**
 * @jest-environment node
 *
 * SHIELD: content capture — captured request contents reach their own ingest
 * from Shield360 Edge instances only; any other device's are dropped, and
 * neither reaches the collector tables.
 */
jest.mock("@/lib/platform/collector/enrollment", () => ({
	...jest.requireActual("@/lib/platform/collector/enrollment"),
	authenticateCollector: jest.fn(async () => ({ id: "dev_1", databaseConfigId: "cfg_a", kind: "machine" })),
}));
jest.mock("@/lib/platform/collector/overrides", () => ({ collectionLookupCached: jest.fn(async () => ({ forPeople: {} })) }));
jest.mock("@/lib/platform/collector/collection-filter", () => ({
	filterCollectorEvents: jest.fn((events: unknown[]) => ({ events, summary: { dropped: 0 } })),
}));
jest.mock("@/lib/platform/collector/guard-source", () => ({ stampGuardSources: jest.fn((events: unknown[]) => events) }));
jest.mock("@/lib/platform/collector/ingest", () => ({
	ingestCollectorEvents: jest.fn(async ({ events }: { events: unknown[] }) => ({ accepted: events.length, unknown: 0, byTable: {} })),
	MAX_EVENTS_PER_REQUEST: 2000,
}));
jest.mock("@/lib/platform/sequence-policies/violations", () => ({ notifyIngestedViolations: jest.fn(async () => undefined) }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: async () => ({ allowed: true, resetMs: 0 }) }) }));
jest.mock("@/lib/platform/capture/ingest", () => ({
	...jest.requireActual("@/lib/platform/capture/ingest"),
	ingestEdgeCaptures: jest.fn(async ({ events }: { events: unknown[] }) => ({ accepted: events.length, withheld: 0, credentials: 0 })),
}));
jest.mock("@/lib/platform/ai-accounts/ingest", () => ({ recordAccountIdentities: jest.fn(async ({ events }: { events: unknown[] }) => events.length) }));

import { POST } from "@/app/api/collector/device/events/route";
import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";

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

const mocked = (fn: unknown) => fn as jest.Mock;
const send = (events: unknown[]) =>
	POST(
		new Request("http://localhost/api/collector/device/events", {
			method: "POST",
			headers: { [COLLECTOR_TOKEN_HEADER]: "token", "content-type": "application/json" },
			body: JSON.stringify({ resource: { "user.name": "jo", "host.name": "JO-MBP" }, events }),
		}) as never
	) as unknown as Promise<TestResponse>;

import { ingestEdgeCaptures } from "@/lib/platform/capture/ingest";
import { authenticateCollector } from "@/lib/platform/collector/enrollment";

const CAPTURE = { name: "shield360.edge.capture", attrs: { "shield360.capture.version": "1", "shield360.capture.request_id": "req-0001" } };
const USAGE = { name: "shield360.collector.usage", attrs: { "shield360.tool.name": "claude-code" } };

beforeEach(() => jest.clearAllMocks());

it("sends an Edge instance's captures to the capture ingest, never to the collector tables", async () => {
	mocked(authenticateCollector).mockResolvedValueOnce({ id: "dev_edge", databaseConfigId: "cfg_a", kind: "edge" });
	const res = await send([USAGE, CAPTURE]);
	expect(res.status).toBe(200);
	expect(mocked(ingestEdgeCaptures)).toHaveBeenCalledWith({ events: [CAPTURE], tenantId: "cfg_a", collectorId: "dev_edge" });
	expect(mocked(ingestCollectorEvents).mock.calls[0][0].events).toEqual([USAGE]);
	expect((await res.json()) as Record<string, unknown>).toMatchObject({ accepted: 2 });
});

it("drops captures from any device that is not an Edge instance", async () => {
	const res = await send([USAGE, CAPTURE]);
	expect(res.status).toBe(200);
	expect(mocked(ingestEdgeCaptures)).not.toHaveBeenCalled();
	expect(JSON.stringify(mocked(ingestCollectorEvents).mock.calls)).not.toContain("shield360.edge.capture");
	expect((await res.json()) as Record<string, unknown>).toMatchObject({ withheld: 1 });
});
