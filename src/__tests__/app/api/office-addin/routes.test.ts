/**
 * @jest-environment node
 *
 * Shield360 for Microsoft 365 — the add-in's routes and who may call them.
 *
 * A person's add-in token acts as that person in the environment they
 * connected, with their role there, looked up on every request; a revoked or
 * expired token, or a person who left the organisation, is refused. A project
 * API key acts as its creator in the key's environment. The environment is
 * never taken from the request. Minting a token needs a browser session.
 */
const mockSessions = {
	findUnique: jest.fn(),
	update: jest.fn(async () => ({})),
	updateMany: jest.fn(async () => ({ count: 1 })),
	create: jest.fn(async () => ({ id: "sess_1" })),
};
const mockReports = { create: jest.fn(async () => ({ id: "rep_1", sourceType: "answer_report", status: "open", createdAt: new Date() })) };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { officeAddinSession: mockSessions, contentCheckReport: mockReports, user: { findUnique: jest.fn(async () => ({ name: "Ana", email: "ana@example.com" })) }, databaseConfig: { findUnique: jest.fn(async () => ({ environment: "production", project: { name: "Default", organisation: { name: "Acme" } } })) } };
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
	principalForBoundConfig: jest.fn(),
}));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	withLicensedChange: (h: unknown) => h,
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/office-addin/contexts", () => ({ approvedSources: jest.fn(async () => []), procedures: jest.fn(async () => []) }));
jest.mock("@/lib/platform/office-addin/check", () => ({
	...jest.requireActual("@/lib/platform/office-addin/check"),
	evaluationModelFor: jest.fn(),
	runContentCheck: jest.fn(),
}));
jest.mock("@/lib/ratelimit/limiter", () => {
	const consume = jest.fn(async () => ({ allowed: true, resetMs: 0 }));
	return { getLimiter: () => ({ consume }), __consume: consume };
});
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Check from "@/app/api/office-addin/check/route";
import * as Connect from "@/app/api/office-addin/connect/route";
import * as Me from "@/app/api/office-addin/me/route";
import * as Reports from "@/app/api/office-addin/reports/route";
import { ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN, ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN } from "@/constants/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { evaluationModelFor, runContentCheck } from "@/lib/platform/office-addin/check";
import { hashAddinToken } from "@/lib/platform/office-addin/sessions";
import { currentPrincipal, principalForBoundConfig } from "@/lib/rbac/permissions";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const TOKEN = `s360oa_${"A".repeat(43)}`;
const live = { id: "sess_1", userId: "user_ana", databaseConfigId: "cfg_ana", host: "word", expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null, lastUsedAt: new Date() };
const asMember = (permissions: string[]) =>
	mocked(principalForBoundConfig).mockResolvedValue({ kind: "user", userId: "user_ana", organisationId: "org_a", roleKey: "member", permissions: new Set(permissions) });

const request = (path: string, init: { method?: string; token?: string; body?: unknown; raw?: string } = {}) =>
	new Request(`http://localhost${path}`, {
		method: init.method || "GET",
		headers: { ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), "Content-Type": "application/json" },
		body: init.raw ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
	});

beforeEach(() => {
	jest.clearAllMocks();
	mockSessions.findUnique.mockResolvedValue(live);
	asMember(["organisation.read", "evaluation.run", "prompt.read"]);
	mocked(evaluationModelFor).mockResolvedValue({ provider: "openai", model: "gpt-4o", credential: "k" });
	mocked(runContentCheck).mockResolvedValue({ basis: "model_knowledge", claims: [], sources: [], model: { provider: "openai", model: "gpt-4o" } });
});

it("lets keys and add-in tokens reach /api/office-addin/* only through the middleware's token routes", () => {
	expect(ALLOWED_SHIELD360_ROUTE_PREFIXES_WITH_TOKEN).toContain("/api/office-addin/");
	expect(ALLOWED_SHIELD360_ROUTES_WITHOUT_TOKEN.some((r) => r.startsWith("/api/office-addin"))).toBe(false);
});

describe("an add-in token", () => {
	it("acts as its person in the environment it was made for", async () => {
		const response = await Me.GET(request("/api/office-addin/me", { token: TOKEN }));
		expect(response.status).toBe(200);
		expect(mockSessions.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: hashAddinToken(TOKEN) } }));
		expect(mocked(principalForBoundConfig)).toHaveBeenCalledWith("user", "user_ana", "cfg_ana");
		const body = await response.json();
		expect(body.data).toEqual(expect.objectContaining({ via: "addin", organisation: "Acme", environment: "production" }));
		expect(body.data.features).toEqual({ check: true, prompts: true, procedures: false, request: false, status: false });
	});

	it.each([
		["revoked", { ...live, revokedAt: new Date() }],
		["expired", { ...live, expiresAt: new Date(Date.now() - 1000) }],
		["unknown", null],
	])("is refused when %s", async (_why, row) => {
		mockSessions.findUnique.mockResolvedValue(row);
		expect((await Me.GET(request("/api/office-addin/me", { token: TOKEN }))).status).toBe(401);
	});

	it("is refused once its person has left the organization", async () => {
		mocked(principalForBoundConfig).mockResolvedValue(null);
		expect((await Me.GET(request("/api/office-addin/me", { token: TOKEN }))).status).toBe(401);
	});

	it("is refused where the person's role lacks the permission", async () => {
		asMember(["organisation.read"]);
		expect((await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, body: { text: "Revenue was 5m.", host: "word" } }))).status).toBe(403);
		expect(runContentCheck).not.toHaveBeenCalled();
	});
});

describe("a project API key", () => {
	it("acts as its creator in the key's environment", async () => {
		mocked(currentPrincipal).mockResolvedValue({ kind: "api_key", userId: "user_owner", organisationId: "org_b", roleKey: "admin", permissions: new Set(["evaluation.run", "organisation.read"]) });
		mocked(resolveRequestAuth).mockResolvedValue([null, { userId: "user_owner", databaseConfigId: "cfg_key", via: "apiKey" }]);
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_key"]);
		const response = await Check.POST(request("/api/office-addin/check?databaseConfigId=cfg_other", { method: "POST", token: "s360_some_project_key", body: { text: "We have 40 staff.", host: "excel" } }));
		expect(response.status).toBe(200);
		expect(mocked(evaluationModelFor)).toHaveBeenCalledWith("cfg_key");
		expect(mockSessions.findUnique).not.toHaveBeenCalled();
	});
});

describe("the content check", () => {
	it("answers 400 to malformed JSON, empty or overlong text", async () => {
		expect((await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, raw: "{oops" }))).status).toBe(400);
		expect((await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, body: { text: "  " } }))).status).toBe(400);
		expect((await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, body: { text: "x".repeat(12_001) } }))).status).toBe(400);
	});

	it("says so when no evaluation model is set up", async () => {
		mocked(evaluationModelFor).mockResolvedValue(null);
		expect((await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, body: { text: "Revenue was 5m." } }))).status).toBe(409);
	});

	it("labels the answer as an AI check", async () => {
		const response = await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, body: { text: "Revenue was 5m." } }));
		expect((await response.json()).data.kind).toBe("ai_check");
	});

	it("is rate limited per person", async () => {
		const { __consume } = jest.requireMock("@/lib/ratelimit/limiter");
		__consume.mockResolvedValueOnce({ allowed: false, resetMs: 30_000 });
		expect((await Check.POST(request("/api/office-addin/check", { method: "POST", token: TOKEN, body: { text: "Revenue was 5m." } }))).status).toBe(429);
		expect(__consume).toHaveBeenCalledWith("office-addin.check:user_ana", expect.any(Number), expect.any(Number));
	});
});

describe("answer reports", () => {
	it("are recorded through reportAnswer in the caller's environment, without text", async () => {
		const response = await Reports.POST(
			request("/api/office-addin/reports", {
				method: "POST",
				token: TOKEN,
				body: { host: "word", basis: "model_knowledge", verdict: "supported", expectedVerdict: "contradicted", reasonCode: "wrong_verdict", sourceIds: [], provider: "openai", model: "gpt-4o", claim: "private text", databaseConfigId: "cfg_other" },
			})
		);
		expect(response.status).toBe(201);
		const data = (mockReports.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
		expect(data).toEqual(expect.objectContaining({ databaseConfigId: "cfg_ana", reporterUserId: "user_ana", sourceType: "answer_report", surface: "office_addin" }));
		expect(JSON.stringify(data)).not.toContain("private text");
	});

	it("answers 400 to a bad report", async () => {
		expect((await Reports.POST(request("/api/office-addin/reports", { method: "POST", token: TOKEN, body: { verdict: "maybe" } }))).status).toBe(400);
		expect(mockReports.create).not.toHaveBeenCalled();
	});
});

describe("signing in", () => {
	it("mints a token for the session's own environment and keeps only its hash", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_ana", databaseConfigId: "cfg_current" }]);
		const response = await Connect.POST(request("/api/office-addin/connect", { method: "POST", body: { host: "outlook", databaseConfigId: "cfg_other" } }));
		expect(response.status).toBe(201);
		const { token } = (await response.json()).data;
		expect(token).toMatch(/^s360oa_[A-Za-z0-9_-]{43}$/);
		const data = (mockSessions.create.mock.calls[0] as unknown as [{ data: Record<string, unknown> }])[0].data;
		expect(data).toEqual(expect.objectContaining({ userId: "user_ana", databaseConfigId: "cfg_current", host: "outlook", tokenHash: hashAddinToken(token) }));
		expect(JSON.stringify(data)).not.toContain(token);
	});

	it("never mints one for a Bearer caller (an API key or another add-in token)", async () => {
		expect((await Connect.POST(request("/api/office-addin/connect", { method: "POST", token: TOKEN, body: {} }))).status).toBe(403);
		expect(mockSessions.create).not.toHaveBeenCalled();
	});

	it("refuses someone who is not a member of the environment's organization", async () => {
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_x", databaseConfigId: "cfg_current" }]);
		mocked(principalForBoundConfig).mockResolvedValue(null);
		expect((await Connect.POST(request("/api/office-addin/connect", { method: "POST", body: { host: "word" } }))).status).toBe(403);
	});

	it("answers 400 to malformed JSON", async () => {
		expect((await Connect.POST(request("/api/office-addin/connect", { method: "POST", raw: "{" }))).status).toBe(400);
	});

	it("signs a token out", async () => {
		const response = await Connect.DELETE(request("/api/office-addin/connect", { method: "DELETE", token: TOKEN }));
		expect(response.status).toBe(204);
		expect(mockSessions.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: hashAddinToken(TOKEN), revokedAt: null } }));
	});
});
