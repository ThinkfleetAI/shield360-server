// The approved AI list: who may read and change it, and what a change must look like.
jest.mock("@/lib/platform/common", () => ({
	intelligenceDataCollector: jest.fn(),
	connectorDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(),
}));
jest.mock("@/lib/platform/governance/approved-models", () => {
	const actual = jest.requireActual("@/lib/platform/governance/approved-models");
	return { ...actual, getApprovedModelsPolicy: jest.fn(), updateApprovedModelsPolicy: jest.fn() };
});

import { GET, PUT } from "@/app/api/governance/approved-models/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { getApprovedModelsPolicy, updateApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";
import { currentPrincipal } from "@/lib/rbac/permissions";

class TestResponse {
	status: number;
	private body: unknown;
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

function request(body?: unknown, rawBody?: string) {
	return {
		method: "PUT",
		headers: { get: () => null },
		json: async () => (rawBody !== undefined ? JSON.parse(rawBody) : body),
		clone() {
			return this;
		},
	} as unknown as Request;
}

const principal = currentPrincipal as jest.Mock;
const session = requireCollectorSession as jest.Mock;
const getPolicy = getApprovedModelsPolicy as jest.Mock;
const updatePolicy = updateApprovedModelsPolicy as jest.Mock;

const asRole = (permissions: string[]) =>
	principal.mockResolvedValue({ kind: "user", userId: "user-1", organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) });

const valid = { enabled: true, providers: ["anthropic"], models: ["claude-*"] };

beforeEach(() => {
	jest.clearAllMocks();
	asRole(["*"]);
	session.mockResolvedValue([null, { userId: "user-1", databaseConfigId: "cfg-1" }]);
});

describe("GET /api/governance/approved-models", () => {
	it("returns the policy for the session's database config", async () => {
		getPolicy.mockResolvedValue({ enabled: false, providers: [], models: [] });
		const response = await GET();
		expect(response.status).toBe(200);
		expect(getPolicy).toHaveBeenCalledWith("cfg-1");
	});

	it("refuses a role that cannot view the fleet", async () => {
		asRole(["metrics.read"]);
		const response = await GET();
		expect(response.status).toBe(403);
		expect(getPolicy).not.toHaveBeenCalled();
	});

	it("answers with the session's refusal", async () => {
		session.mockResolvedValue([TestResponse.json({ err: "no" }, { status: 404 }), null]);
		expect((await GET()).status).toBe(404);
		expect(getPolicy).not.toHaveBeenCalled();
	});
});

describe("PUT /api/governance/approved-models", () => {
	it("refuses a role that may view but not change what is collected", async () => {
		asRole(["collector.read"]);
		const response = await PUT(request(valid) as any);
		expect(response.status).toBe(403);
		expect(updatePolicy).not.toHaveBeenCalled();
	});

	it("returns 400 for malformed JSON and for an invalid policy", async () => {
		expect((await PUT(request(undefined, "{not json") as any)).status).toBe(400);
		expect((await PUT(request({ ...valid, providers: ["bad'name"] }) as any)).status).toBe(400);
		expect((await PUT(request({ enabled: true, providers: [] }) as any)).status).toBe(400);
		expect(updatePolicy).not.toHaveBeenCalled();
	});

	it("saves the normalized policy for the session's own database config", async () => {
		updatePolicy.mockImplementation(async (_id: string, policy: unknown) => policy);
		const response = await PUT(request({ ...valid, providers: ["Claude"] }) as any);
		expect(response.status).toBe(200);
		expect(updatePolicy).toHaveBeenCalledWith("cfg-1", valid, "user-1");
		await expect(response.json()).resolves.toEqual({ policy: valid });
	});
});
