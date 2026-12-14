/**
 * @jest-environment node
 *
 * SHIELD: plans — POST /api/billing/purchase. Choosing a plan changes the
 * subscription, or starts checkout when there is none, on the organisation's
 * own Base316 tenant, as the signed-in person (publishable key + their
 * session, never the secret key). Checkout always returns to the billing page,
 * a refusal keeps Base316's code, and only a checkout page on Base316's own
 * host is followed.
 */
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/managed/request", () => ({ declareRouteAccess: jest.fn(async () => undefined) }));
jest.mock("@/lib/modules/enforcement", () => ({ refuseMissingModule: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
const mockSession: { value: unknown } = { value: { base316Token: "sess_person" } };
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn(async () => mockSession.value) }));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn(async () => ({ id: "org_a" })) }));
const mockPlanRecord: { value: unknown } = { value: { base316OrganizationId: "rorg_tenant" } };
jest.mock("@/lib/base316/plan-record", () => ({
	getPlanRecord: jest.fn(async () => mockPlanRecord.value),
	liveSaasTier: jest.requireActual("@/lib/base316/plan-record").liveSaasTier,
}));
jest.mock("@/lib/base316/config", () => ({
	usesBase316: () => true,
	base316Config: () => ({ apiUrl: "https://api.base316.test", publishableKey: "pk_public", secretKey: "sk_never_sent" }),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { POST } from "@/app/api/billing/purchase/route";
import { refusalOf } from "@/lib/base316/purchase";
import { currentPrincipal } from "@/lib/rbac/permissions";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return this.body;
	}
}
(globalThis as any).Response = FullResponse;

const PLAN = "pv_ambabhdr5do62y1148uc7txp";
// SHIELD: plans (SaaS) — the plan versions' keys, as Base316's public catalogue lists them.
const APPS = "pv_extraapps1";
const LEGACY = "pv_visibility1";
const catalogue = [
	{ key: "saas_team_monthly", planVersionId: PLAN },
	{ key: "extra_apps_monthly", planVersionId: APPS },
	{ key: "visibility_monthly", planVersionId: LEGACY },
];
const onTeam = () => ({
	base316OrganizationId: "rorg_tenant",
	plan: "team",
	status: "active",
	base316PlanKey: "saas_team_monthly",
	addOns: [],
});
const as = (permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });

type Reply = { status: number; body?: unknown };
let replies: Record<string, Reply>;
const fetchMock = jest.fn(async (url: string, _init: RequestInit) => {
	const path = new URL(url).pathname;
	const reply = replies[path] ?? { status: 500 };
	return { ok: reply.status < 300, status: reply.status, json: async () => reply.body ?? null };
});

const call = async (body: unknown) => {
	const request = new Request("https://app.shield360.test/api/billing/purchase", {
		method: "POST",
		body: typeof body === "string" ? body : JSON.stringify(body),
	});
	const res = await (POST as any)(request, {});
	return { status: res.status, body: await res.json() };
};
const sent = (path: string) => {
	const found = fetchMock.mock.calls.find(([url]) => new URL(url).pathname === path);
	if (!found) return null;
	const [url, init] = found;
	return { url: new URL(url), headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) };
};

beforeEach(() => {
	jest.clearAllMocks();
	(globalThis as any).fetch = fetchMock;
	process.env.NEXTAUTH_URL = "https://app.shield360.test/";
	mockSession.value = { base316Token: "sess_person" };
	mockPlanRecord.value = { base316OrganizationId: "rorg_tenant" };
	replies = { "/v1/public/plans": { status: 200, body: { data: catalogue } } };
	as(["billing.manage"]);
});

describe("who may buy", () => {
	it("refuses a caller without billing.manage, and calls nothing", async () => {
		as(["billing.read"]);
		expect((await call({ planVersionId: PLAN })).status).toBe(403);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("answers 400 for malformed JSON and for a plan id that is not one", async () => {
		expect((await call("{not json")).status).toBe(400);
		expect((await call({ planVersionId: "../v1/admin" })).status).toBe(400);
		expect((await call({})).status).toBe(400);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("asks the person to sign in again without a Base316 session", async () => {
		mockSession.value = {};
		expect((await call({ planVersionId: PLAN })).status).toBe(401);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("refuses an organization with no Base316 tenant, rather than billing the person's own account", async () => {
		mockPlanRecord.value = null;
		expect((await call({ planVersionId: PLAN })).status).toBe(409);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("buying", () => {
	it("changes an existing subscription as the person, on the organization's tenant", async () => {
		replies["/v1/me/subscription/change"] = { status: 200, body: { scheduled: false } };
		const res = await call({ planVersionId: PLAN });
		expect(res).toEqual({ status: 200, body: { data: { status: "changed" } } });
		const change = sent("/v1/me/subscription/change")!;
		expect(change.url.searchParams.get("organization")).toBe("rorg_tenant");
		expect(change.headers.authorization).toBe("Bearer pk_public");
		expect(change.headers["x-base316-session"]).toBe("sess_person");
		expect(JSON.stringify(fetchMock.mock.calls)).not.toContain("sk_never_sent");
		expect(sent("/v1/me/checkout/sessions")).toBeNull();
	});

	it("reports a downgrade scheduled for the renewal", async () => {
		replies["/v1/me/subscription/change"] = { status: 200, body: { scheduled: true, effectiveAt: "2026-12-01T00:00:00Z" } };
		expect((await call({ planVersionId: PLAN })).body).toEqual({ data: { status: "scheduled", effectiveAt: "2026-12-01T00:00:00Z" } });
	});

	it.each([409, 402])("starts checkout when Base316 says there is nothing to change (%s), returning to the billing page", async (status) => {
		replies["/v1/me/subscription/change"] = { status, body: { error: "no_subscription", useCheckout: true } };
		replies["/v1/me/checkout/sessions"] = { status: 200, body: { url: "https://api.base316.test/checkout/env/tok" } };
		const res = await call({ planVersionId: PLAN });
		expect(res).toEqual({ status: 200, body: { data: { status: "checkout", url: "https://api.base316.test/checkout/env/tok" } } });
		const checkout = sent("/v1/me/checkout/sessions")!;
		expect(checkout.body).toEqual({ planVersionId: PLAN, returnUrl: "https://app.shield360.test/settings/billing" });
		expect(checkout.url.searchParams.get("organization")).toBe("rorg_tenant");
	});

	it("never follows a checkout link to another host", async () => {
		replies["/v1/me/subscription/change"] = { status: 409, body: { error: "no_subscription" } };
		replies["/v1/me/checkout/sessions"] = { status: 200, body: { url: "https://evil.test/checkout" } };
		const res = await call({ planVersionId: PLAN });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("checkout_url_unexpected");
	});
});

describe("refusals keep their reason", () => {
	it("says why checkout was refused, instead of 'Request failed with 400'", async () => {
		replies["/v1/me/subscription/change"] = { status: 409, body: { error: "no_subscription", useCheckout: true } };
		replies["/v1/me/checkout/sessions"] = {
			status: 400,
			body: { error: "return_url_not_allowed", fix: "Add https://app.shield360.test/settings/billing to this environment's allowed redirect URLs." },
		};
		const res = await call({ planVersionId: PLAN });
		expect(res.status).toBe(409);
		expect(res.body.code).toBe("return_url_not_allowed");
		expect(res.body.err).toMatch(/Checkout is not set up/);
	});

	it("does not fall through to checkout for a refusal of the change itself", async () => {
		replies["/v1/me/subscription/change"] = { status: 400, body: { error: "plan_not_found" } };
		const res = await call({ planVersionId: PLAN });
		expect(res.body).toMatchObject({ code: "plan_not_found" });
		expect(sent("/v1/me/checkout/sessions")).toBeNull();
	});

	it("names an unknown code rather than hiding it", async () => {
		replies["/v1/me/subscription/change"] = { status: 400, body: { error: "something_new" } };
		expect((await call({ planVersionId: PLAN })).body.err).toContain("something_new");
	});

	it("reads both shapes Base316 answers with", () => {
		expect(refusalOf({ ok: false, status: 400, body: { error: "plan_not_found" } })).toEqual({ code: "plan_not_found" });
		expect(refusalOf({ ok: false, status: 400, body: { error: { code: "INVALID_REQUEST", fix: "x" } } })).toEqual({ code: "invalid_request", fix: "x" });
		expect(refusalOf({ ok: false, status: 502, body: {} })).toEqual({ code: "http_502" });
	});

	it("answers 502 when Base316 cannot be reached", async () => {
		fetchMock.mockRejectedValueOnce(new Error("timeout"));
		expect((await call({ planVersionId: PLAN })).status).toBe(502);
	});
});

describe("SaaS base tiers", () => {
	it("refuses a plan the Billing page no longer sells (the per-computer tiers)", async () => {
		const res = await call({ planVersionId: LEGACY });
		expect(res.status).toBe(400);
		expect(sent("/v1/me/subscription/change")).toBeNull();
	});

	it("refuses an old extra_ add-on plan: add-ons are bought on /api/billing/addons", async () => {
		mockPlanRecord.value = onTeam();
		const res = await call({ planVersionId: APPS });
		expect(res.status).toBe(400);
		expect(sent("/v1/me/checkout/sessions")).toBeNull();
		expect(sent("/v1/me/subscription/change")).toBeNull();
	});

	it("changes the base plan whatever add-ons the subscription carries (they are on the same subscription)", async () => {
		mockPlanRecord.value = onTeam();
		replies["/v1/me/subscription/change"] = { status: 200, body: { scheduled: false } };
		const res = await call({ planVersionId: PLAN });
		expect(res.body).toEqual({ data: { status: "changed" } });
		// No newest-subscription check any more.
		expect(sent("/v1/me/subscription")).toBeNull();
	});
});
