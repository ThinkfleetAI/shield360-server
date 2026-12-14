/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: jest.fn((_access: unknown, handler: unknown) => handler),
}));
jest.mock("@/lib/platform/agents", () => ({ getAgent: jest.fn() }));
jest.mock("@/lib/platform/agents/aggregate-graph", () => ({
	resolveAggregateGraphClickHouseId: jest.fn(),
}));
jest.mock("@/lib/platform/agents/logger", () => ({
	agentsLogger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/lib/platform/traffic/agent-traffic", () => ({
	getAgentTraffic: jest.fn(),
	getTrafficEdge: jest.fn(),
	getAgentTrafficReplay: jest.fn(),
}));

import { GET as mapGET } from "@/app/api/agents/[agentKey]/traffic/route";
import { GET as edgeGET } from "@/app/api/agents/[agentKey]/traffic/edge/route";
import { GET as replayGET } from "@/app/api/agents/[agentKey]/traffic/replay/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { getAgent } from "@/lib/platform/agents";
import { resolveAggregateGraphClickHouseId } from "@/lib/platform/agents/aggregate-graph";
import { getAgentTraffic, getAgentTrafficReplay, getTrafficEdge } from "@/lib/platform/traffic/agent-traffic";

const wrapCalls = [...(withRouteAccess as jest.Mock).mock.calls];
const AGENT_KEY = "0123456789abcdef";

type Handler = (r: Request, c: { params: Promise<{ agentKey: string }> }) => Promise<Response>;
function call(handler: unknown, path: string, query: string, agentKey = AGENT_KEY) {
	return (handler as Handler)(new Request(`http://localhost/api/agents/${agentKey}/${path}?${query}`), {
		params: Promise.resolve({ agentKey }),
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	(getAgent as jest.Mock).mockResolvedValue({ agent_key: AGENT_KEY, service_name: "support-bot", environment: "production" });
	(resolveAggregateGraphClickHouseId as jest.Mock).mockResolvedValue("db-9");
	(getAgentTraffic as jest.Mock).mockResolvedValue({ targets: [] });
	(getTrafficEdge as jest.Mock).mockResolvedValue({ recent: [] });
});

describe("agent traffic routes", () => {
	it("use the same access check as the call graph", () => {
		expect(wrapCalls).toHaveLength(3);
		for (const c of wrapCalls) {
			expect(c[0]).toBe("observability.read");
			expect(c[2]).toEqual({ requireDbConfig: true });
		}
	});

	it.each([
		["map", mapGET, "traffic"],
		["edge", edgeGET, "traffic/edge"],
		["replay", replayGET, "traffic/replay"],
	])("%s refuses a malformed agent key", async (_n, handler, path) => {
		const res = await call(handler, path, "kind=model&target=x", "../../etc");
		expect(res.status).toBe(400);
		expect(getAgent).not.toHaveBeenCalled();
	});

	it("map refuses a malformed window", async () => {
		const res = await call(mapGET, "traffic", "start=nope&end=2026-09-29T10:00:00Z");
		expect(res.status).toBe(400);
	});

	it("edge refuses an unknown kind", async () => {
		const res = await call(edgeGET, "traffic/edge", "kind=prompt&target=x");
		expect(res.status).toBe(400);
		expect(getTrafficEdge).not.toHaveBeenCalled();
	});

	it("404s an agent outside the current project", async () => {
		(getAgent as jest.Mock).mockResolvedValue(null);
		expect((await call(mapGET, "traffic", "")).status).toBe(404);
		expect((await call(edgeGET, "traffic/edge", "kind=model&target=x")).status).toBe(404);
		expect(getAgentTraffic).not.toHaveBeenCalled();
	});

	it("scopes the map to the agent's service and environment in the caller's database", async () => {
		const res = await call(mapGET, "traffic", "start=2026-09-29T10:00:00Z&end=2026-09-29T11:00:00Z");
		expect(res.status).toBe(200);
		expect(getAgentTraffic).toHaveBeenCalledWith(
			{ serviceName: "support-bot", environment: "production" },
			{ start: new Date("2026-09-29T10:00:00Z"), end: new Date("2026-09-29T11:00:00Z") },
			"db-9"
		);
	});

	it("scopes an edge the same way", async () => {
		await call(edgeGET, "traffic/edge", "kind=tool&target=search");
		expect(getTrafficEdge).toHaveBeenCalledWith(
			expect.objectContaining({ kind: "tool", target: "search" }),
			{ serviceName: "support-bot", environment: "production" },
			"db-9"
		);
	});

	it("scopes a replay the same way, and refuses a bad window", async () => {
		(getAgentTrafficReplay as jest.Mock).mockResolvedValue({ events: [] });
		expect((await call(replayGET, "traffic/replay", "start=x&end=y")).status).toBe(400);
		await call(replayGET, "traffic/replay", "start=2026-09-29T10:00:00Z&end=2026-09-29T11:00:00Z");
		expect(getAgentTrafficReplay).toHaveBeenCalledWith(
			{ serviceName: "support-bot", environment: "production" },
			{ start: new Date("2026-09-29T10:00:00Z"), end: new Date("2026-09-29T11:00:00Z") },
			"db-9"
		);
	});

	it("hides internal errors", async () => {
		(getAgentTraffic as jest.Mock).mockRejectedValue(new Error("ClickHouse said: secret-host"));
		const res = await call(mapGET, "traffic", "");
		expect(res.status).toBe(500);
		expect(JSON.stringify(await res.json())).not.toContain("secret-host");
	});
});
