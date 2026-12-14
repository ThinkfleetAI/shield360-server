/**
 * @jest-environment node
 */
// SHIELD: AI software inventory — the settings route: who may change the
// setting, malformed input, and what a client that predates it keeps.
const mockPrincipal: { current: unknown } = { current: null };
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => mockPrincipal.current),
}));
jest.mock("@/lib/audit/route", () => ({
	...jest.requireActual("@/lib/audit/route"),
	recordAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/collector/enforcement-store", () => ({
	organisationIdOfConfig: jest.fn(async () => null),
	effectiveEnforcementPolicy: jest.fn(),
	getEnvironmentOverrides: jest.fn(),
	saveEnvironmentOverrides: jest.fn(),
}));
jest.mock("@/lib/platform/collector/session", () => ({
	requireCollectorSession: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => {
	const actual = jest.requireActual("@/lib/platform/collector/policy");
	return { ...actual, getCollectorPolicy: jest.fn(), updateCollectorPolicy: jest.fn() };
});

import { PUT } from "@/app/api/collector/policy/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { recordAuditEvent } from "@/lib/audit/route";
import { DEFAULT_COLLECTOR_POLICY, getCollectorPolicy, updateCollectorPolicy } from "@/lib/platform/collector/policy";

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

function request(body?: unknown, raw?: string) {
	return {
		headers: { get: () => null },
		url: "http://localhost/api/collector/policy",
		method: "PUT",
		json: async () => (raw !== undefined ? JSON.parse(raw) : body),
	} as unknown as Request;
}

const OWNER = { kind: "user", userId: "u1", organisationId: "org-1", roleKey: "owner", permissions: new Set(["*"]) };
const VIEWER = { kind: "user", userId: "u2", organisationId: "org-1", roleKey: "viewer", permissions: new Set(["collector.read"]) };
const SESSION = { userId: "u1", databaseConfigId: "db-current" };

beforeEach(() => {
	jest.clearAllMocks();
	mockPrincipal.current = OWNER;
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
	(getCollectorPolicy as jest.Mock).mockResolvedValue({ ...DEFAULT_COLLECTOR_POLICY });
	(updateCollectorPolicy as jest.Mock).mockImplementation(async (_id, policy) => policy);
});

describe("PUT /api/collector/policy — aiSoftware", () => {
	it("refuses a caller who is not signed in", async () => {
		mockPrincipal.current = null;
		const res = (await PUT(request({ browsing: "off", netObserve: false, aiSoftware: false }))) as unknown as TestResponse;
		expect([401, 403]).toContain(res.status);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("refuses a role that may read the policy but not change it", async () => {
		mockPrincipal.current = VIEWER;
		const res = (await PUT(request({ browsing: "off", netObserve: false, aiSoftware: false }))) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("answers malformed JSON and a non-boolean setting with 400", async () => {
		const bad = (await PUT(request(undefined, "{not json"))) as unknown as TestResponse;
		expect(bad.status).toBe(400);
		const wrong = (await PUT(request({ browsing: "off", netObserve: false, aiSoftware: "off" }))) as unknown as TestResponse;
		expect(wrong.status).toBe(400);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("turns it off and records the change of collection levels", async () => {
		const res = (await PUT(request({ browsing: "off", netObserve: false, aiSoftware: false }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect((updateCollectorPolicy as jest.Mock).mock.calls[0][1].aiSoftware).toBe(false);
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "collector.policy.collection_levels.update",
				metadata: expect.objectContaining({ before: expect.objectContaining({ aiSoftware: "on" }), after: expect.objectContaining({ aiSoftware: "off" }) }),
			})
		);
	});

	it("keeps the saved setting when an older client leaves it out", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ ...DEFAULT_COLLECTOR_POLICY, aiSoftware: false });
		await PUT(request({ browsing: "domains", netObserve: false }));
		expect((updateCollectorPolicy as jest.Mock).mock.calls[0][1].aiSoftware).toBe(false);
	});
});
