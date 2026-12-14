/**
 * @jest-environment node
 *
 * Claude plan alerts fire once per transition — a limit reached, extra usage
 * started, the cap hit, a machine's cache turning unrecognised — never once
 * per reading, never for a stale cache arriving late, and name the plan only.
 */
const mockDb = {
	aiPlanUsageReading: {
		create: jest.fn(async () => ({})),
		findFirst: jest.fn(async (): Promise<unknown> => null),
		count: jest.fn(async () => 0),
		deleteMany: jest.fn(async () => ({ count: 0 })),
	},
	aiAccountIdentity: {
		upsert: jest.fn(async () => ({ id: "row1", accountKind: "company", alertedAt: new Date() })),
		updateMany: jest.fn(async () => ({ count: 0 })),
		deleteMany: jest.fn(async () => ({ count: 0 })),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}` }));

import { planAlert, planTransitions, type PlanState } from "@/lib/platform/ai-plan/alerts";
import { recordPlanUsage } from "@/lib/platform/ai-plan/ingest";
import { parseReading, recordAccountIdentities, type RecordDeps } from "@/lib/platform/ai-accounts/ingest";
import { emptyCompanyFacts } from "@/lib/platform/ai-accounts/classify";
import { settingsFromRow } from "@/lib/platform/ai-accounts/settings";
import { alertKinds } from "@/lib/alerts/kinds";

const state = (patch: Partial<PlanState> = {}): PlanState => ({
	fetchedAt: new Date("2026-10-23T09:00:00Z"),
	plan: "claude_max",
	anchorDay: null,
	fiveHourUtil: 40,
	fiveHourResetsAt: new Date("2026-10-23T12:00:00Z"),
	fiveHourLocked: "",
	sevenDayUtil: 80,
	sevenDayResetsAt: new Date("2026-10-27T09:00:00Z"),
	sevenDayLocked: "",
	extraEnabled: true,
	extraUsed: 0,
	extraCurrency: "USD",
	extraCapReached: false,
	...patch,
});
const quiet = { extraSeen: false, capSeen: false };

describe("planTransitions", () => {
	it("raises a limit once, when it is first reached", () => {
		const hit = state({ sevenDayUtil: 100 });
		expect(planTransitions(hit, state(), quiet, true)).toEqual([{ kind: "ai_plan.limit_reached", window: "seven_day", resetsAt: hit.sevenDayResetsAt }]);
		expect(planTransitions(state({ sevenDayUtil: 100, fetchedAt: new Date("2026-10-23T10:00:00Z") }), hit, quiet, true)).toEqual([]);
		// A locked window counts as reached even below 100%.
		expect(planTransitions(state({ fiveHourLocked: "rate_limited" }), state(), quiet, true).map((t) => t.kind)).toEqual(["ai_plan.limit_reached"]);
	});

	it("raises extra usage when the month's total first rises, and the cap once", () => {
		expect(planTransitions(state({ extraUsed: 12.5 }), state(), quiet, true)).toEqual([{ kind: "ai_plan.extra_usage_started", month: "2026-10", amount: 12.5 }]);
		expect(planTransitions(state({ extraUsed: 40 }), state({ extraUsed: 12.5 }), { extraSeen: true, capSeen: false }, true)).toEqual([]);
		expect(planTransitions(state({ extraUsed: 500, extraCapReached: true }), state({ extraUsed: 400 }), { extraSeen: true, capSeen: false }, true)).toEqual([
			{ kind: "ai_plan.extra_usage_cap_reached", month: "2026-10", amount: 500 },
		]);
		expect(planTransitions(state({ extraUsed: 500, extraCapReached: true }), state({ extraUsed: 500, extraCapReached: true }), { extraSeen: true, capSeen: true }, true)).toEqual(
			[]
		);
	});

	it("raises nothing for a stale cache that arrives after a newer reading", () => {
		expect(planTransitions(state({ sevenDayUtil: 100, extraUsed: 5 }), null, quiet, false)).toEqual([]);
	});

	it("names the plan and figures, never the person, machine or account", () => {
		const alert = planAlert({ kind: "ai_plan.limit_reached", window: "seven_day", resetsAt: new Date("2026-10-27T09:00:00Z") }, state({ sevenDayUtil: 100 }), {
			organisationId: "org_a",
			tenantId: "cfg_a",
			accountHash: "0123456789abcdef0123456789abcdef",
		});
		expect(alert).toMatchObject({ kind: "ai_plan.limit_reached", severity: "info", link: "/costs?tab=subscriptions" });
		expect(alert.title).toMatch(/Claude Max account reached its weekly limit/);
		expect(alert.body).toMatch(/Extra usage is on/);
		expect(JSON.stringify(alert)).not.toMatch(/ana|laptop|0123456789abcdef0123/);
		for (const kind of ["ai_plan.limit_reached", "ai_plan.extra_usage_started", "ai_plan.extra_usage_cap_reached", "ai_plan.reader_unrecognised"]) {
			expect(alertKinds().find((k) => k.kind === kind)).toMatchObject({ source: "event" });
		}
	});
});

const NOW = new Date("2026-10-23T12:00:00Z");
const ATTRS = {
	"shield360.tool.name": "claude-code",
	"shield360.account.auth_mode": "account",
	"shield360.account.plan": "claude_max",
	"shield360.account.identifier_hash": "f".repeat(32),
	"shield360.account.identifier_kind": "email",
	"shield360.plan_usage.status": "ok",
	"shield360.plan_usage.account": "0123456789abcdef0123456789abcdef",
	"shield360.plan_usage.fetched_at": "2026-10-23T09:00:00Z",
	"shield360.plan_usage.seven_day.status": "ok",
	"shield360.plan_usage.seven_day.utilization": 100,
	"shield360.plan_usage.extra.status": "ok",
	"shield360.plan_usage.extra.enabled": true,
	"shield360.plan_usage.extra.used": 295.36,
	"shield360.plan_usage.extra.currency": "USD",
};
const RESOURCE = { "user.name": "ana", "host.name": "laptop" };

describe("recordPlanUsage", () => {
	beforeEach(() => jest.clearAllMocks());

	it("alerts each transition once, and not again for the next machine's same reading", async () => {
		const emit = jest.fn(async () => undefined);
		const reading = parseReading({ name: "x", time: "2026-10-23T11:00:00Z", attrs: ATTRS }, RESOURCE, NOW)!;
		await recordPlanUsage({ tenantId: "cfg_a", organisationId: "org_a", reading }, { emit });
		expect((emit.mock.calls as unknown as [{ kind: string }][]).map(([a]) => a.kind).sort()).toEqual(["ai_plan.extra_usage_started", "ai_plan.limit_reached"]);

		// The desktop reports the same state, fetched later: nothing new.
		emit.mockClear();
		mockDb.aiPlanUsageReading.findFirst.mockResolvedValueOnce({ ...state({ sevenDayUtil: 100, extraUsed: 295.36 }) });
		mockDb.aiPlanUsageReading.count.mockImplementation(async (args?: unknown) => ((args as { where: { extraUsed?: unknown } }).where.extraUsed ? 1 : 0));
		const desktop = parseReading({ name: "x", attrs: { ...ATTRS, "shield360.plan_usage.fetched_at": "2026-10-23T10:00:00Z" } }, { ...RESOURCE, "host.name": "desktop" }, NOW)!;
		await recordPlanUsage({ tenantId: "cfg_a", organisationId: "org_a", reading: desktop }, { emit });
		expect(emit).not.toHaveBeenCalled();
		mockDb.aiPlanUsageReading.count.mockImplementation(async () => 0);
	});

	it("does nothing for a fetch this machine already sent", async () => {
		const emit = jest.fn(async () => undefined);
		mockDb.aiPlanUsageReading.create.mockRejectedValueOnce(Object.assign(new Error("dup"), { code: "P2002" }));
		const reading = parseReading({ name: "x", attrs: ATTRS }, RESOURCE, NOW)!;
		await recordPlanUsage({ tenantId: "cfg_a", organisationId: "org_a", reading }, { emit });
		expect(emit).not.toHaveBeenCalled();
		expect(mockDb.aiPlanUsageReading.findFirst).not.toHaveBeenCalled();
	});
});

describe("plan-usage health", () => {
	beforeEach(() => jest.clearAllMocks());
	const deps = (emit: RecordDeps["emit"]): RecordDeps => ({
		organisationOf: async () => "org_a",
		settingsOf: async () => settingsFromRow(null),
		hashKeyOf: async () => "k",
		factsOf: async () => emptyCompanyFacts(),
		emit,
		now: () => NOW,
		recordPlanUsage: async () => undefined,
	});
	const unrecognised = { ...ATTRS, "shield360.plan_usage.status": "unrecognised" };

	it("alerts once when a machine that read the cache stops recognizing it", async () => {
		const emit = jest.fn(async () => undefined);
		mockDb.aiAccountIdentity.updateMany.mockResolvedValueOnce({ count: 1 });
		await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "d", resource: RESOURCE, events: [{ name: "x", attrs: unrecognised }] }, deps(emit));
		expect(mockDb.aiAccountIdentity.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { id: "row1", planUsageStatus: "ok" } }));
		expect(emit).toHaveBeenCalledWith(expect.objectContaining({ kind: "ai_plan.reader_unrecognised", dedupeKey: "ai-plan:unrecognised:row1" }));

		// Still unrecognised on the next reading: the claim finds no "ok" row.
		emit.mockClear();
		await recordAccountIdentities({ tenantId: "cfg_a", collectorId: "d", resource: RESOURCE, events: [{ name: "x", attrs: unrecognised }] }, deps(emit));
		expect(emit).not.toHaveBeenCalled();
		expect(mockDb.aiAccountIdentity.updateMany).toHaveBeenLastCalledWith({ where: { id: "row1" }, data: { planUsageStatus: "unrecognised", rateLimitTier: "" } });
	});

	it("records no_cache without alerting", async () => {
		const emit = jest.fn(async () => undefined);
		await recordAccountIdentities(
			{ tenantId: "cfg_a", collectorId: "d", resource: RESOURCE, events: [{ name: "x", attrs: { ...ATTRS, "shield360.plan_usage.status": "no_cache" } }] },
			deps(emit)
		);
		expect(emit).not.toHaveBeenCalled();
		expect(mockDb.aiAccountIdentity.updateMany).toHaveBeenCalledWith({ where: { id: "row1" }, data: { planUsageStatus: "no_cache", rateLimitTier: "" } });
	});
});
