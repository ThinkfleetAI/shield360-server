// These suites test what the handler does, not who may call it: authorisation
// has its own suite. An owner is signed in so the route's permission check
// passes and the handler runs.
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({
		kind: "user",
		userId: "test-user",
		organisationId: "test-org",
		roleKey: "owner",
		permissions: new Set(["*"]),
	})),
}));


jest.mock("@/lib/audit/route", () => ({
	...jest.requireActual("@/lib/audit/route"),
	recordAuditEvent: jest.fn(async () => undefined),
}));
// SHIELD: central policy — these suites cover an environment in no
// organisation, which keeps its enforcement in its own row; the organisation
// path has its own suite (central-policy-legacy-route.test.ts).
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
	return {
		...actual,
		getCollectorPolicy: jest.fn(),
		updateCollectorPolicy: jest.fn(),
	};
});

import { GET, PUT } from "@/app/api/collector/policy/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { recordAuditEvent } from "@/lib/audit/route";
import {
	getCollectorPolicy,
	updateCollectorPolicy,
} from "@/lib/platform/collector/policy";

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
		headers: { get: () => null },
		json: async () => {
			if (rawBody !== undefined) return JSON.parse(rawBody);
			return body;
		},
	} as unknown as Request;
}

const OFF = { browsing: "off", netObserve: false, fingerprintKeys: false };
const SESSION = { userId: "u1", databaseConfigId: "db-current" };

describe("GET /api/collector/policy", () => {
	beforeEach(() => jest.clearAllMocks());

	it("reads the policy for the signed-in user's database config", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		(getCollectorPolicy as jest.Mock).mockResolvedValue(OFF);

		const res = (await GET()) as unknown as TestResponse;

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(OFF);
		expect(getCollectorPolicy).toHaveBeenCalledWith("db-current");
	});

	it("returns the session error when there is no signed-in user", async () => {
		const denied = new TestResponse({ err: "Unauthorized" }, { status: 401 });
		(requireCollectorSession as jest.Mock).mockResolvedValue([denied, null]);

		const res = (await GET()) as unknown as TestResponse;

		expect(res.status).toBe(401);
		expect(getCollectorPolicy).not.toHaveBeenCalled();
	});
});

describe("PUT /api/collector/policy", () => {
	beforeEach(() => jest.clearAllMocks());

	it("requires a signed-in user", async () => {
		const denied = new TestResponse({ err: "Unauthorized" }, { status: 401 });
		(requireCollectorSession as jest.Mock).mockResolvedValue([denied, null]);

		const res = (await PUT(
			request({ browsing: "full", netObserve: true, fingerprintKeys: true })
		)) as unknown as TestResponse;

		expect(res.status).toBe(401);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("returns 400 for malformed JSON", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		const res = (await PUT(request(undefined, "{not json"))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("returns 400 for an invalid policy", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		const res = (await PUT(request({ browsing: "everything", netObserve: false }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});

	it("saves a valid policy for the signed-in user's database config", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		const saved = { browsing: "domains", netObserve: true, fingerprintKeys: false, agentGuard: "warn", agentGuardFiles: true, guardFailClosed: false, editPolicy: { rules: [], costPatterns: "off" }, contentCapture: "metadata_only" };
		(updateCollectorPolicy as jest.Mock).mockResolvedValue(saved);

		const res = (await PUT(request(saved))) as unknown as TestResponse;

		expect(res.status).toBe(200);
		expect(await res.json()).toEqual(saved);
		// SHIELD: the AI enforcement settings ride along with their defaults.
		expect(updateCollectorPolicy).toHaveBeenCalledWith("db-current", expect.objectContaining(saved), "u1");
	});

	it("records the collection levels before and after when they change", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "full", netObserve: true, fingerprintKeys: true, contentCapture: "full" });
		const saved = { browsing: "domains", netObserve: false, fingerprintKeys: false, agentGuard: "off", agentGuardFiles: true, editPolicy: { rules: [], costPatterns: "off" }, contentCapture: "minimal" };
		(updateCollectorPolicy as jest.Mock).mockResolvedValue(saved);

		await PUT(request(saved));

		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "collector.policy.collection_levels.update",
				metadata: expect.objectContaining({
					before: { browsing: "full", network: "fingerprints", contentCapture: "full", aiSoftware: "on" },
					after: { browsing: "domains", network: "off", contentCapture: "minimal", aiSoftware: "on" },
				}),
			})
		);
	});

	it("keeps the organization's content capture when an older client leaves it out", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ browsing: "off", netObserve: false, fingerprintKeys: false, contentCapture: "minimal" });
		(updateCollectorPolicy as jest.Mock).mockImplementation(async (_id, policy) => policy);

		await PUT(request({ browsing: "domains", netObserve: false }));

		expect(updateCollectorPolicy).toHaveBeenCalledWith("db-current", expect.objectContaining({ contentCapture: "minimal" }), "u1");
	});

	it("records nothing extra when the levels did not move", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		const same = { browsing: "off", netObserve: false, fingerprintKeys: false, agentGuard: "warn", agentGuardFiles: true, editPolicy: { rules: [], costPatterns: "off" }, contentCapture: "full" };
		(getCollectorPolicy as jest.Mock).mockResolvedValue(same);
		(updateCollectorPolicy as jest.Mock).mockResolvedValue(same);

		await PUT(request(same));

		expect(recordAuditEvent).not.toHaveBeenCalled();
	});
});

// SHIELD: prompt-injection settings.
describe("PUT /api/collector/policy — prompt injection", () => {
	beforeEach(() => {
		jest.clearAllMocks();
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
		(updateCollectorPolicy as jest.Mock).mockImplementation(async (_id, policy) => policy);
	});

	const BEFORE = { ...OFF, agentGuard: "off", contentCapture: "full", injectionMode: "block", gatewayInjectionMode: "block", injectionLlmCheck: true };

	it("keeps what a client that predates the settings does not send", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue(BEFORE);
		await PUT(request(OFF));
		expect((updateCollectorPolicy as jest.Mock).mock.calls[0][1]).toMatchObject({ injectionMode: "block", gatewayInjectionMode: "block", injectionLlmCheck: true });
		expect(recordAuditEvent).not.toHaveBeenCalledWith(expect.objectContaining({ action: "collector.policy.injection.update" }));
	});

	it("records a change to them in the audit log, before and after", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue(BEFORE);
		await PUT(request({ ...OFF, injectionMode: "warn", gatewayInjectionMode: "off", injectionLlmCheck: false }));
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "collector.policy.injection.update",
				metadata: expect.objectContaining({
					before: { injectionMode: "block", gatewayInjectionMode: "block", injectionLlmCheck: true },
					after: { injectionMode: "warn", gatewayInjectionMode: "off", injectionLlmCheck: false },
				}),
			})
		);
	});

	it("refuses a mode it does not know with 400", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue(BEFORE);
		const res = (await PUT(request({ ...OFF, gatewayInjectionMode: "maybe" }))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
	});
});
