/**
 * @jest-environment node
 *
 * SHIELD: cloud marketplaces — the landing route and the claim.
 *
 *   - Landing (/marketplace/{aws|azure|gcp}): the cloud's token (AWS and GCP
 *     form POST, Azure ?token=) is sealed into a short-lived httpOnly cookie,
 *     never trusted; the buyer goes on to the claim page. Unknown clouds and
 *     self-hosted editions are 404s.
 *   - Claim (POST /api/marketplace/{provider}/claim): billing.manage on the
 *     organization; malformed JSON is a 400; without a sealed purchase for
 *     that cloud nothing is sent; Base316 is called with the organization as
 *     the customer, replacing only a free plan; Base316's refusals are
 *     answered in words; an Edge enrollment token only with collector.manage;
 *     the cookie is spent; the purchase token is never audited.
 *   - Sign-in: Azure goes straight to Microsoft Entra sign-in.
 */
process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "test-key-for-marketplace-cookies-0001";

const usesBase316 = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({
	usesBase316: () => usesBase316(),
	base316Config: () => ({ apiUrl: "https://api.base316.test", authUrl: "https://auth.base316.test", secretKey: "sk", publishableKey: "pk_test" }),
	callbackUrl: () => "https://app.shield360.test/auth/callback",
}));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({
	requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a),
	withRouteAccess: (access: string, handler: (r: Request, c: unknown) => Promise<Response>, options?: unknown) => async (r: Request, c: unknown) => (await requireRouteAccess(access, r, options)) ?? handler(r, c),
}));
const recordAuditEvent = jest.fn(async (..._a: unknown[]) => undefined);
jest.mock("@/lib/audit/route", () => ({ withAudit: (h: unknown) => h, recordAuditEvent: (...a: unknown[]) => recordAuditEvent(...a) }));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn(async () => ({ id: "org_1", name: "Acme" })) }));
let effectivePlan = "personal";
jest.mock("@/lib/base316/plan-record", () => ({
	planSnapshot: jest.fn(async () => ({ effectivePlan })),
	invalidatePlanCache: jest.fn(),
	syncPlanFromBase316: jest.fn(async () => null),
}));
const mockRequest = jest.fn();
jest.mock("@/lib/base316/api", () => {
	class Base316RequestError extends Error {
		constructor(
			readonly path: string,
			readonly status: number
		) {
			super(`Base316 ${path} failed: HTTP ${status}`);
		}
	}
	return { Base316RequestError, base316Request: (...a: unknown[]) => mockRequest(...a) };
});
const upsert = jest.fn(async () => ({}));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: { organisationPlan: { upsert: (...a: unknown[]) => (upsert as any)(...a) } } }));
const createEdgeToken = jest.fn(async () => ({ token: "s360e_enroll_once", summary: {} }));
jest.mock("@/lib/platform/edge/store", () => ({ createEdgeToken: (...a: unknown[]) => (createEdgeToken as any)(...a) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn(async () => [null, { userId: "user_1", databaseConfigId: "db_1" }]) }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: jest.fn(async () => false) }));

import * as Landing from "@/app/marketplace/[provider]/route";
import * as Claim from "@/app/api/marketplace/[provider]/claim/route";
import { Base316RequestError } from "@/lib/base316/api";
import { MARKETPLACE_COOKIE, openPurchase, sealPurchase, signInUrl } from "@/lib/base316/marketplace/landing";

const TOKEN = "aws-marketplace-registration-token-000111";
const ctx = (provider: string) => ({ params: Promise.resolve({ provider }) });
const landPost = (provider: string, field: string, value: string) => {
	const body = new URLSearchParams({ [field]: value });
	return new Request(`https://app.shield360.test/marketplace/${provider}`, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body });
};
const cookieOf = (res: Response) => res.headers.get("set-cookie") ?? "";
const sealedFrom = (res: Response) => decodeURIComponent(/s360_marketplace=([^;]+)/.exec(cookieOf(res))?.[1] ?? "");
const claim = async (provider: string, opts: { cookie?: string; body?: string } = {}) =>
	(Claim.POST as unknown as (r: Request, c: unknown) => Promise<Response>)(
		new Request(`https://app.shield360.test/api/marketplace/${provider}/claim`, { method: "POST", headers: { "content-type": "application/json", ...(opts.cookie ? { cookie: `${MARKETPLACE_COOKIE}=${encodeURIComponent(opts.cookie)}` } : {}) }, body: opts.body ?? "{}" }),
		ctx(provider)
	);

beforeEach(() => {
	jest.clearAllMocks();
	usesBase316.mockReturnValue(true);
	requireRouteAccess.mockResolvedValue(null);
	effectivePlan = "personal";
	mockRequest.mockResolvedValue({ marketplaceSubscriptionId: "msub_1", subscriptionId: "sub_1", status: "ACTIVE", billedThrough: "AWS" });
});

describe("landing", () => {
	it("seals the cloud's token into an httpOnly cookie and goes on to the claim page", async () => {
		const res = await (Landing.POST as any)(landPost("aws", "x-amzn-marketplace-token", TOKEN), ctx("aws"));
		expect(res.status).toBe(303);
		expect(res.headers.get("location")).toBe("https://app.shield360.test/marketplace/aws/claim");
		expect(cookieOf(res)).toMatch(/HttpOnly/);
		expect(cookieOf(res)).toMatch(/SameSite=Lax/);
		expect(cookieOf(res)).toMatch(/Secure/);
		expect(cookieOf(res)).not.toContain(TOKEN);
		expect(await openPurchase(sealedFrom(res), "aws")).toBe(TOKEN);
		// Sealed for this cloud only.
		expect(await openPurchase(sealedFrom(res), "gcp")).toBeNull();
	});

	it("takes Azure's ?token= and GCP's form field", async () => {
		const az = await (Landing.GET as any)(new Request(`https://app.shield360.test/marketplace/azure?token=${TOKEN}`), ctx("azure"));
		expect(await openPurchase(sealedFrom(az), "azure")).toBe(TOKEN);
		const gcp = await (Landing.POST as any)(landPost("gcp", "x-gcp-marketplace-token", TOKEN), ctx("gcp"));
		expect(await openPurchase(sealedFrom(gcp), "gcp")).toBe(TOKEN);
	});

	it("without a token, sets nothing and says so; unknown clouds and other editions are 404s", async () => {
		const res = await (Landing.POST as any)(landPost("aws", "wrong-field", TOKEN), ctx("aws"));
		expect(res.headers.get("location")).toContain("missing=1");
		expect(cookieOf(res)).toBe("");
		expect((await (Landing.GET as any)(new Request("https://app.shield360.test/marketplace/oracle?token=x"), ctx("oracle"))).status).toBe(404);
		usesBase316.mockReturnValue(false);
		expect((await (Landing.POST as any)(landPost("aws", "x-amzn-marketplace-token", TOKEN), ctx("aws"))).status).toBe(404);
	});

	it("never reads back an unsealed or stale cookie", async () => {
		expect(await openPurchase(JSON.stringify({ p: "aws", t: TOKEN, at: Date.now() }), "aws")).toBeNull();
		const old = await sealPurchase("aws", TOKEN, Date.now() - 2 * 3600_000);
		expect(await openPurchase(old, "aws")).toBeNull();
	});

	it("sends Azure buyers straight to Microsoft Entra sign-in, back to the claim page", () => {
		const az = new URL(signInUrl("azure"));
		expect(az.pathname).toBe("/hosted/oauth/microsoft/start");
		expect(az.searchParams.get("state")).toBe("/marketplace/azure/claim");
		expect(new URL(signInUrl("aws")).pathname).toBe("/hosted/sign-in");
	});
});

describe("claim", () => {
	it("needs billing.manage on the organization; a refusal sends nothing", async () => {
		requireRouteAccess.mockImplementation(async (access: string) => (access === "billing.manage" ? Response.json({ err: "no" }, { status: 403 }) : null));
		const res = await claim("aws", { cookie: await sealPurchase("aws", TOKEN) });
		expect(res.status).toBe(403);
		expect(requireRouteAccess).toHaveBeenCalledWith("billing.manage", expect.anything(), { organisationWide: true });
		expect(mockRequest).not.toHaveBeenCalled();
	});

	it("malformed JSON is a 400; no sealed purchase for this cloud is a 409, and nothing is sent", async () => {
		expect((await claim("aws", { cookie: await sealPurchase("aws", TOKEN), body: "{nope" })).status).toBe(400);
		expect((await claim("aws")).status).toBe(409);
		expect((await claim("aws", { cookie: await sealPurchase("gcp", TOKEN) })).status).toBe(409);
		expect((await claim("oracle", { cookie: await sealPurchase("aws", TOKEN) })).status).toBe(404);
		expect(mockRequest).not.toHaveBeenCalled();
	});

	it("claims for the organization, replacing a free plan; records the cloud; makes an Edge token; spends the cookie", async () => {
		const res = await claim("aws", { cookie: await sealPurchase("aws", TOKEN) });
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ status: "ACTIVE", billedThrough: "AWS", enrollment: { token: "s360e_enroll_once" } });
		expect(mockRequest).toHaveBeenCalledWith("/v1/marketplace/AWS/claim", expect.objectContaining({ method: "POST", body: { token: TOKEN, externalId: "org_1", replaceExisting: true } }));
		expect(upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { organisationId: "org_1" }, update: { billedThrough: "AWS" } }));
		expect(createEdgeToken).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "db_1", userId: "user_1" }));
		expect(res.headers.get("set-cookie")).toMatch(/s360_marketplace=;.*Max-Age=0/);
		expect(JSON.stringify(recordAuditEvent.mock.calls)).not.toContain(TOKEN);
		expect(JSON.stringify(recordAuditEvent.mock.calls)).not.toContain("s360e_enroll_once");
	});

	it("never ends a paid subscription: replaceExisting is left out, and Base316's 409 is answered in words", async () => {
		effectivePlan = "team";
		mockRequest.mockRejectedValue(new Base316RequestError("/v1/marketplace/AZURE/claim", 409));
		const res = await claim("azure", { cookie: await sealPurchase("azure", TOKEN) });
		expect(res.status).toBe(409);
		expect((await res.json()).reason).toBe("conflict");
		expect(mockRequest.mock.calls[0][1].body).toEqual({ token: TOKEN, externalId: "org_1" });
		expect(upsert).not.toHaveBeenCalled();
	});

	it("an invalid token and an unreachable cloud are their own answers", async () => {
		mockRequest.mockRejectedValueOnce(new Base316RequestError("/x", 400));
		expect((await claim("gcp", { cookie: await sealPurchase("gcp", TOKEN) })).status).toBe(400);
		mockRequest.mockRejectedValueOnce(new Base316RequestError("/x", 503));
		expect((await claim("gcp", { cookie: await sealPurchase("gcp", TOKEN) })).status).toBe(503);
		mockRequest.mockRejectedValueOnce(new Error("socket"));
		expect((await claim("gcp", { cookie: await sealPurchase("gcp", TOKEN) })).status).toBe(502);
	});

	it("without collector.manage the purchase is claimed but no Edge token is made", async () => {
		requireRouteAccess.mockImplementation(async (access: string) => (access === "collector.manage" ? Response.json({ err: "no" }, { status: 403 }) : null));
		const res = await claim("aws", { cookie: await sealPurchase("aws", TOKEN) });
		expect(res.status).toBe(200);
		expect((await res.json()).enrollment).toBeNull();
		expect(createEdgeToken).not.toHaveBeenCalled();
	});
});
