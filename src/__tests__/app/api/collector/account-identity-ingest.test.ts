/**
 * @jest-environment node
 *
 * SHIELD: AI account identity — a collector's account readings are taken out
 * of the batch before anything reaches ClickHouse, and go to their own store
 * where the organisation's email setting is applied. A batch without them
 * never loads that store.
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
jest.mock("@/lib/platform/ai-accounts/ingest", () => ({ recordAccountIdentities: jest.fn(async ({ events }: { events: unknown[] }) => events.length) }));

import { POST } from "@/app/api/collector/device/events/route";
import { COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { ingestCollectorEvents } from "@/lib/platform/collector/ingest";
import { recordAccountIdentities } from "@/lib/platform/ai-accounts/ingest";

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

const READING = { name: "shield360.collector.account_identity", attrs: { "shield360.tool.name": "claude-code", "shield360.account.email": "jo@personal-mail.example", "shield360.account.plan": "claude_max" } };
const USAGE = { name: "shield360.collector.usage", attrs: { "shield360.tool.name": "claude-code" } };

beforeEach(() => jest.clearAllMocks());

it("sends account readings to their own store and never to ClickHouse", async () => {
	const res = await send([USAGE, READING]);
	expect(res.status).toBe(200);
	const ingested = mocked(ingestCollectorEvents).mock.calls[0][0];
	expect(ingested.events).toEqual([USAGE]);
	expect(JSON.stringify(ingested)).not.toContain("personal-mail");
	expect(recordAccountIdentities).toHaveBeenCalledWith({ tenantId: "cfg_a", collectorId: "dev_1", resource: { "user.name": "jo", "host.name": "JO-MBP" }, events: [READING] });
	expect((await res.json()) as Record<string, unknown>).toMatchObject({ accepted: 2 });
});

it("does not touch the account store for a batch without readings", async () => {
	await send([USAGE]);
	expect(recordAccountIdentities).not.toHaveBeenCalled();
});
