/**
 * @jest-environment node
 */
jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (_access: unknown, handler: unknown) => handler,
}));
jest.mock("@/lib/audit/route", () => ({
	withAccessLog: (_event: unknown, handler: unknown) => handler,
}));
jest.mock("@/lib/platform/coding-agents/auth", () => ({
	CodingAgentUnauthorizedError: class CodingAgentUnauthorizedError extends Error {},
}));
jest.mock("@/lib/platform/coding-agents/source", () => ({
	requireCodingAgentQueryContext: jest.fn(),
}));
jest.mock("@/lib/platform/coding-agents/queries", () => ({
	listSessions: jest.fn(),
}));
jest.mock("@/lib/platform/coding-agents/classifier", () => ({
	isCodingAgentClassification: () => false,
}));

import { POST } from "@/app/api/coding-agents/sessions/route";
import { codingAgentKey } from "@/lib/platform/agents/agent-key";
import { listSessions } from "@/lib/platform/coding-agents/queries";
import { requireCodingAgentQueryContext } from "@/lib/platform/coding-agents/source";

// The sessions list, as the Costs page and Rex read it.

function request(body: unknown): Request {
	return { json: async () => body } as unknown as Request;
}

beforeEach(() => {
	jest.clearAllMocks();
	(requireCodingAgentQueryContext as jest.Mock).mockResolvedValue({
		userId: "u1",
		organizationId: "o1",
		role: "admin",
		rawRole: "owner",
		dbConfigId: "db-1",
	});
});

describe("POST /api/coding-agents/sessions", () => {
	it("filters to a person, sorts by cost, and gives every row its agent page's key", async () => {
		(listSessions as jest.Mock).mockResolvedValue({
			rows: [
				{ session_id: "s1", vendor: "claude-code", cost_usd: 88.48 },
				{ session_id: "s2", vendor: "", cost_usd: 1 },
			],
			total: 2,
		});

		const res = await POST(
			request({
				timeLimit: { start: "2026-09-17T00:00:00Z", end: "2026-09-24T00:00:00Z" },
				runFilters: { user: "ryanrader" },
				sorting: { type: "cost", direction: "desc" },
				limit: 8,
			})
		);
		const body = (await res.json()) as { records: Array<{ session_id: string; agent_key: string }>; total: number };

		expect(res.status).toBe(200);
		const opts = (listSessions as jest.Mock).mock.calls[0][1];
		expect(opts).toMatchObject({ user: "ryanrader", sortBy: "cost", sortDir: "desc", limit: 8 });
		expect(body.total).toBe(2);
		expect(body.records[0].agent_key).toBe(codingAgentKey("claude-code"));
		// No vendor, no agent page: the key is empty rather than a key to nowhere.
		expect(body.records[1].agent_key).toBe("");
	});

	// SHIELD: the Costs page narrows to a repository, project or model.
	it("passes a repository, project and model filter through, trimmed, and ignores blanks", async () => {
		(listSessions as jest.Mock).mockResolvedValue({ rows: [], total: 0 });

		await POST(
			request({
				runFilters: { repo: " https://github.com/Shield360-AI/shield360-marketing ", project: "shield-ai", model: "", user: 42 },
			})
		);
		const opts = (listSessions as jest.Mock).mock.calls[0][1];
		expect(opts).toMatchObject({
			repo: "https://github.com/Shield360-AI/shield360-marketing",
			project: "shield-ai",
			model: null,
			user: null,
		});
	});
});
