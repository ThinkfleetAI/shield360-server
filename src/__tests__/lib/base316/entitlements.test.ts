/**
 * @jest-environment node
 */
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: jest.fn(() => true),
}));

const currentPrincipal = jest.fn();
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal }));
const mockResolvePlan = jest.fn();
jest.mock("@/lib/base316/plan-record", () => ({
	resolvePlanRecord: (...a: unknown[]) => mockResolvePlan(...a),
	effectivePlanOf: (r: { plan: string; status: string }) => (r.status === "canceled" ? "personal" : r.plan),
	// SHIELD: plans (SaaS) — the live tier, from the key.
	liveSaasTier: (r: { status: string; base316PlanKey?: string }) =>
		r.status === "canceled" ? null : (r.base316PlanKey?.match(/^saas_(free|team|business)/)?.[1] ?? null),
}));

// SHIELD: product modules — a feature also needs its module.
const mockHoldsModule = jest.fn(async (..._args: unknown[]) => true);
jest.mock("@/lib/modules/entitlements", () => ({ holdsModule: (...a: unknown[]) => mockHoldsModule(...a) }));

import { base316EntitlementProvider, checkEntitlement, organisationIncludes } from "@/lib/base316/entitlements";
import { PLAN_ORDER, SOLD_FEATURES, featuresInPlan } from "@/lib/base316/plans";
import { FEATURES as COMMUNITY_FEATURES } from "@/features";

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;

const answer = (body: unknown, ok = true, status = 200) =>
	Promise.resolve({ ok, status, json: async () => body } as Response);

beforeEach(() => {
	jest.clearAllMocks();
	currentPrincipal.mockResolvedValue({ organisationId: "org-1" });
	mockResolvePlan.mockResolvedValue(null);
});

describe("asking Base316 whether a plan includes a feature", () => {
	it("asks by the organization id, which is the customer's external id", async () => {
		fetchMock.mockReturnValue(answer({ allowed: true }));
		await checkEntitlement("org-1", "legal_hold");
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://api.base316.test/v1/access/check");
		expect(JSON.parse(init.body)).toEqual({ externalId: "org-1", feature: "legal_hold" });
	});

	it("passes on a refusal with the reason", async () => {
		fetchMock.mockReturnValue(answer({ allowed: false, reason: "PLAN_DOES_NOT_INCLUDE" }));
		expect(await checkEntitlement("org-1", "legal_hold")).toEqual({
			allowed: false,
			reason: "PLAN_DOES_NOT_INCLUDE",
		});
	});

	it("treats anything other than an explicit yes as a refusal", async () => {
		fetchMock.mockReturnValue(answer({}));
		expect((await checkEntitlement("org-1", "legal_hold")).allowed).toBe(false);
	});

	// These arrive as HTTP 200 carrying allowed:false, so the status code
	// cannot tell them apart from a real plan refusal. Both describe our own
	// configuration, and refusing on either charges our mistake to the
	// customer — every organisation without a billing record would be told
	// the feature is not in their plan.
	it.each(["CUSTOMER_NOT_FOUND", "FEATURE_NOT_FOUND"])(
		"allows when the refusal is really %s",
		async (reason) => {
			const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
			fetchMock.mockReturnValue(answer({ allowed: false, reason }));
			expect(await checkEntitlement("org-1", "legal_hold")).toEqual({
				allowed: true,
				reason,
			});
			expect(log).toHaveBeenCalled();
			log.mockRestore();
		}
	);

	it("still refuses when the plan genuinely does not include it", async () => {
		fetchMock.mockReturnValue(answer({ allowed: false, reason: "PLAN_DOES_NOT_INCLUDE" }));
		expect((await checkEntitlement("org-1", "legal_hold")).allowed).toBe(false);
	});

	it("never asks twice for one answer, so an allow cannot outlive the plan", async () => {
		fetchMock.mockReturnValue(answer({ allowed: true }));
		await checkEntitlement("org-1", "legal_hold");
		await checkEntitlement("org-1", "legal_hold");
		// Two questions, two calls: nothing is remembered between requests.
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

describe("when Base316 cannot answer", () => {
	// Refusing would lock a paying customer out of something they bought,
	// because of a billing lookup that has nothing to do with their request.
	const quiet = () => jest.spyOn(console, "error").mockImplementation(() => undefined);

	it("allows, and says so, when the request fails", async () => {
		const log = quiet();
		fetchMock.mockRejectedValue(new Error("socket hang up"));
		expect(await checkEntitlement("org-1", "legal_hold")).toEqual({
			allowed: true,
			reason: "CHECK_FAILED",
		});
		expect(log).toHaveBeenCalled();
		log.mockRestore();
	});

	it("allows on a server error rather than refusing", async () => {
		const log = quiet();
		fetchMock.mockReturnValue(answer({}, false, 503));
		expect((await checkEntitlement("org-1", "legal_hold")).allowed).toBe(true);
		log.mockRestore();
	});

	it("allows when the customer is unknown, which means provisioning is behind", async () => {
		const log = quiet();
		fetchMock.mockReturnValue(answer({ err: "not found" }, false, 404));
		expect((await checkEntitlement("org-1", "legal_hold")).allowed).toBe(true);
		log.mockRestore();
	});
});

describe("the local plan record answers first", () => {
	it("allows what the plan includes and refuses what it does not, without calling Base316", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "team", status: "active" });
		expect(await organisationIncludes("org-1", "audit_log")).toBe(true);
		expect(await organisationIncludes("org-1", "legal_hold")).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("grants single sign-on on Business and Enterprise, not on Team (SHIELD: plans, SaaS)", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "team", status: "active", base316PlanKey: "saas_business_monthly" });
		expect(await organisationIncludes("org-1", "single_sign_on")).toBe(true);
		expect(await organisationIncludes("org-1", "legal_hold")).toBe(false);
		mockResolvePlan.mockResolvedValue({ plan: "team", status: "active", base316PlanKey: "saas_team_monthly" });
		expect(await organisationIncludes("org-1", "single_sign_on")).toBe(false);
		mockResolvePlan.mockResolvedValue({ plan: "enterprise", status: "active", base316PlanKey: "enterprise" });
		expect(await organisationIncludes("org-1", "single_sign_on")).toBe(true);
		mockResolvePlan.mockResolvedValue({ plan: "team", status: "canceled", base316PlanKey: "saas_business_monthly" });
		expect(await organisationIncludes("org-1", "single_sign_on")).toBe(false);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("applies Personal to a canceled subscription", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "team", status: "canceled" });
		expect(await organisationIncludes("org-1", "audit_log")).toBe(false);
		expect(await organisationIncludes("org-1", "shadow_ai_discovery")).toBe(true);
	});

	it("when the plan is unknown, fails closed for data-exposing features and open for the rest", async () => {
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		mockResolvePlan.mockResolvedValue(null);
		expect(await organisationIncludes("org-1", "sensitive_value_reveal")).toBe(false);
		expect(await organisationIncludes("org-1", "legal_hold")).toBe(true);
		mockResolvePlan.mockRejectedValue(new Error("db down"));
		expect(await organisationIncludes("org-1", "sensitive_value_reveal")).toBe(false);
		expect(await organisationIncludes("org-1", "agent_gateway")).toBe(true);
		expect(fetchMock).not.toHaveBeenCalled();
		log.mockRestore();
	});

	it("asks Base316 about a feature the catalog does not sell", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "team", status: "active" });
		fetchMock.mockReturnValue(answer({ allowed: false, reason: "NO" }));
		expect(await organisationIncludes("org-1", "something_else")).toBe(false);
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});
});

describe("the provider the permission layer calls", () => {
	it("checks the signed-in person's organization", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "personal", status: "active" });
		expect(await base316EntitlementProvider.includes("legal_hold")).toBe(false);
		expect(mockResolvePlan).toHaveBeenCalledWith("org-1");
	});

	it("does not ask about somebody with no organization", async () => {
		currentPrincipal.mockResolvedValue(null);
		expect(await base316EntitlementProvider.includes("legal_hold")).toBe(true);
		expect(fetchMock).not.toHaveBeenCalled();
	});
});

describe("what the cloud edition sells", () => {
	it("is kept out of the community registry, which stays empty", () => {
		expect(COMMUNITY_FEATURES).toEqual({});
		expect(SOLD_FEATURES.length).toBeGreaterThan(0);
	});

	it("gives every feature a plan that exists", () => {
		for (const feature of SOLD_FEATURES) {
			expect(PLAN_ORDER).toContain(feature.plan);
		}
	});

	it("includes the lower plans in the higher ones", () => {
		const discovery = featuresInPlan("personal").map((f) => f.id);
		const governance = featuresInPlan("enterprise").map((f) => f.id);
		expect(governance).toEqual(expect.arrayContaining(discovery));
		expect(governance.length).toBeGreaterThan(discovery.length);
		// Shadow-AI discovery is the free wedge and must stay in the free plan.
		expect(discovery).toContain("shadow_ai_discovery");
		expect(discovery).not.toContain("legal_hold");
	});
});

describe("SHIELD: product modules — a feature needs its module", () => {
	it("refuses a feature whose module the organization lacks, whatever the plan", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "enterprise", status: "active" });
		mockHoldsModule.mockResolvedValueOnce(false);
		expect(await organisationIncludes("org-1", "legal_hold")).toBe(false);
		expect(mockHoldsModule).toHaveBeenCalledWith("org-1", "compliance", "allow", { discover: false });
	});

	it("passes the feature's whenUnknown, so reveal fails closed", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "enterprise", status: "active" });
		await organisationIncludes("org-1", "sensitive_value_reveal");
		expect(mockHoldsModule).toHaveBeenCalledWith("org-1", "security", "deny", { discover: false });
	});

	it("counts a discovery feature at the module's discovery tier (Personal's shadow AI discovery)", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "personal", status: "active" });
		await organisationIncludes("org-1", "shadow_ai_discovery");
		expect(mockHoldsModule).toHaveBeenCalledWith("org-1", "security", "allow", { discover: true });
	});

	it("never asks about a core feature's module", async () => {
		mockResolvePlan.mockResolvedValue({ plan: "enterprise", status: "active" });
		expect(await organisationIncludes("org-1", "single_sign_on")).toBe(true);
		expect(mockHoldsModule).not.toHaveBeenCalled();
	});
});
