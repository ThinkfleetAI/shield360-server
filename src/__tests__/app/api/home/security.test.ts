/**
 * @jest-environment node
 *
 * SHIELD: GET /api/home/security — the runtime-protection permission, the
 * caller's own environment (never one named in the request), malformed
 * queries refused with 400, and each part's own permission.
 */
const mockCaller = jest.fn();
const mockPrincipal = jest.fn();
const mockFunnel = jest.fn();
const mockScores = jest.fn();
const mockHealth = jest.fn();

jest.mock("@/lib/access/route-access", () => ({
	withRouteAccess: (key: string, handler: (...a: unknown[]) => unknown) => Object.assign((...a: unknown[]) => handler(...a), { accessKey: key }),
}));
jest.mock("@/lib/platform/response-rules/http", () => ({ NO_STORE: {}, responseCaller: (...a: unknown[]) => mockCaller(...a) }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => mockPrincipal(...a),
	allows: (grants: Set<string>, key: string) => grants.has(key),
}));
jest.mock("@/lib/security/home-posture/read", () => ({
	homeWindow: (ms: number, now: Date) => ({ start: new Date(now.getTime() - ms), end: now }),
	readWorkFunnel: (...a: unknown[]) => mockFunnel(...a),
	readSecurityScores: (...a: unknown[]) => mockScores(...a),
	readTelemetryHealth: (...a: unknown[]) => mockHealth(...a),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { GET } from "@/app/api/home/security/route";
import * as m from "@/constants/messages/en";

const ENV = { databaseConfigId: "db_a", projectId: "proj_a", organisationId: "org_a" };
const call = (qs = "") => (GET as unknown as (r: Request) => Promise<Response>)(new Request(`http://localhost/api/home/security${qs}`));

beforeEach(() => {
	jest.clearAllMocks();
	mockCaller.mockResolvedValue([null, { env: ENV, userId: "u_1", organisationId: "org_a", callerAddress: null }]);
	mockPrincipal.mockResolvedValue({ permissions: new Set(["alerts.read", "collector.read"]) });
	mockFunnel.mockResolvedValue({ funnel: true });
	mockScores.mockResolvedValue({ scores: true });
	mockHealth.mockResolvedValue({ health: true });
});

describe("GET /api/home/security", () => {
	it("needs the runtime-protection view", () => {
		expect((GET as unknown as { accessKey: string }).accessKey).toBe("compliance.dataprotection.view");
	});

	it.each(["?range=1y", "?parts=funnel,secrets", "?parts=", "?databaseConfigId=db_b", "?range=7d&organisationId=org_b"])("refuses %s with 400", async (qs) => {
		const res = await call(qs);
		expect(res.status).toBe(400);
		expect(mockCaller).not.toHaveBeenCalled();
		expect(mockFunnel).not.toHaveBeenCalled();
	});

	it("passes on the caller's refusal (wrong organization, no environment)", async () => {
		mockCaller.mockResolvedValue([Response.json({ err: "wrong" }, { status: 403 }), null]);
		const res = await call();
		expect(res.status).toBe(403);
		expect(mockFunnel).not.toHaveBeenCalled();
	});

	it("reads the caller's own environment with what the role reaches", async () => {
		const res = await call("?range=30d");
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.data).toEqual({ range: "30d", funnel: { funnel: true }, scores: { scores: true }, health: { health: true } });
		const [env, window, access] = mockFunnel.mock.calls[0];
		expect(env).toBe(ENV);
		expect(window.end.getTime() - window.start.getTime()).toBe(30 * 86_400_000);
		expect(access).toEqual({ alerts: true, fleet: true, connectors: false, findings: false });
	});

	it("reads only the parts asked for", async () => {
		await call("?parts=health");
		expect(mockFunnel).not.toHaveBeenCalled();
		expect(mockScores).not.toHaveBeenCalled();
		expect(mockHealth).toHaveBeenCalledWith(ENV, expect.any(Object), expect.any(Date));
	});

	it("knows nothing of the role when the principal cannot be read", async () => {
		mockPrincipal.mockRejectedValue(new Error("down"));
		await call("?parts=scores");
		expect(mockScores.mock.calls[0][1]).toEqual({ alerts: false, fleet: false, connectors: false, findings: false });
	});

	it("answers 500 without details when a read throws", async () => {
		mockScores.mockRejectedValue(new Error("secret detail"));
		const res = await call();
		expect(res.status).toBe(500);
		expect((await res.json()).err).toBe(m.HOME_POSTURE_LOAD_FAILED);
	});
});
