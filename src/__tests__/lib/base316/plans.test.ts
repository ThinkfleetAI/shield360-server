/**
 * @jest-environment node
 */
import { MODULE_IDS } from "@/lib/modules/catalog";
import {
	PLANS,
	PLAN_ORDER,
	SELF_SERVE_TIERS,
	SELF_SERVE_TIER_ORDER,
	SOLD_FEATURES,
	base316KeyTerms,
	selfServeTierOf,
	limitsFor,
	memberGuardFor,
	numberFromEnv,
	planForBase316Key,
	planIncludes,
} from "@/lib/base316/plans";

describe("the plan catalog", () => {
	it("sells three plans in ascending order", () => {
		expect(PLAN_ORDER).toEqual(["personal", "team", "enterprise"]);
		expect(PLANS.enterprise.selfServe).toBe(false);
	});

	it("gives every feature a plan and an explicit outage rule", () => {
		for (const feature of SOLD_FEATURES) {
			expect(PLAN_ORDER).toContain(feature.plan);
			expect(["allow", "deny"]).toContain(feature.whenUnknown);
		}
	});

	it("never unlocks raw sensitive values on an outage", () => {
		expect(SOLD_FEATURES.find((f) => f.id === "sensitive_value_reveal")?.whenUnknown).toBe("deny");
	});

	it("includes lower plans' features in higher plans", () => {
		expect(planIncludes("personal", "shadow_ai_discovery")).toBe(true);
		expect(planIncludes("personal", "legal_hold")).toBe(false);
		expect(planIncludes("team", "audit_log")).toBe(true);
		expect(planIncludes("enterprise", "legal_hold")).toBe(true);
		expect(planIncludes("team", "not-sold")).toBeNull();
	});
});

describe("limits", () => {
	it("gives Personal (Free) one seat, one project and one computer", () => {
		expect(limitsFor({ plan: "personal" })).toEqual({
			seats: 1,
			projects: 1,
			devices: 1,
			aiAssistantMessagesPerMonth: 50,
			// SHIELD: hosted fair use.
			platformAiTokensPerMonth: PLANS.personal.limits.platformAiTokensPerMonth,
			telemetrySpansPerMonth: PLANS.personal.limits.telemetrySpansPerMonth,
			// SHIELD: plans (SaaS) — no subscription is Free: Draft A's amounts.
			productionApps: 1,
			logGbPerMonth: 1,
			retentionDays: 7,
			// SHIELD: uptime monitoring.
			uptimeMonitors: 1,
			// SHIELD: free app protection.
			protectionEventsPerMonth: 100_000,
			botCheckSites: 10,
			botCheckVerificationsPerMonth: 1_000_000,
			// SHIELD: four-pillar billing.
			metricSamplesPerMonth: 10_000_000,
			// SHIELD: security-first pricing — not limited on the legacy Free.
			hosts: null,
			mailboxes: null,
			edgeInstances: null,
			aiAgents: null,
		});
	});

	// The quantity is monitored people, not dashboard members: it scales
	// devices, and dashboard members only get the abuse guard (was: the
	// member cap equalled the quantity, which capped free viewers).
	it("scales Team devices with the monitored people bought, and guards members well above them", () => {
		const limits = limitsFor({ plan: "team", seats: 12 });
		expect(limits.seats).toBe(memberGuardFor(12));
		expect(limits.seats).toBeGreaterThan(12);
		expect(limits.devices).toBe(12 * (PLANS.team.devicesPerSeat || 0));
	});

	// The self-serve tiers sell computers: one enrolled computer per unit.
	it("allows one computer per unit bought on a self-serve tier", () => {
		const limits = limitsFor({ plan: "team", seats: 12, perComputer: true });
		expect(limits.devices).toBe(12);
		expect(limits.seats).toBe(memberGuardFor(12));
	});

	it("falls back to the default quantity when the subscription does not say", () => {
		expect(limitsFor({ plan: "team", seats: null }).seats).toBe(memberGuardFor(PLANS.team.defaultSeats || 0));
	});

	it("leaves Enterprise unlimited unless the contract overrides it", () => {
		expect(limitsFor({ plan: "enterprise" }).seats).toBeNull();
		expect(limitsFor({ plan: "enterprise", overrides: { seats: 250, devices: "x", projects: -1 } })).toEqual({
			seats: 250,
			projects: null,
			devices: null,
			aiAssistantMessagesPerMonth: null,
			// SHIELD: hosted fair use — what Shield360 pays for keeps its default.
			platformAiTokensPerMonth: PLANS.enterprise.limits.platformAiTokensPerMonth,
			telemetrySpansPerMonth: PLANS.enterprise.limits.telemetrySpansPerMonth,
			productionApps: null,
			logGbPerMonth: null,
			retentionDays: null,
			uptimeMonitors: null,
			protectionEventsPerMonth: null,
			botCheckSites: null,
			botCheckVerificationsPerMonth: null,
			metricSamplesPerMonth: null,
			hosts: null,
			mailboxes: null,
			edgeInstances: null,
			aiAgents: null,
		});
	});
});

describe("self-serve tiers", () => {
	it("reads monthly, annual and the first catalog's keys, and nothing else", () => {
		expect(selfServeTierOf("visibility_monthly")).toBe("visibility");
		expect(selfServeTierOf("Attribution_Annual")).toBe("attribution");
		expect(selfServeTierOf("governance_v1")).toBe("governance");
		expect(selfServeTierOf("team_governance_annual")).toBeNull();
		expect(selfServeTierOf("governance")).toBeNull();
		expect(selfServeTierOf(null)).toBeNull();
	});

	it("sells each tier as Team, per computer, with everything the tier below has", () => {
		const modules = (key: string) => {
			const terms = base316KeyTerms(key);
			if (terms.kind !== "plan") throw new Error(`${key} is not a plan`);
			expect(terms.plan).toBe("team");
			expect(terms.perComputer).toBe(true);
			return [...terms.modules].sort();
		};
		expect(modules("visibility_monthly")).toEqual(["developer", "finance", "observability"]);
		expect(modules("attribution_annual")).toEqual(["developer", "finance", "observability", "security"]);
		expect(modules("governance_v1")).toEqual([...MODULE_IDS].sort());
		expect(planForBase316Key("visibility_v1")).toBe("team");
		for (let i = 1; i < SELF_SERVE_TIER_ORDER.length; i++) {
			const lower = SELF_SERVE_TIERS[SELF_SERVE_TIER_ORDER[i - 1]].modules;
			const higher = SELF_SERVE_TIERS[SELF_SERVE_TIER_ORDER[i]].modules;
			for (const id of lower) expect(higher).toContain(id);
		}
		for (const id of PLANS.personal.modules) expect(SELF_SERVE_TIERS.visibility.modules).toContain(id);
	});
});

describe("Base316 plan keys", () => {
	it("maps known keys", () => {
		expect(planForBase316Key("team_annual")).toBe("team");
		expect(planForBase316Key("Enterprise")).toBe("enterprise");
		expect(planForBase316Key("free")).toBe("personal");
	});

	it("treats an unknown paid key as Team rather than taking things away", () => {
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		expect(planForBase316Key("pro_2027")).toBe("team");
		expect(log).toHaveBeenCalled();
		log.mockRestore();
	});
});

describe("numberFromEnv", () => {
	it("reads a positive integer and ignores anything else", () => {
		expect(numberFromEnv("X", 5, { X: "9" })).toBe(9);
		expect(numberFromEnv("X", 5, { X: "-1" })).toBe(5);
		expect(numberFromEnv("X", 5, { X: "abc" })).toBe(5);
		expect(numberFromEnv("X", 5, {})).toBe(5);
	});
});
