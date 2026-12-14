/**
 * @jest-environment node
 *
 * SHIELD: guard heartbeats — an SDK says which guards it runs, in which mode.
 * Heartbeats go to their own table, never the guard decisions table, so no
 * decision count, report or detection changes; only the app, environment,
 * modes and SDK name and version are kept; malformed ones are dropped.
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
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";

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
const beats = () => insert.mock.calls.filter(([a]) => a.table === COLLECTOR_TABLES.guardHeartbeats).flatMap(([a]) => a.values);
const heartbeat = (attrs: Record<string, unknown> = {}) => ({
	name: COLLECTOR_EVENTS.guardHeartbeat,
	time: "2026-10-29T10:00:00Z",
	attrs: {
		"shield360.guard.app": "checkout-api",
		"shield360.guard.modes": JSON.stringify({ pii: "block", prompt_injection: "warn", moderation: "off" }),
		"shield360.guard.injection": "true",
		"shield360.sdk.name": "shield360-typescript",
		"shield360.sdk.version": "1.3.0",
		...attrs,
	},
});
const send = async (body: unknown) =>
	(await POST(new Request("http://x/api/guard/events", { method: "POST", body: JSON.stringify(body) }))) as unknown as TestResponse;
const RESOURCE = { "service.name": "checkout-api", "deployment.environment": "production", "host.name": "pod-7f9", "user.name": "node" };

beforeEach(() => {
	jest.clearAllMocks();
	insert.mockResolvedValue({ err: null, data: {} });
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { via: "apiKey", databaseConfigId: TENANT }]);
});

it("stores a heartbeat in its own table with only what it may carry", async () => {
	const res = await send({ resource: RESOURCE, events: [heartbeat({ "shield360.guard.prompt": "secret text" })] });
	expect(res.status).toBe(200);
	expect(rows()).toEqual([]);
	const [row] = beats();
	expect(row).toMatchObject({
		[TENANT_COLUMN]: TENANT,
		collector_id: "sdk",
		app: "checkout-api",
		environment: "production",
		modes: '{"moderation":"off","pii":"block","prompt_injection":"warn"}',
		enforcing: 1,
		injection: 1,
		sdk_name: "shield360-typescript",
		sdk_version: "1.3.0",
		host_name: "",
		user_name: "",
	});
	expect(JSON.stringify(row)).not.toContain("secret text");
});

it("works out enforcing and injection from the modes, not the SDK's flag", async () => {
	await send({ resource: RESOURCE, events: [heartbeat({ "shield360.guard.modes": '{"pii":"off","prompt_injection":"off"}', "shield360.guard.injection": "true" })] });
	expect(beats()[0]).toMatchObject({ enforcing: 0, injection: 0 });
});

it("drops malformed heartbeats", async () => {
	await send({
		resource: { "service.name": "x'); DROP TABLE t; --" },
		events: [
			heartbeat({ "shield360.guard.app": "" }),
			heartbeat({ "shield360.guard.app": "ok-app", "shield360.guard.modes": '{"pii":"maybe"}' }),
			heartbeat({ "shield360.guard.app": "ok-app", "shield360.guard.modes": "not json" }),
			heartbeat({ "shield360.guard.app": "ok-app", "shield360.guard.modes": '{"Bad Kind!":"block"}' }),
		],
	});
	expect(beats()).toEqual([]);
});

it("leaves the guard decisions table exactly as decisions alone would", async () => {
	await send({ resource: RESOURCE, events: [decision()] });
	const alone = rows().map(({ ingested_at: _i, ...r }) => r);
	insert.mockClear();
	await send({ resource: RESOURCE, events: [heartbeat(), decision(), heartbeat()] });
	expect(rows().map(({ ingested_at: _i, ...r }) => r)).toEqual(alone);
	expect(beats()).toHaveLength(2);
});
