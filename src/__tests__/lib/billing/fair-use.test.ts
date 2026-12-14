/**
 * @jest-environment node
 *
 * SHIELD: hosted fair use — the allowances for what the hosted service pays
 * for: AI on Shield360's own model, Rex messages, and telemetry spans. Only
 * the hosted SaaS is ever limited; a check fails open; telemetry is refused
 * only above the hard ceiling, never below 100%.
 */
const mockPrisma = {
	hostedUsage: { findUnique: jest.fn(), upsert: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
	project: { findUnique: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockUsesBase316 = jest.fn(() => true);
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockUsesBase316() }));
const mockSnapshot = jest.fn();
jest.mock("@/lib/base316/plan-record", () => {
	const actual = jest.requireActual("@/lib/base316/plan-record");
	return { ...actual, planSnapshot: (...a: unknown[]) => mockSnapshot(...a) };
});
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: (id: string) => id === "demo" }));
const mockEmit = jest.fn(async () => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (...a: unknown[]) => (mockEmit as any)(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { snapshotOf } from "@/lib/base316/plan-record";
import { PLANS, limitsFor, telemetryCeilingPercent } from "@/lib/base316/plans";
import { checkPlatformAi, checkTelemetry, recordPlatformAi, resetFairUseState, telemetryDenial, usagePeriod } from "@/lib/base316/fair-use";
import {
	checkPlatformAiAllowance,
	checkTelemetryIngest,
	fairUseResponse,
	fairUseView,
	recordPlatformAiUsage,
} from "@/lib/billing/fair-use";

const env = { ...process.env };
const NOW = new Date("2026-10-19T12:00:00Z");
const PERIOD = "2026-10";

const snapshot = (over: Record<string, unknown> = {}) =>
	snapshotOf({
		organisationId: "org-1",
		plan: "team",
		status: "active",
		seats: 5,
		limitOverrides: null,
		currentPeriodEnd: null,
		trialEndsAt: null,
		cancelAtPeriodEnd: false,
		base316PlanKey: "team",
		addOns: null,
		...over,
	} as any);

const usage = (over: Record<string, unknown> = {}) => ({
	id: "u1",
	organisationId: "org-1",
	period: PERIOD,
	platformAiTokens: BigInt(0),
	platformAiCostUsd: 0,
	assistantMessages: 0,
	telemetrySpans: BigInt(0),
	telemetryCountedAt: null,
	aiWarnedAt: null,
	aiReachedAt: null,
	telemetryWarnedAt: null,
	telemetryReachedAt: null,
	telemetryCeilingAt: null,
	...over,
});

const TEAM = PLANS.team.limits;

beforeEach(() => {
	jest.clearAllMocks();
	resetFairUseState();
	process.env = { ...env, SHIELD360_EDITION: "cloud" };
	delete process.env.SHIELD360_TELEMETRY_CEILING_PERCENT;
	mockUsesBase316.mockReturnValue(true);
	mockSnapshot.mockResolvedValue(snapshot());
	mockPrisma.hostedUsage.findUnique.mockResolvedValue(null);
	mockPrisma.hostedUsage.updateMany.mockResolvedValue({ count: 1 });
	mockPrisma.project.findUnique.mockResolvedValue({ organisationId: "org-1" });
});
afterAll(() => {
	process.env = env;
});

describe("the plan catalog", () => {
	it("gives every plan an AI and a telemetry allowance, larger as the plan grows", () => {
		const personal = PLANS.personal.limits;
		const enterprise = PLANS.enterprise.limits;
		expect(personal.platformAiTokensPerMonth).toBeLessThan(TEAM.platformAiTokensPerMonth!);
		expect(TEAM.platformAiTokensPerMonth).toBeLessThan(enterprise.platformAiTokensPerMonth!);
		expect(personal.telemetrySpansPerMonth).toBeLessThan(TEAM.telemetrySpansPerMonth!);
		expect(TEAM.telemetrySpansPerMonth).toBeLessThan(enterprise.telemetrySpansPerMonth!);
	});

	it("lets an Enterprise contract raise the allowances, or lift them", () => {
		expect(
			limitsFor({ plan: "enterprise", overrides: { platformAiTokensPerMonth: 500_000_000, telemetrySpansPerMonth: null, aiAssistantMessagesPerMonth: 10 } })
		).toMatchObject({ platformAiTokensPerMonth: 500_000_000, telemetrySpansPerMonth: null, aiAssistantMessagesPerMonth: 10 });
	});

	it("never lets the telemetry ceiling be configured below 100%", () => {
		expect(telemetryCeilingPercent({})).toBe(150);
		expect(telemetryCeilingPercent({ SHIELD360_TELEMETRY_CEILING_PERCENT: "200" })).toBe(200);
		expect(telemetryCeilingPercent({ SHIELD360_TELEMETRY_CEILING_PERCENT: "50" })).toBe(150);
		expect(telemetryCeilingPercent({ SHIELD360_TELEMETRY_CEILING_PERCENT: "abc" })).toBe(150);
		expect(telemetryCeilingPercent({ SHIELD360_TELEMETRY_CEILING_PERCENT: "100" })).toBe(100);
	});

	it("counts by calendar month in UTC", () => {
		expect(usagePeriod(new Date("2026-01-31T23:59:59Z"))).toBe("2026-01");
		expect(usagePeriod(new Date("2026-12-01T00:00:00Z"))).toBe("2026-12");
	});
});

describe("self-hosted and community installs", () => {
	it.each(["oss", "enterprise"])("are never limited or counted in the %s edition, and read nothing", async (edition) => {
		process.env.SHIELD360_EDITION = edition;
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(1e12), assistantMessages: 1e6, telemetrySpans: BigInt(1e12) }));
		expect(await checkPlatformAiAllowance("org-1", "assistant")).toBeNull();
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toBeNull();
		expect(await checkTelemetryIngest({ id: "cfg-1", projectId: "p1" })).toBeNull();
		await recordPlatformAiUsage("org-1", { tokens: 1000, assistantMessages: 1 });
		expect(await fairUseView("org-1")).toBeNull();
		expect(mockSnapshot).not.toHaveBeenCalled();
		expect(mockPrisma.hostedUsage.findUnique).not.toHaveBeenCalled();
		expect(mockPrisma.hostedUsage.upsert).not.toHaveBeenCalled();
	});

	it("are not limited in a cloud build without Base316", async () => {
		mockUsesBase316.mockReturnValue(false);
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(1e12) }));
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toBeNull();
		await recordPlatformAiUsage("org-1", { tokens: 1000 });
		expect(mockPrisma.hostedUsage.upsert).not.toHaveBeenCalled();
	});
});

describe("AI on Shield360's own model", () => {
	it("allows a call under the allowance", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(TEAM.platformAiTokensPerMonth! - 1) }));
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toBeNull();
	});

	it("refuses once the month's tokens are used, for the analyst and the assistant alike", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(TEAM.platformAiTokensPerMonth!) }));
		for (const surface of ["analyst", "assistant"] as const) {
			const denial = await checkPlatformAi("org-1", surface, NOW);
			expect(denial).toMatchObject({ allowance: "platform_ai_tokens", allowed: TEAM.platformAiTokensPerMonth, used: TEAM.platformAiTokensPerMonth });
			// Until the month turns.
			expect(denial!.retryAfterSeconds).toBe((Date.UTC(2026, 10, 1) - NOW.getTime()) / 1000);
		}
	});

	it("enforces Rex's monthly messages on the assistant, not on the analyst", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ assistantMessages: TEAM.aiAssistantMessagesPerMonth }));
		expect(await checkPlatformAiAllowance("org-1", "assistant")).toMatchObject({ allowance: "assistant_messages", allowed: TEAM.aiAssistantMessagesPerMonth });
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toBeNull();
	});

	it("takes the Personal plan's smaller allowance, and Personal's once a subscription is canceled", async () => {
		mockSnapshot.mockResolvedValue(snapshot({ status: "canceled" }));
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ assistantMessages: PLANS.personal.limits.aiAssistantMessagesPerMonth }));
		expect(await checkPlatformAiAllowance("org-1", "assistant")).toMatchObject({ allowance: "assistant_messages", allowed: 50 });
	});

	it("follows an Enterprise contract's overrides, including unlimited", async () => {
		mockSnapshot.mockResolvedValue(snapshot({ plan: "enterprise", base316PlanKey: "enterprise", limitOverrides: { platformAiTokensPerMonth: null, aiAssistantMessagesPerMonth: null } }));
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(1e12), assistantMessages: 1e6 }));
		expect(await checkPlatformAiAllowance("org-1", "assistant")).toBeNull();
		mockSnapshot.mockResolvedValue(snapshot({ plan: "enterprise", base316PlanKey: "enterprise", limitOverrides: { platformAiTokensPerMonth: 2_000 } }));
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(2_000) }));
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toMatchObject({ allowed: 2_000 });
	});

	it("fails open: no plan known, the demo, or a database error", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ platformAiTokens: BigInt(1e12) }));
		mockSnapshot.mockResolvedValueOnce(null);
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toBeNull();
		expect(await checkPlatformAiAllowance("demo", "analyst")).toBeNull();
		mockPrisma.hostedUsage.findUnique.mockRejectedValueOnce(new Error("db down"));
		expect(await checkPlatformAiAllowance("org-1", "analyst")).toBeNull();
	});
});

describe("counting AI usage", () => {
	it("adds tokens, cost and messages to the month's row", async () => {
		mockPrisma.hostedUsage.upsert.mockResolvedValue(usage({ platformAiTokens: BigInt(500) }));
		await recordPlatformAi("org-1", { tokens: 500, costUsd: 0.01, assistantMessages: 1 }, NOW, mockEmit as any);
		const call = mockPrisma.hostedUsage.upsert.mock.calls[0][0];
		expect(call.where).toEqual({ organisationId_period: { organisationId: "org-1", period: PERIOD } });
		expect(call.update).toEqual({ platformAiTokens: { increment: BigInt(500) }, platformAiCostUsd: { increment: 0.01 }, assistantMessages: { increment: 1 } });
		expect(mockEmit).not.toHaveBeenCalled();
	});

	it("survives two first calls of the month at once", async () => {
		mockPrisma.hostedUsage.upsert.mockRejectedValue(Object.assign(new Error("unique"), { code: "P2002" }));
		mockPrisma.hostedUsage.update.mockResolvedValue(usage({ assistantMessages: 2 }));
		await recordPlatformAi("org-1", { assistantMessages: 1 }, NOW, mockEmit as any);
		expect(mockPrisma.hostedUsage.update).toHaveBeenCalled();
	});

	it("alerts administrators once at 90% and once when used up", async () => {
		const allowed = TEAM.platformAiTokensPerMonth!;
		mockPrisma.hostedUsage.upsert.mockResolvedValue(usage({ platformAiTokens: BigInt(allowed * 0.95) }));
		await recordPlatformAi("org-1", { tokens: 100 }, NOW, mockEmit as any);
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "fair_use.platform_ai_threshold", organisationId: "org-1", link: "/settings/billing" }));

		mockEmit.mockClear();
		mockPrisma.hostedUsage.upsert.mockResolvedValue(usage({ platformAiTokens: BigInt(allowed), aiWarnedAt: NOW }));
		await recordPlatformAi("org-1", { tokens: 100 }, NOW, mockEmit as any);
		expect(mockEmit).toHaveBeenCalledTimes(1);
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "fair_use.platform_ai_reached", dedupeKey: `fair_use:platform_ai:${PERIOD}:reached` }));

		// Already raised this month: another pod's claim, or this row's.
		mockEmit.mockClear();
		mockPrisma.hostedUsage.upsert.mockResolvedValue(usage({ platformAiTokens: BigInt(allowed * 2), aiWarnedAt: NOW, aiReachedAt: NOW }));
		await recordPlatformAi("org-1", { tokens: 100 }, NOW, mockEmit as any);
		mockPrisma.hostedUsage.upsert.mockResolvedValue(usage({ platformAiTokens: BigInt(allowed * 2) }));
		mockPrisma.hostedUsage.updateMany.mockResolvedValue({ count: 0 });
		await recordPlatformAi("org-1", { tokens: 100 }, NOW, mockEmit as any);
		expect(mockEmit).not.toHaveBeenCalled();
	});

	it("never throws", async () => {
		mockPrisma.hostedUsage.upsert.mockRejectedValue(new Error("db down"));
		await expect(recordPlatformAiUsage("org-1", { tokens: 10 })).resolves.toBeUndefined();
	});
});

describe("telemetry", () => {
	// SHIELD: four-pillar billing — only Free is ever refused; a paid plan's usage above the allowance is billed.
	const allowed = PLANS.personal.limits.telemetrySpansPerMonth!;
	const at = (fraction: number) => usage({ telemetrySpans: BigInt(Math.round(allowed * fraction)) });
	beforeEach(() => mockSnapshot.mockResolvedValue(snapshot({ plan: "personal", base316PlanKey: null, seats: null })));

	it("is never refused on a paid plan, however far past the allowance", async () => {
		mockSnapshot.mockResolvedValue(snapshot());
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(usage({ telemetrySpans: BigInt(TEAM.telemetrySpansPerMonth! * 100) }));
		expect(await telemetryDenial("org-1", NOW)).toBeNull();
		mockSnapshot.mockResolvedValue(snapshot({ base316PlanKey: "saas_business_monthly" }));
		expect(await telemetryDenial("org-1", NOW)).toBeNull();
		mockSnapshot.mockResolvedValue(snapshot({ base316PlanKey: "saas_team_annual" }));
		expect(await telemetryDenial("org-1", NOW)).toBeNull();
		expect(await checkTelemetryIngest({ id: "cfg-9", projectId: "p1" })).toBeNull();
	});

	it("is never refused outside the hosted SaaS (self-hosted)", async () => {
		mockUsesBase316.mockReturnValue(false);
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(100));
		expect(await telemetryDenial("org-1", NOW)).toBeNull();
	});

	it("is accepted up to and past 100% of the allowance, up to the ceiling", async () => {
		for (const fraction of [0, 0.9, 1, 1.2, 1.5]) {
			mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(fraction));
			expect(await telemetryDenial("org-1", NOW)).toBeNull();
		}
	});

	it("is refused above the hard ceiling, with a Retry-After of at most an hour", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(1.51));
		const denial = await telemetryDenial("org-1", NOW);
		expect(denial).toMatchObject({ allowance: "telemetry_spans", allowed });
		expect(denial!.retryAfterSeconds).toBe(3600);
		// Close to the month's end, only until the counts start again.
		const late = new Date("2026-10-31T23:59:00Z");
		expect((await telemetryDenial("org-1", late))!.retryAfterSeconds).toBe(60);
	});

	it("follows a configured ceiling", async () => {
		process.env.SHIELD360_TELEMETRY_CEILING_PERCENT = "200";
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(1.9));
		expect(await telemetryDenial("org-1", NOW)).toBeNull();
		process.env.SHIELD360_TELEMETRY_CEILING_PERCENT = "80";
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(1.2));
		expect(await telemetryDenial("org-1", NOW)).toBeNull();
	});

	it("starts again with the month", async () => {
		mockPrisma.hostedUsage.findUnique.mockImplementation(async ({ where }: any) => (where.organisationId_period.period === "2026-10" ? at(3) : null));
		expect(await telemetryDenial("org-1", NOW)).not.toBeNull();
		expect(await telemetryDenial("org-1", new Date("2026-11-01T00:00:01Z"))).toBeNull();
	});

	it("is checked per organization from the database's project, cached between requests", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(2));
		expect(await checkTelemetry({ id: "cfg-1", projectId: "p1" }, NOW)).not.toBeNull();
		expect(await checkTelemetry({ id: "cfg-2", projectId: "p1" }, NOW)).not.toBeNull();
		expect(mockPrisma.hostedUsage.findUnique).toHaveBeenCalledTimes(1);
		expect(mockPrisma.project.findUnique).toHaveBeenCalledTimes(1);
		expect(await checkTelemetry({ id: "cfg-3", projectId: null }, NOW)).toBeNull();
	});

	it("is never refused for an unlimited contract", async () => {
		mockSnapshot.mockResolvedValue(snapshot({ plan: "enterprise", base316PlanKey: "enterprise", limitOverrides: { telemetrySpansPerMonth: null } }));
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(at(100));
		expect(await checkTelemetryIngest({ id: "cfg-1", projectId: "p1" })).toBeNull();
	});
});

describe("responses", () => {
	it("answers telemetry with 429 and Retry-After", async () => {
		const response = fairUseResponse({ allowance: "telemetry_spans", allowed: 10, used: 20, retryAfterSeconds: 3600 }, "over");
		expect(response.status).toBe(429);
		expect(response.headers.get("Retry-After")).toBe("3600");
		expect(await response.json()).toMatchObject({ err: "over", limit: "telemetry_spans" });
	});

	it("answers AI with 402 and the upgrade and own-key prompt", async () => {
		const response = fairUseResponse({ allowance: "assistant_messages", allowed: 50, used: 50, retryAfterSeconds: 10 }, "used");
		expect(response.status).toBe(402);
		expect(await response.json()).toMatchObject({ err: "used", upgrade: true, ownKey: true, allowed: 50 });
	});
});

describe("the billing view", () => {
	it("shows the month's usage against the plan and the telemetry state", async () => {
		mockPrisma.hostedUsage.findUnique.mockResolvedValue(
			usage({ platformAiTokens: BigInt(1234), assistantMessages: 7, telemetrySpans: BigInt(Math.round(TEAM.telemetrySpansPerMonth! * 1.1)), telemetryCountedAt: NOW })
		);
		const view = await fairUseView("org-1");
		expect(view).toMatchObject({
			platformAiTokens: { used: 1234, allowed: TEAM.platformAiTokensPerMonth },
			assistantMessages: { used: 7, allowed: TEAM.aiAssistantMessagesPerMonth },
			telemetrySpans: { allowed: TEAM.telemetrySpansPerMonth, ceiling: TEAM.telemetrySpansPerMonth! * 1.5, state: "reached", countedAt: NOW.toISOString() },
		});
	});
});
