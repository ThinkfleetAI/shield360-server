/**
 * @jest-environment node
 *
 * SHIELD: the app hub — the agent page's header shows the same connection
 * light as the list: the later of last_seen and the app's guard heartbeat,
 * read from the caller's tenant.
 */
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_access: unknown, handler: unknown) => handler }));
const mockAgent = jest.fn();
jest.mock("@/lib/platform/agents", () => ({ getAgent: (...a: unknown[]) => mockAgent(...a) }));
jest.mock("@/lib/platform/agents/snapshot", () => ({ getLatestVersion: jest.fn(async () => null) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, "cfg_1"]) }));
const mockCollector = jest.fn();
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: unknown[]) => mockCollector(...a) }));

import { GET } from "@/app/api/agents/[agentKey]/snapshot/route";

const call = (key: string) => GET(new Request(`http://x/api/agents/${key}/snapshot`), { params: Promise.resolve({ agentKey: key }) });

beforeEach(() => jest.clearAllMocks());

it("lights the agent from its recent heartbeat", async () => {
	mockAgent.mockResolvedValue({ agent_key: "k1", service_name: "orders", source: "sdk", last_seen: "2026-01-01 00:00:00" });
	const recent = new Date(Date.now() - 60_000).toISOString().replace("T", " ").replace("Z", "");
	mockCollector.mockResolvedValue({ data: [{ app: "orders", last: recent }] });
	const body = (await (await call("k1")).json()) as { data: { agent: { connection: string; last_activity: string } } };
	expect(body.data.agent.connection).toBe("connected");
	expect(mockCollector.mock.calls[0][2]).toBe("cfg_1");
});

it("is still served, as disconnected, when the heartbeat read fails", async () => {
	mockAgent.mockResolvedValue({ agent_key: "k1", service_name: "orders", source: "sdk", last_seen: "2026-01-01 00:00:00" });
	mockCollector.mockResolvedValue({ err: "no such table" });
	const body = (await (await call("k1")).json()) as { data: { agent: { connection: string } } };
	expect(body.data.agent.connection).toBe("disconnected");
});

it("answers 404 for an unknown agent", async () => {
	mockAgent.mockResolvedValue(null);
	expect((await call("nope")).status).toBe(404);
});
