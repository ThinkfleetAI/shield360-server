/**
 * @jest-environment node
 *
 * Email safety — the add-in's email routes: who may call them, what they
 * refuse, and that the audit log never receives content or addresses.
 */
const mockSessions = { findUnique: jest.fn(), update: jest.fn(async () => ({})) };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { officeAddinSession: mockSessions };
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn(), principalForBoundConfig: jest.fn() }));
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn(async () => [null, null]) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/access/route-access", () => ({ requireRouteAccess: jest.fn(async () => Response.json({ err: "no" }, { status: 401 })) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null), withLicensedChange: (h: unknown) => h }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/ratelimit/limiter", () => {
	const consume = jest.fn(async () => ({ allowed: true, resetMs: 0 }));
	return { getLimiter: () => ({ consume }), __consume: consume };
});
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/security/email-safety/service", () => ({
	organisationOf: jest.fn(async () => "org_a"),
	analyzeForAddin: jest.fn(),
	checkLinkForAddin: jest.fn(),
	reportForAddin: jest.fn(),
}));

import * as Analyze from "@/app/api/office-addin/email/analyze/route";
import * as CheckLink from "@/app/api/office-addin/email/check-link/route";
import * as Report from "@/app/api/office-addin/email/report/route";
import { recordAuditEvent } from "@/lib/audit/route";
import { principalForBoundConfig } from "@/lib/rbac/permissions";
import { analyzeForAddin, checkLinkForAddin, organisationOf, reportForAddin } from "@/lib/security/email-safety/service";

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
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const TOKEN = `s360oa_${"A".repeat(43)}`;
const live = { id: "sess_1", userId: "user_ana", databaseConfigId: "cfg_ana", host: "outlook", expiresAt: new Date(Date.now() + 86_400_000), revokedAt: null, lastUsedAt: new Date() };
const email = { from: { name: "Pay", address: "billing@acrne.com" }, subject: "Invoice for jane@acme.com", body: "secret body", links: [{ href: "https://acrne.com/pay" }], attachments: [] };
const analysis = { verdict: "likely_social_engineering", score: 75, headline: "h", signals: [{ code: "link_lookalike" }], links: [{}], ai: { status: "off" }, aiRaised: false, analyzedAt: "" };
const post = (path: string, init: { token?: string; body?: unknown; raw?: string } = {}) =>
	new Request(`http://localhost${path}`, { method: "POST", headers: { ...(init.token ? { Authorization: `Bearer ${init.token}` } : {}), "Content-Type": "application/json" }, body: init.raw ?? JSON.stringify(init.body) });

beforeEach(() => {
	jest.clearAllMocks();
	mockSessions.findUnique.mockResolvedValue(live);
	mocked(principalForBoundConfig).mockResolvedValue({ kind: "user", userId: "user_ana", organisationId: "org_a", roleKey: "viewer", permissions: new Set(["organisation.read"]) });
	mocked(analyzeForAddin).mockResolvedValue({ analysis, threatId: "thr_1" });
	mocked(reportForAddin).mockResolvedValue({ analysis, threatId: "thr_2" });
	mocked(checkLinkForAddin).mockResolvedValue({ link: { status: "suspicious" }, signals: [{}], analyzedAt: "" });
});

describe("email safety routes", () => {
	it("let any member check their own mail, in the token's environment", async () => {
		const res = await Analyze.POST(post("/api/office-addin/email/analyze", { token: TOKEN, body: email }));
		expect(res.status).toBe(200);
		expect(mocked(analyzeForAddin).mock.calls[0][0]).toEqual({ organisationId: "org_a", databaseConfigId: "cfg_ana", userId: "user_ana" });
		expect(mocked(organisationOf)).toHaveBeenCalledWith("cfg_ana");
	});

	it("never put content or addresses in the audit log", async () => {
		await Analyze.POST(post("/api/office-addin/email/analyze", { token: TOKEN, body: email }));
		const logged = JSON.stringify(mocked(recordAuditEvent).mock.calls);
		expect(logged).not.toContain("acrne.com");
		expect(logged).not.toContain("jane@acme.com");
		expect(logged).not.toContain("secret body");
		expect(logged).toContain("likely_social_engineering");
	});

	it.each([
		["analyze", Analyze.POST],
		["check-link", CheckLink.POST],
		["report", Report.POST],
	])("%s refuses malformed JSON with 400", async (name, handler) => {
		const res = await handler(post(`/api/office-addin/email/${name}`, { token: TOKEN, raw: "{not json" }));
		expect(res.status).toBe(400);
	});

	it("refuse an invalid email or link", async () => {
		expect((await Analyze.POST(post("/api/office-addin/email/analyze", { token: TOKEN, body: { subject: "x" } }))).status).toBe(400);
		expect((await CheckLink.POST(post("/api/office-addin/email/check-link", { token: TOKEN, body: { url: "" } }))).status).toBe(400);
		expect(analyzeForAddin).not.toHaveBeenCalled();
	});

	it("refuse a revoked token and an unauthenticated caller", async () => {
		mockSessions.findUnique.mockResolvedValue({ ...live, revokedAt: new Date() });
		expect((await Analyze.POST(post("/api/office-addin/email/analyze", { token: TOKEN, body: email }))).status).toBe(401);
		expect((await Analyze.POST(post("/api/office-addin/email/analyze", { body: email }))).status).toBe(401);
		expect(analyzeForAddin).not.toHaveBeenCalled();
	});

	it("rate-limit per person", async () => {
		const { __consume } = jest.requireMock("@/lib/ratelimit/limiter");
		__consume.mockResolvedValueOnce({ allowed: false, resetMs: 5000 });
		const res = await Analyze.POST(post("/api/office-addin/email/analyze", { token: TOKEN, body: email }));
		expect(res.status).toBe(429);
	});

	it("record a report and answer with its id", async () => {
		const res = await Report.POST(post("/api/office-addin/email/report", { token: TOKEN, body: email }));
		expect(res.status).toBe(201);
		expect((await res.json()).data.threatId).toBe("thr_2");
	});

	it("check a pasted link", async () => {
		const res = await CheckLink.POST(post("/api/office-addin/email/check-link", { token: TOKEN, body: { url: "https://acrne.com/" } }));
		expect(res.status).toBe(200);
	});
});
