/**
 * @jest-environment node
 *
 * SHIELD: plans — what the Billing page sells (2026-10-28): Free (one
 * computer), and Visibility $3, Attribution $7 and Governance $12 per computer
 * a month, annual at ten months, each with a 14-day trial that needs no card
 * and falls back to Free. Every key the catalogue makes is one plans.ts reads.
 */
import { SELF_SERVE_FEATURES, selfServePlanCreateBody, selfServePlans } from "@/lib/base316/catalogue";
import { FREE_PLAN_KEY, base316KeyTerms, planForBase316Key } from "@/lib/base316/plans";

const plans = selfServePlans();
const byKey = (key: string) => plans.find((p) => p.key === key)!;
const featureIds = Object.fromEntries(SELF_SERVE_FEATURES.map((f) => [f.key, `feat_${f.key}`]));

describe("the self-serve catalog", () => {
	it("is Free first, then each tier monthly and annual", () => {
		expect(plans.map((p) => p.key)).toEqual([
			"free",
			"visibility_monthly",
			"visibility_annual",
			"attribution_monthly",
			"attribution_annual",
			"governance_monthly",
			"governance_annual",
		]);
	});

	it("prices each tier per computer, annual at ten months", () => {
		const price = (key: string) => plans.find((p) => p.key === key)!.prices;
		expect(price("visibility_monthly")).toEqual([{ model: "PER_UNIT", amount: "3" }]);
		expect(price("attribution_monthly")).toEqual([{ model: "PER_UNIT", amount: "7" }]);
		expect(price("governance_monthly")).toEqual([{ model: "PER_UNIT", amount: "12" }]);
		expect(price("visibility_annual")).toEqual([{ model: "PER_UNIT", amount: "30" }]);
		expect(price("governance_annual")).toEqual([{ model: "PER_UNIT", amount: "120" }]);
		// Free has no price at all, so it needs no card.
		expect(price("free")).toEqual([]);
	});

	it("makes only keys plans.ts reads, as the plan it sells", () => {
		expect(planForBase316Key(FREE_PLAN_KEY)).toBe("personal");
		for (const plan of plans.filter((p) => p.key !== FREE_PLAN_KEY)) {
			const terms = base316KeyTerms(plan.key);
			expect(terms).toMatchObject({ kind: "plan", plan: "team", perComputer: true });
			if (terms.kind === "plan") expect([...terms.modules]).toEqual([...plan.modules]);
		}
	});

	it("lists only features the catalog defines, each tier a superset of the one below", () => {
		const known = new Set(SELF_SERVE_FEATURES.map((f) => f.key));
		for (const plan of plans) for (const f of plan.features) expect(known.has(f)).toBe(true);
		const order = ["free", "visibility_monthly", "attribution_monthly", "governance_monthly"].map(byKey);
		for (let i = 2; i < order.length; i++) for (const f of order[i - 1].features) expect(order[i].features).toContain(f);
	});
});

describe("what is sent to Base316", () => {
	it("starts every paid tier with a 14-day trial that falls back to Free without a card", () => {
		const body = selfServePlanCreateBody(byKey("attribution_monthly"), featureIds, "pv_free");
		expect(body).toMatchObject({
			key: "attribution_monthly",
			name: "Attribution",
			currency: "USD",
			interval: "MONTH",
			prices: [{ model: "PER_UNIT", amount: "7" }],
			trialDays: 14,
			trialEndAction: "DOWNGRADE",
			trialDowngradePlanVersionId: "pv_free",
			publish: true,
		});
		expect(body.entitlements).toContainEqual({ featureId: "feat_repository_cost_scanning", enabled: true });
	});

	it("sends Free with no trial and no price", () => {
		const body = selfServePlanCreateBody(byKey("free"), featureIds, null);
		expect(body).not.toHaveProperty("trialDays");
		expect(body.prices).toEqual([]);
	});

	it("refuses to build a trial before Free exists, or a plan naming a feature Base316 lacks", () => {
		expect(() => selfServePlanCreateBody(byKey("visibility_monthly"), featureIds, null)).toThrow(/Free plan must exist/);
		expect(() => selfServePlanCreateBody(byKey("visibility_monthly"), {}, "pv_free")).toThrow(/No Base316 feature/);
	});
});
