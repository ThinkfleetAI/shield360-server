/**
 * @jest-environment node
 *
 * Claude plan usage arriving on an account reading: what is accepted, what is
 * stored, and that a machine re-sending the same cached fetch stores it once.
 */
const mockDb = {
	aiAccountIdentity: {
		upsert: jest.fn(async () => ({ id: "row1", accountKind: "company", alertedAt: null })),
		updateMany: jest.fn(),
		deleteMany: jest.fn(async () => ({ count: 0 })),
	},
	aiPlanUsageReading: { create: jest.fn(), deleteMany: jest.fn(async () => ({ count: 0 })) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn() }));
jest.mock("@/utils/crypto", () => ({ encryptValue: (v: string) => `enc:${v}` }));

import { emptyCompanyFacts } from "@/lib/platform/ai-accounts/classify";
import { recordAccountIdentities, type RecordDeps } from "@/lib/platform/ai-accounts/ingest";
import { settingsFromRow } from "@/lib/platform/ai-accounts/settings";
import { limitReached, parsePlanUsage } from "@/lib/platform/ai-plan/reading";
import { planUsageRow, storePlanUsage } from "@/lib/platform/ai-plan/record";

const NOW = new Date("2026-10-23T12:00:00Z");
const HASH = "0123456789abcdef0123456789abcdef";
const PLAN_ATTRS = {
	"shield360.tool.name": "claude-code",
	"shield360.account.auth_mode": "account",
	"shield360.account.plan": "claude_max",
	"shield360.account.tier": "default_claude_max_20x",
	"shield360.account.identifier_hash": "f".repeat(32),
	"shield360.account.identifier_kind": "email",
	"shield360.account.email_domain": "example.com",
	"shield360.plan_usage.status": "ok",
	"shield360.plan_usage.account": HASH,
	"shield360.plan_usage.fetched_at": "2026-10-23T09:00:00Z",
	"shield360.plan_usage.billing_anchor_day": 14,
	"shield360.plan_usage.five_hour.status": "ok",
	"shield360.plan_usage.five_hour.utilization": 42,
	"shield360.plan_usage.five_hour.resets_at": "2026-10-23T15:00:00Z",
	"shield360.plan_usage.seven_day.status": "ok",
	"shield360.plan_usage.seven_day.utilization": 100,
	"shield360.plan_usage.seven_day.resets_at": "2026-10-27T09:00:00Z",
	"shield360.plan_usage.extra.status": "ok",
	"shield360.plan_usage.extra.enabled": true,
	"shield360.plan_usage.extra.used": 295.36,
	"shield360.plan_usage.extra.currency": "USD",
	"shield360.plan_usage.extra.monthly_limit": 500,
	"shield360.plan_usage.extra.spend_limit_reached": false,
};

describe("parsePlanUsage", () => {
	it("reads the collector's attributes", () => {
		const r = parsePlanUsage(PLAN_ATTRS, NOW)!;
		expect(r).toMatchObject({ accountHash: HASH, anchorDay: 14, fiveHour: { utilization: 42 }, sevenDay: { utilization: 100, lockedReason: "" } });
		expect(r.fetchedAt.toISOString()).toBe("2026-10-23T09:00:00.000Z");
		expect(r.extra).toEqual({ status: "ok", enabled: true, used: 295.36, currency: "USD", monthlyLimit: 500, capReached: false });
		expect(limitReached(r.sevenDay)).toBe(true);
		expect(limitReached(r.fiveHour)).toBe(false);
	});

	it("carries nothing when the collector said unavailable, or sent no hash or time", () => {
		expect(parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.status": "unavailable" }, NOW)).toBeNull();
		expect(parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.account": "a@b.example" }, NOW)).toBeNull();
		expect(parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.fetched_at": "yesterday" }, NOW)).toBeNull();
		expect(parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.fetched_at": "2027-01-01T00:00:00Z" }, NOW)).toBeNull();
		expect(parsePlanUsage({}, NOW)).toBeNull();
	});

	it("keeps no amount without a currency code, and no section the collector could not read", () => {
		const noCurrency = parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.extra.currency": "dollars" }, NOW)!;
		expect(noCurrency.extra).toMatchObject({ status: "ok", enabled: true, used: null, currency: "" });
		const unreadable = parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.extra.status": "unavailable", "shield360.plan_usage.seven_day.status": "unavailable" }, NOW)!;
		expect(unreadable.extra).toMatchObject({ status: "unavailable", used: null });
		expect(unreadable.sevenDay).toBeNull();
		const negative = parsePlanUsage({ ...PLAN_ATTRS, "shield360.plan_usage.extra.used": -1 }, NOW)!;
		expect(negative.extra.used).toBeNull();
	});
});

describe("recording", () => {
	beforeEach(() => jest.clearAllMocks());

	const deps = (patch: Partial<RecordDeps> = {}): RecordDeps => ({
		organisationOf: async () => "org_a",
		settingsOf: async () => settingsFromRow(null),
		hashKeyOf: async () => "k",
		factsOf: async () => emptyCompanyFacts(),
		emit: jest.fn(async () => undefined),
		now: () => NOW,
		...patch,
	});

	it("passes a Claude Code reading's plan usage on, with the person, machine, plan and tier", async () => {
		const recordPlanUsage = jest.fn(async () => undefined);
		await recordAccountIdentities(
			{
				tenantId: "cfg_a",
				collectorId: "dev_1",
				resource: { "user.name": "ana", "host.name": "laptop" },
				events: [{ name: "shield360.collector.account_identity", time: "2026-10-23T11:00:00Z", attrs: PLAN_ATTRS }],
			},
			deps({ recordPlanUsage })
		);
		expect(recordPlanUsage).toHaveBeenCalledTimes(1);
		const { reading } = (recordPlanUsage.mock.calls[0] as unknown as [{ reading: { userName: string; hostName: string; plan: string; tier: string; planUsage: unknown } }])[0];
		expect(reading).toMatchObject({ userName: "ana", hostName: "laptop", plan: "claude_max", tier: "default_claude_max_20x" });
		expect(reading.planUsage).toMatchObject({ accountHash: HASH });
	});

	it("never lets plan usage fail the account reading", async () => {
		const kept = await recordAccountIdentities(
			{ tenantId: "cfg_a", collectorId: "dev_1", resource: { "user.name": "ana", "host.name": "laptop" }, events: [{ name: "x", attrs: PLAN_ATTRS }] },
			deps({ recordPlanUsage: async () => Promise.reject(new Error("db down")) })
		);
		expect(kept).toBe(1);
	});

	it("stores a fetch once per machine", async () => {
		const reading = parsePlanUsage(PLAN_ATTRS, NOW)!;
		const ctx = { tenantId: "cfg_a", userName: "ana", hostName: "laptop", tool: "claude-code", plan: "claude_max", tier: "default_claude_max_20x" };
		mockDb.aiPlanUsageReading.create.mockResolvedValueOnce({});
		expect(await storePlanUsage(ctx, reading)).toEqual(planUsageRow(ctx, reading));
		mockDb.aiPlanUsageReading.create.mockRejectedValueOnce(Object.assign(new Error("unique"), { code: "P2002" }));
		expect(await storePlanUsage(ctx, reading)).toBeNull();
		expect(planUsageRow(ctx, reading)).toMatchObject({ accountHash: HASH, extraUsed: 295.36, extraCurrency: "USD", sevenDayUtil: 100, anchorDay: 14 });
	});
});
