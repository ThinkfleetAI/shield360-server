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
jest.mock("@/lib/platform/agents/version-filter", () => ({
	getVersionWindow: jest.fn(),
}));
jest.mock("@/lib/platform/agents/logger", () => ({
	agentsLogger: { error: jest.fn(), info: jest.fn(), warn: jest.fn() },
}));
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));

import { GET } from "@/app/api/agents/[agentKey]/graph/node/route";
import { getAgent } from "@/lib/platform/agents";
import { resolveAggregateGraphClickHouseId } from "@/lib/platform/agents/aggregate-graph";
import { getVersionWindow } from "@/lib/platform/agents/version-filter";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { withRouteAccess } from "@/lib/access/route-access";

// Captured at import, before beforeEach clears mock state.
const wrapCalls = [...(withRouteAccess as jest.Mock).mock.calls];

const AGENT_KEY = "0123456789abcdef";

function call(query: string, agentKey = AGENT_KEY) {
	return GET(new Request(`http://localhost/api/agents/${agentKey}/graph/node?${query}`), {
		params: Promise.resolve({ agentKey }),
	});
}

beforeEach(() => {
	jest.clearAllMocks();
	(getAgent as jest.Mock).mockResolvedValue({
		agent_key: AGENT_KEY,
		service_name: "support-bot",
		environment: "production",
	});
	(resolveAggregateGraphClickHouseId as jest.Mock).mockResolvedValue("db-9");
	(intelligenceDataCollector as jest.Mock).mockResolvedValue({ data: [] });
});

describe("GET /api/agents/[agentKey]/graph/node", () => {
	it("is wrapped with the same access check as the graph route", () => {
		expect(wrapCalls).toHaveLength(1);
		expect(wrapCalls[0][0]).toBe("observability.read");
		expect(wrapCalls[0][2]).toEqual({ requireDbConfig: true });
		expect(typeof wrapCalls[0][1]).toBe("function");
	});

	it.each([
		["no span name", "kind=span"],
		["an unknown kind", "name=chat&kind=agent"],
		["a malformed window", "name=chat&start=nope&end=nope"],
		["a malformed version", "name=chat&versionHash=a%27b"],
	])("returns 400 for %s", async (_label, query) => {
		const res = await call(query);
		expect(res.status).toBe(400);
		const body = await res.json();
		expect(typeof body.err).toBe("string");
		expect(getAgent).not.toHaveBeenCalled();
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("returns 400 for a malformed agent key", async () => {
		const res = await call("name=chat", "abc'--");
		expect(res.status).toBe(400);
		expect(getAgent).not.toHaveBeenCalled();
	});

	it("returns 404 when the agent does not exist", async () => {
		(getAgent as jest.Mock).mockResolvedValue(null);
		const res = await call("name=chat");
		expect(res.status).toBe(404);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("returns 404 when the version does not exist", async () => {
		(getVersionWindow as jest.Mock).mockResolvedValue(null);
		const res = await call("name=chat&versionHash=v1");
		expect(res.status).toBe(404);
		expect(intelligenceDataCollector).not.toHaveBeenCalled();
	});

	it("resolves the agent, then queries its service in the graph's database", async () => {
		(getVersionWindow as jest.Mock).mockResolvedValue({
			versionHash: "v1",
			firstSeen: "2026-09-01 00:00:00",
			lastSeen: "2026-09-27 00:00:00",
			hasAttributeSpans: false,
		});
		const res = await call(
			"name=lookup_weather&kind=tool&start=2026-09-26T00:00:00.000Z&end=2026-09-27T00:00:00.000Z&versionHash=v1"
		);
		expect(res.status).toBe(200);
		expect(getAgent).toHaveBeenCalledWith({ agentKey: AGENT_KEY });
		expect(getVersionWindow).toHaveBeenCalledWith(AGENT_KEY, "v1");
		expect(resolveAggregateGraphClickHouseId).toHaveBeenCalledWith(
			expect.objectContaining({ serviceName: "support-bot", environment: "production" })
		);
		const calls = (intelligenceDataCollector as jest.Mock).mock.calls;
		expect(calls.length).toBe(4);
		for (const [params, , dbConfigId] of calls) {
			expect(dbConfigId).toBe("db-9");
			expect(params.query).toContain("ServiceName = 'support-bot'");
			expect(params.query).toContain("'lookup_weather'");
		}
		const body = await res.json();
		expect(body.data).toMatchObject({ name: "lookup_weather", kind: "tool", summary: { calls: 0 } });
	});

	it("returns 500 without leaking the database error", async () => {
		(intelligenceDataCollector as jest.Mock).mockResolvedValue({ err: "Code: 60. Table secret.x" });
		const res = await call("name=chat");
		expect(res.status).toBe(500);
		const body = await res.json();
		expect(body.err).not.toContain("secret");
	});
});
