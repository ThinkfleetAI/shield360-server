/**
 * @jest-environment node
 *
 * SHIELD: budget enforcement — the one spend decision. Below every rule it
 * allows; at each rule it warns, throttles or blocks; inside the grace margin
 * a hard action is only a warning; an approved override lifts its subject;
 * the strictest limit wins; the figure is the freshest estimate and says so;
 * a limit never measured is never enforced; and limits from another source
 * (per-agent limits) are weighed the same way.
 */
import { decideSpend, limitApplies, projectSpend, ruleAt, type SpendLimit } from "@/lib/budgets/enforcement/decide";
import { DEFAULT_ENFORCEMENT, type BudgetEnforcement } from "@/lib/budgets/enforcement/shared";

const NOW = new Date("2026-10-15T12:00:00.000Z");

function limit(patch: Partial<Omit<SpendLimit, "enforcement">> & { spent?: number; enforcement?: Partial<BudgetEnforcement> } = {}): SpendLimit {
	const { spent = 0, enforcement, ...rest } = patch;
	return {
		id: "bud_1",
		source: "budget",
		name: "Engineering AI",
		scope: { kind: "project" },
		scopeLabel: "Project",
		amount: 1000,
		enforcement: { ...DEFAULT_ENFORCEMENT, rules: [{ atPercent: 80, action: "warn" }, { atPercent: 100, action: "block" }], ...enforcement },
		measurement: {
			spent,
			measuredAt: NOW.toISOString(),
			periodKey: "2026-10",
			periodStart: "2026-10-01T00:00:00.000Z",
			periodEnd: "2026-11-01T00:00:00.000Z",
			dailyRate: 0,
		},
		contact: { name: "Ana", email: "ana@example.com" },
		...rest,
	};
}

const decide = (limits: SpendLimit[], extra: Partial<Parameters<typeof decideSpend>[0]> = {}) =>
	decideSpend({ subject: { person: "bo@example.com" }, estimatedCost: 0, limits, overrides: [], now: NOW, overrideUrl: (l) => `https://app.example/costs/budgets/override?budget=${l.id}`, ...extra });

describe("decideSpend", () => {
	it("allows below every rule, and with no limits", () => {
		expect(decide([]).action).toBe("allow");
		const d = decide([limit({ spent: 500 })]);
		expect(d).toEqual(expect.objectContaining({ action: "allow", code: "budget_ok", limit: null }));
	});

	it("warns, then blocks, naming the budget, who to ask and where to ask for an override", () => {
		const warned = decide([limit({ spent: 850 })]);
		expect(warned.action).toBe("warn");
		expect(warned.reason).toMatch(/Engineering AI/);
		expect(warned.reason).toMatch(/ana@example\.com/);
		expect(warned.reason).toMatch(/estimate/);

		const blocked = decide([limit({ spent: 1000 })]);
		expect(blocked).toEqual(expect.objectContaining({ action: "block", code: "budget_block" }));
		expect(blocked.overrideUrl).toBe("https://app.example/costs/budgets/override?budget=bud_1");
		expect(blocked.reason).toContain(blocked.overrideUrl);
		expect(blocked.figure).toEqual(expect.objectContaining({ basis: "estimate", measured: 1000, projected: 1000, percent: 100 }));
	});

	it("throttles with the rule's rate", () => {
		const d = decide([limit({ spent: 950, enforcement: { rules: [{ atPercent: 90, action: "throttle", requestsPerMinute: 5 }] } })]);
		expect(d).toEqual(expect.objectContaining({ action: "throttle", throttle: { requestsPerMinute: 5 } }));
		expect(d.reason).toMatch(/5 requests a minute/);
	});

	it("inside the grace margin a block is a warning that says when the block starts", () => {
		const l = limit({ spent: 1030, enforcement: { gracePercent: 5 } });
		const d = decide([l]);
		expect(d.action).toBe("warn");
		expect(d.limit?.inGrace).toBe(true);
		expect(d.reason).toMatch(/105%/);
		expect(decide([limit({ spent: 1050, enforcement: { gracePercent: 5 } })]).action).toBe("block");
	});

	it("adds the run rate since the measurement and this request's estimate", () => {
		const l = limit({ spent: 900 });
		l.measurement = { ...l.measurement!, measuredAt: new Date(NOW.getTime() - 12 * 3600_000).toISOString(), dailyRate: 100 };
		const d = decideSpend({ subject: {}, estimatedCost: 60, limits: [l], overrides: [], now: NOW });
		expect(d.figure).toEqual(expect.objectContaining({ measured: 900, sinceMeasured: 50, request: 60, projected: 1010 }));
		expect(d.action).toBe("block");
		expect(d.figure!.trail.join(" ")).toMatch(/run rate|a day/);
	});

	it("starts a new period from nothing when the measurement's period has ended", () => {
		const figure = projectSpend(limit({ spent: 5000 }), 0, new Date("2026-11-01T06:00:00.000Z"));
		expect(figure).toEqual(expect.objectContaining({ measured: 0, projected: 0 }));
	});

	it("never enforces a limit that was never measured", () => {
		expect(decide([limit({ measurement: null })]).action).toBe("allow");
	});

	it("an approved override lifts the limit for its person only, until it expires", () => {
		const overrides = [{ id: "ovr_1", limitId: "bud_1", subjectPerson: "BO@example.com", startsAt: "2026-10-15T11:00:00.000Z", expiresAt: "2026-10-15T13:00:00.000Z" }];
		const mine = decide([limit({ spent: 1200 })], { overrides });
		expect(mine).toEqual(expect.objectContaining({ action: "allow", code: "budget_override", override: { id: "ovr_1", expiresAt: "2026-10-15T13:00:00.000Z" } }));
		expect(decide([limit({ spent: 1200 })], { overrides, subject: { person: "cy@example.com" } }).action).toBe("block");
		expect(decide([limit({ spent: 1200 })], { overrides, now: new Date("2026-10-15T13:00:00.000Z") }).action).toBe("block");
		const everyone = [{ ...overrides[0], subjectPerson: null }];
		expect(decide([limit({ spent: 1200 })], { overrides: everyone, subject: { person: "cy@example.com" } }).action).toBe("allow");
	});

	it("the strictest limit wins, and an override on one does not lift another", () => {
		const team = limit({ id: "bud_2", name: "Platform team", spent: 850, scope: { kind: "person", value: "bo@example.com" }, scopeLabel: "Person" });
		const project = limit({ spent: 1000 });
		expect(decide([team, project]).limit?.id).toBe("bud_1");
		const overrides = [{ id: "o", limitId: "bud_1", subjectPerson: null, startsAt: "2026-10-15T00:00:00.000Z", expiresAt: "2026-10-16T00:00:00.000Z" }];
		const d = decide([team, project], { overrides });
		expect(d.action).toBe("warn");
		expect(d.limit?.id).toBe("bud_2");
	});

	it("an un-overridable limit gives no override link", () => {
		const d = decide([limit({ spent: 1000, enforcement: { overridable: false } })]);
		expect(d.overrideUrl).toBeNull();
		expect(d.reason).not.toMatch(/Request an override/);
	});

	it("says to fail closed only when a limit on the subject asks for it", () => {
		expect(decide([limit({ spent: 10, enforcement: { failClosed: true } })]).failClosed).toBe(true);
		expect(decide([limit({ spent: 10 })]).failClosed).toBe(false);
		expect(decide([limit({ spent: 10, scope: { kind: "person", value: "someone@else" }, enforcement: { failClosed: true } })]).failClosed).toBe(false);
	});

	it("weighs a per-agent limit from another source exactly like a budget", () => {
		const agent = limit({ id: "agent_cap", source: "agent_limit", name: "Release bot", scope: { kind: "agent", value: "release-bot" }, scopeLabel: "Agent: release-bot", spent: 2000 });
		expect(decide([agent], { subject: { agent: "release-bot" } })).toEqual(expect.objectContaining({ action: "block", limit: expect.objectContaining({ source: "agent_limit" }) }));
		expect(decide([agent], { subject: { agent: "other" } }).action).toBe("allow");
	});
});

describe("headroomUsd", () => {
	it("is what may still be spent before the next stricter action, without this request", () => {
		// warn at 80% of $1000, block at 100%; taken half a tenth of a percent early.
		expect(decide([limit({ spent: 500 })]).headroomUsd).toBeCloseTo(299.5, 6);
		expect(decide([limit({ spent: 500 })], { estimatedCost: 100 }).headroomUsd).toBeCloseTo(299.5, 6);
		expect(decide([limit({ spent: 850 })]).headroomUsd).toBeCloseTo(149.5, 6);
	});

	it("is null with no enforcing limit, at the strictest action, or under an override", () => {
		expect(decide([]).headroomUsd).toBeNull();
		expect(decide([limit({ spent: 500, enforcement: { rules: [] } })]).headroomUsd).toBeNull();
		expect(decide([limit({ spent: 500, measurement: null })]).headroomUsd).toBeNull();
		expect(decide([limit({ spent: 1200 })]).headroomUsd).toBeNull();
		const overrides = [{ id: "o", limitId: "bud_1", subjectPerson: null, startsAt: "2026-10-15T00:00:00.000Z", expiresAt: "2026-10-16T00:00:00.000Z" }];
		expect(decide([limit({ spent: 500 })], { overrides }).headroomUsd).toBeNull();
	});

	it("honors the grace margin: a hard action softened to a warning is not stricter", () => {
		const grace = { gracePercent: 5 };
		// At 50%: the next stricter is the warning at 80%.
		expect(decide([limit({ spent: 500, enforcement: grace })]).headroomUsd).toBeCloseTo(299.5, 6);
		// At 90% (warned): block at 100% is still a warning; the block starts at 105%.
		expect(decide([limit({ spent: 900, enforcement: grace })]).headroomUsd).toBeCloseTo(149.5, 6);
		expect(decide([limit({ spent: 1030, enforcement: grace })]).headroomUsd).toBeCloseTo(19.5, 6);
	});

	it("goes warn, throttle, block in turn", () => {
		const rules = { rules: [{ atPercent: 50, action: "warn" as const }, { atPercent: 90, action: "throttle" as const, requestsPerMinute: 3 }, { atPercent: 120, action: "block" as const }] };
		expect(decide([limit({ spent: 600, enforcement: rules })]).headroomUsd).toBeCloseTo(299.5, 6);
		expect(decide([limit({ spent: 950, enforcement: rules })]).headroomUsd).toBeCloseTo(249.5, 6);
	});

	it("counts the run rate since the measurement and takes the tightest limit on the subject", () => {
		const carried = limit({ spent: 500, measurement: { ...limit().measurement!, spent: 500, measuredAt: "2026-10-14T12:00:00.000Z", dailyRate: 100 } });
		expect(decide([carried]).headroomUsd).toBeCloseTo(199.5, 6);
		const person = limit({ id: "bud_2", amount: 100, spent: 10, scope: { kind: "person", value: "bo@example.com" }, scopeLabel: "Person" });
		expect(decide([limit({ spent: 500 }), person]).headroomUsd).toBeCloseTo(69.95, 6);
		expect(decide([limit({ spent: 500 }), person], { subject: { person: "cy@example.com" } }).headroomUsd).toBeCloseTo(299.5, 6);
	});

	it("keeps a tiny budget's headroom tiny: a large request after a small one does not fit", () => {
		// $0.01, block at 10%: the live case where a $0.15 prompt followed a tiny one.
		const tiny = limit({ amount: 0.01, spent: 0, enforcement: { rules: [{ atPercent: 10, action: "block" }] } });
		const small = decide([tiny], { estimatedCost: 0.0001 });
		expect(small.action).toBe("allow");
		expect(small.headroomUsd).toBeCloseTo(0.000995, 9);
		expect(0.0001 + 0.15).toBeGreaterThan(small.headroomUsd!);
		expect(decide([tiny], { estimatedCost: 0.15 }).action).toBe("block");
	});
});

describe("limitApplies and ruleAt", () => {
	it("matches each scope on its own field, ignoring case except for key ids", () => {
		expect(limitApplies({ kind: "project" }, {})).toBe(true);
		expect(limitApplies({ kind: "person", value: "Ana" }, { person: "ana" })).toBe(true);
		expect(limitApplies({ kind: "team", value: "Engineering" }, { team: "engineering" })).toBe(true);
		expect(limitApplies({ kind: "tool", value: "claude-code" }, { tool: "cursor" })).toBe(false);
		expect(limitApplies({ kind: "model", value: "gpt-4o" }, { model: "GPT-4o" })).toBe(true);
		expect(limitApplies({ kind: "api_key", value: "key_A" }, { keyId: "key_a" })).toBe(false);
		expect(limitApplies({ kind: "person", value: "ana" }, {})).toBe(false);
		// SHIELD: cost per app — a service name matches exactly, never by case.
		expect(limitApplies({ kind: "app", value: "checkout-api" }, { app: "checkout-api" })).toBe(true);
		expect(limitApplies({ kind: "app", value: "checkout-api" }, { app: "Checkout-API" })).toBe(false);
		expect(limitApplies({ kind: "app", value: "checkout-api" }, { person: "checkout-api" })).toBe(false);
	});

	it("takes the strongest rule reached", () => {
		const e = { ...DEFAULT_ENFORCEMENT, rules: [{ atPercent: 50, action: "warn" as const }, { atPercent: 90, action: "throttle" as const, requestsPerMinute: 3 }, { atPercent: 120, action: "block" as const }] };
		expect(ruleAt(e, 49).verdict).toBe("allow");
		expect(ruleAt(e, 60).verdict).toBe("warn");
		expect(ruleAt(e, 95).verdict).toBe("throttle");
		expect(ruleAt(e, 130).verdict).toBe("block");
	});
});
