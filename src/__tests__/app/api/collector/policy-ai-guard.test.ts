// SHIELD: the browser extension's AI enforcement settings on the collector
// policy route: validation, keeping what an older client does not send, and
// the audit record of a change. Authorisation has its own suite; an owner is
// signed in so the permission check passes and the handler runs.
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

function request(body?: unknown, rawBody?: string) {
	return {
		headers: { get: () => null },
		json: async () => (rawBody !== undefined ? JSON.parse(rawBody) : body),
	} as unknown as Request;
}

const SESSION = { userId: "u1", databaseConfigId: "db-current" };
const OFF = { browsing: "off", netObserve: false, fingerprintKeys: false };
const BEFORE = {
	...DEFAULT_COLLECTOR_POLICY,
	aiGuard: "block",
	aiGuardKinds: { private_key: "block", email: "warn" },
	aiTools: { deepseek: "block", default: "warn" },
	aiWarnOverride: false,
};
const AI_AUDIT = "collector.policy.ai_guard.update";

beforeEach(() => {
	jest.clearAllMocks();
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, SESSION]);
	(getCollectorPolicy as jest.Mock).mockResolvedValue(BEFORE);
	(updateCollectorPolicy as jest.Mock).mockImplementation(async (_id, policy) => policy);
});

describe("PUT /api/collector/policy — AI enforcement", () => {
	it.each([
		["malformed JSON", undefined, "{not json"],
		["an unknown aiGuard", { ...OFF, aiGuard: "allow" }, undefined],
		["aiGuardKinds as bad JSON text", { ...OFF, aiGuardKinds: "{nope" }, undefined],
		["an unknown kind", { ...OFF, aiGuardKinds: { passport: "block" } }, undefined],
		["a bad kind action", { ...OFF, aiGuardKinds: { ssn: "erase" } }, undefined],
		["a bad vendor id", { ...OFF, aiTools: { "../etc": "block" } }, undefined],
		["a bad tool action", { ...OFF, aiTools: { openai: "mask" } }, undefined],
		["a non-boolean aiWarnOverride", { ...OFF, aiWarnOverride: 1 }, undefined],
	])("returns 400 for %s and saves nothing", async (_label, body, raw) => {
		const res = (await PUT(request(body, raw))) as unknown as TestResponse;
		expect(res.status).toBe(400);
		expect(updateCollectorPolicy).not.toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalledWith(expect.objectContaining({ action: AI_AUDIT }));
	});

	it("keeps every AI setting a client that predates them does not send", async () => {
		await PUT(request(OFF));
		expect((updateCollectorPolicy as jest.Mock).mock.calls[0][1]).toMatchObject({
			aiGuard: "block",
			aiGuardKinds: { private_key: "block", email: "warn" },
			aiTools: { deepseek: "block", default: "warn" },
			aiWarnOverride: false,
		});
		expect(recordAuditEvent).not.toHaveBeenCalledWith(expect.objectContaining({ action: AI_AUDIT }));
	});

	it("keeps the settings left out while saving the one that was sent", async () => {
		await PUT(request({ ...OFF, aiGuard: "warn" }));
		expect((updateCollectorPolicy as jest.Mock).mock.calls[0][1]).toMatchObject({
			aiGuard: "warn",
			aiGuardKinds: { private_key: "block", email: "warn" },
			aiTools: { deepseek: "block", default: "warn" },
			aiWarnOverride: false,
		});
	});

	it("records a change in the audit log with the four settings before and after", async () => {
		await PUT(request({ ...OFF, aiGuard: "mask", aiGuardKinds: { ssn: "block" }, aiTools: { openai: "allow" }, aiWarnOverride: true }));
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: AI_AUDIT,
				category: "change",
				targetType: "collector_policy",
				targetId: "db-current",
				metadata: {
					tenantId: "db-current",
					before: { aiGuard: "block", aiGuardKinds: { email: "warn", private_key: "block" }, aiTools: { default: "warn", deepseek: "block" }, aiWarnOverride: false },
					after: { aiGuard: "mask", aiGuardKinds: { ssn: "block" }, aiTools: { openai: "allow" }, aiWarnOverride: true },
				},
			})
		);
	});

	it("records nothing when the same settings are sent in another key order", async () => {
		await PUT(
			request({
				...OFF,
				aiGuard: "block",
				aiGuardKinds: { email: "warn", private_key: "block" },
				aiTools: { default: "warn", deepseek: "block" },
				aiWarnOverride: false,
			})
		);
		expect(updateCollectorPolicy).toHaveBeenCalled();
		expect(recordAuditEvent).not.toHaveBeenCalledWith(expect.objectContaining({ action: AI_AUDIT }));
	});

	it("records a change from the defaults when no policy was saved before", async () => {
		(getCollectorPolicy as jest.Mock).mockResolvedValue({ ...DEFAULT_COLLECTOR_POLICY });
		await PUT(request({ ...OFF, aiTools: { deepseek: "block" } }));
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: AI_AUDIT,
				metadata: expect.objectContaining({
					before: { aiGuard: "off", aiGuardKinds: {}, aiTools: {}, aiWarnOverride: true },
					after: { aiGuard: "off", aiGuardKinds: {}, aiTools: { deepseek: "block" }, aiWarnOverride: true },
				}),
			})
		);
	});
});
