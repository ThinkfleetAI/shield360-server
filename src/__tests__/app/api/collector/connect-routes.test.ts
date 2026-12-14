/**
 * @jest-environment node
 */

// SHIELD: the connection-code routes. Creating a code needs a signed-in user
// with the enrol permission and is scoped to their current environment;
// redeeming one is public, answers the extension with CORS, refuses malformed
// input with 400, and is rate limited.

jest.mock("@/lib/platform/collector/connect-code", () => ({
	...jest.requireActual("@/lib/platform/collector/connect-code"),
	createConnectCode: jest.fn(),
	redeemConnectCode: jest.fn(),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
// Records which permission each route asked for; the routes wrap at load time.
jest.mock("@/lib/rbac/current", () => {
	const permissions: string[] = [];
	return {
		permissions,
		withCurrentOrganisationPermission: (permission: string, handler: unknown) => {
			permissions.push(permission);
			return handler;
		},
	};
});
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseEnrolmentWhenLicenseReadOnly: jest.fn(async () => null) }));
const mockConsume = jest.fn();
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => ({ consume: mockConsume }) }));

class TestResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new TestResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(global as any).Response = TestResponse;

import { OPTIONS as CONNECT_OPTIONS, POST as CONNECT } from "@/app/api/collector/connect/route";
import { POST as CREATE_CODE } from "@/app/api/collector/connect-codes/route";
import { createConnectCode, redeemConnectCode } from "@/lib/platform/collector/connect-code";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { refuseEnrolmentWhenLicenseReadOnly } from "@/lib/licensing/enforcement";
import * as messages from "@/constants/messages/en";

const EXTENSION = "chrome-extension://abcdefghijklmnopabcdefghijklmnop";
const BODY = { code: "k7qm4-xp2rb", hostname: "browser:r1", username: "ada@example.com", osType: "chrome", collectorVersion: "extension/0.1.1" };

function request({ headers = {}, json, text }: { headers?: Record<string, string>; json?: unknown; text?: string }) {
	const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
	return {
		url: "https://s360.example/api/collector/connect",
		headers: { get: (k: string) => lower[k.toLowerCase()] ?? null },
		json: async () => (json === undefined ? JSON.parse(text ?? "{nope") : json),
	} as unknown as Request;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockConsume.mockResolvedValue({ allowed: true, remaining: 1, resetMs: 60_000 });
});

describe("POST /api/collector/connect-codes", () => {
	it("needs the enroll permission, the same as an install key", () => {
		expect((jest.requireMock("@/lib/rbac/current") as { permissions: string[] }).permissions).toEqual(["collector.enroll"]);
	});

	it("refuses without a collector session", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([TestResponse.json({ err: "no" }, { status: 401 }), null]);
		const res = (await (CREATE_CODE as unknown as () => Promise<TestResponse>)()) as TestResponse;
		expect(res.status).toBe(401);
		expect(createConnectCode).not.toHaveBeenCalled();
	});

	it("creates the code for the session's own environment and returns it once", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u-1", databaseConfigId: "db-1" }]);
		const expiresAt = new Date("2026-09-30T12:10:00Z");
		(createConnectCode as jest.Mock).mockResolvedValue({ code: "K7QM4-XP2RB", expiresAt });
		const res = (await (CREATE_CODE as unknown as () => Promise<TestResponse>)()) as TestResponse;
		expect(res.status).toBe(200);
		expect(createConnectCode).toHaveBeenCalledWith({ userId: "u-1", databaseConfigId: "db-1" });
		expect(await res.json()).toEqual({ code: "K7QM4-XP2RB", expiresAt: expiresAt.toISOString() });
	});
});

describe("POST /api/collector/connect", () => {
	it("returns 400 for malformed JSON and for input without a valid code", async () => {
		for (const req of [request({ text: "{nope" }), request({ json: { ...BODY, code: "short" } }), request({ json: [BODY] })]) {
			const res = (await CONNECT(req)) as unknown as TestResponse;
			expect(res.status).toBe(400);
			expect(await res.json()).toEqual({ err: messages.COLLECTOR_CONNECT_MALFORMED });
		}
		expect(redeemConnectCode).not.toHaveBeenCalled();
	});

	it("redeems the normalized code and answers the extension with CORS", async () => {
		(redeemConnectCode as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-1", token: "s360c_tok" });
		const res = (await CONNECT(request({ headers: { origin: EXTENSION }, json: BODY }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ collectorId: "dev-1", token: "s360c_tok" });
		expect((redeemConnectCode as jest.Mock).mock.calls[0][0].code).toBe("K7QM4-XP2RB");
		expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION);
		expect(res.headers.get("access-control-allow-credentials")).toBeNull();
	});

	// SHIELD: the VS Code extension calls from Node, with no Origin, and says it is an ide.
	it("connects the VS Code extension as an ide, without CORS, and refuses a kind it does not know", async () => {
		(redeemConnectCode as jest.Mock).mockResolvedValue({ ok: true, collectorId: "dev-2", token: "s360c_tok" });
		const res = (await CONNECT(request({ json: { ...BODY, kind: "ide", hostname: "dev-laptop" } }))) as unknown as TestResponse;
		expect(res.status).toBe(200);
		expect((redeemConnectCode as jest.Mock).mock.calls[0][0]).toMatchObject({ kind: "ide", hostname: "dev-laptop" });
		expect(res.headers.get("access-control-allow-origin")).toBeNull();
		const bad = (await CONNECT(request({ json: { ...BODY, kind: "machine" } }))) as unknown as TestResponse;
		expect(bad.status).toBe(400);
		expect(redeemConnectCode).toHaveBeenCalledTimes(1);
	});

	it.each([
		["invalid", messages.COLLECTOR_CONNECT_INVALID],
		["expired", messages.COLLECTOR_CONNECT_EXPIRED],
		["used", messages.COLLECTOR_CONNECT_USED],
		["closed", messages.COLLECTOR_CONNECT_CLOSED],
	])("answers a %s code with 401 and says why", async (reason, err) => {
		(redeemConnectCode as jest.Mock).mockResolvedValue({ ok: false, reason });
		const res = (await CONNECT(request({ headers: { origin: EXTENSION }, json: BODY }))) as unknown as TestResponse;
		expect(res.status).toBe(401);
		expect(await res.json()).toEqual({ err });
		expect(res.headers.get("access-control-allow-origin")).toBe(EXTENSION);
	});

	it("answers 402 with an upgrade prompt when the hosted plan's device limit is reached", async () => {
		(redeemConnectCode as jest.Mock).mockResolvedValue({ ok: false, reason: "limit", allowed: 3 });
		const res = (await CONNECT(request({ headers: { origin: EXTENSION }, json: BODY }))) as unknown as TestResponse;
		expect(res.status).toBe(402);
		expect(await res.json()).toEqual({ err: messages.PLAN_LIMIT_REACHED("devices", 3), upgrade: true, limit: "devices", allowed: 3 });
	});

	it("is rate limited across the platform before any code is looked up", async () => {
		mockConsume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = (await CONNECT(request({ json: BODY }))) as unknown as TestResponse;
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
		expect(mockConsume).toHaveBeenCalledWith("collector.connect", expect.any(Number), 60_000);
		expect(redeemConnectCode).not.toHaveBeenCalled();
	});

	it("connects nothing when the license has lapsed", async () => {
		(refuseEnrolmentWhenLicenseReadOnly as jest.Mock).mockResolvedValueOnce(TestResponse.json({ err: "read-only" }, { status: 403 }));
		const res = (await CONNECT(request({ json: BODY }))) as unknown as TestResponse;
		expect(res.status).toBe(403);
		expect(redeemConnectCode).not.toHaveBeenCalled();
	});

	it("answers the preflight for an extension only", () => {
		const ok = CONNECT_OPTIONS(request({ headers: { origin: EXTENSION } })) as unknown as TestResponse;
		expect(ok.status).toBe(204);
		expect(ok.headers.get("access-control-allow-origin")).toBe(EXTENSION);
		const other = CONNECT_OPTIONS(request({ headers: { origin: "https://evil.example" } })) as unknown as TestResponse;
		expect(other.headers.get("access-control-allow-origin")).toBeNull();
	});
});
