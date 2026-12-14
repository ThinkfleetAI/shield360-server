/**
 * @jest-environment node
 *
 * SHIELD: Shield360 Bot Check (SaaS) — the plan's sites (one more is refused
 * with an upgrade) and checks a month: alerts at 90% and 100%, siteverify
 * still answered past the allowance, refused only above the hard ceiling.
 */
type Usage = {
	id: string;
	organisationId: string;
	period: string;
	botCheckVerifications: bigint;
	botCheckWarnedAt: Date | null;
	botCheckReachedAt: Date | null;
	botCheckCeilingAt: Date | null;
};
const mockDb = { sites: 0, usage: new Map<string, Usage>(), uses: true };
const key = (w: { organisationId: string; period: string }) => `${w.organisationId}:${w.period}`;
const mockPrisma = {
	project: { findUnique: jest.fn(async () => ({ organisationId: "org-1" })) },
	databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj-1" })) },
	botCheckSite: { count: jest.fn(async () => mockDb.sites) },
	hostedUsage: {
		findUnique: jest.fn(async ({ where }: any) => mockDb.usage.get(key(where.organisationId_period)) ?? null),
		upsert: jest.fn(async ({ where, create, update }: any) => {
			const k = key(where.organisationId_period);
			const row = mockDb.usage.get(k);
			if (!row) {
				const created = { id: `u-${k}`, botCheckWarnedAt: null, botCheckReachedAt: null, botCheckCeilingAt: null, ...create };
				mockDb.usage.set(k, created);
				return created;
			}
			row.botCheckVerifications += update.botCheckVerifications.increment;
			return row;
		}),
		update: jest.fn(),
		updateMany: jest.fn(async ({ where, data }: any) => {
			const row = Array.from(mockDb.usage.values()).find((r) => r.id === where.id);
			const column = Object.keys(data)[0] as keyof Usage;
			if (!row || row[column] !== null) return { count: 0 };
			(row as any)[column] = data[column];
			return { count: 1 };
		}),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => mockDb.uses }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false }));
const mockSnapshot = jest.fn();
jest.mock("@/lib/base316/plan-record", () => ({ planSnapshot: (...a: unknown[]) => mockSnapshot(...a) }));
const mockEmit = jest.fn(async () => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (...a: unknown[]) => (mockEmit as any)(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { limitsFor } from "@/lib/base316/plans";
import { resetFairUseState } from "@/lib/base316/fair-use";
import { allowanceView, chargeVerification, refuseExtraSite, resetBotCheckAllowanceState } from "@/lib/base316/bot-check";

const NOW = new Date("2026-11-08T12:00:00Z");
const freeLimits = () => limitsFor({ plan: "personal", saasTier: "free" });
const settle = async () => {
	for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r));
};
const charge = () => chargeVerification("db-1", NOW, mockEmit as any);
async function chargeMany(n: number) {
	const out = [];
	for (let i = 0; i < n; i++) out.push(await charge());
	await settle();
	return out;
}
const stored = () => Number(mockDb.usage.get("org-1:2026-11")?.botCheckVerifications ?? 0);
const alertKinds = () => (mockEmit.mock.calls as any[]).map((c) => c[0].kind);

beforeEach(() => {
	mockDb.sites = 0;
	mockDb.usage = new Map();
	mockDb.uses = true;
	mockSnapshot.mockReset();
	mockSnapshot.mockResolvedValue({ limits: freeLimits() });
	mockEmit.mockClear();
	mockPrisma.hostedUsage.upsert.mockClear();
	resetBotCheckAllowanceState();
	resetFairUseState();
});

describe("plan defaults", () => {
	it("gives Free 10 sites and 1M checks, and leaves Enterprise unlimited", () => {
		expect(freeLimits()).toMatchObject({ botCheckSites: 10, botCheckVerificationsPerMonth: 1_000_000 });
		expect(limitsFor({ plan: "team", saasTier: "business" })).toMatchObject({ botCheckSites: 100, botCheckVerificationsPerMonth: 100_000_000 });
		expect(limitsFor({ plan: "enterprise" })).toMatchObject({ botCheckSites: null, botCheckVerificationsPerMonth: null });
	});

	it("takes Base316's numbers over the defaults", () => {
		const limits = limitsFor({ plan: "personal", saasTier: "free", storedAllowances: { botCheckSites: 3, botCheckVerificationsPerMonth: 5_000 } });
		expect(limits).toMatchObject({ botCheckSites: 3, botCheckVerificationsPerMonth: 5_000 });
	});
});

describe("sites", () => {
	it("allows sites up to the plan's count and refuses the next with an upgrade", async () => {
		mockDb.sites = 9;
		expect(await refuseExtraSite("org-1")).toBeNull();
		mockDb.sites = 10;
		const refused = await refuseExtraSite("org-1");
		expect(refused?.status).toBe(402);
		const body = await refused!.json();
		expect(body).toMatchObject({ code: "bot_check_limit", limit: "bot_check_sites", allowed: 10, upgrade: true });
		expect(body.err).toMatch(/10 Bot Check sites.*Upgrade/);
	});

	it("refuses nothing without a limit or off the SaaS", async () => {
		mockDb.sites = 500;
		mockSnapshot.mockResolvedValue({ limits: limitsFor({ plan: "enterprise" }) });
		expect(await refuseExtraSite("org-1")).toBeNull();
		mockSnapshot.mockResolvedValue({ limits: freeLimits() });
		mockDb.uses = false;
		expect(await refuseExtraSite("org-1")).toBeNull();
	});
});

describe("checks a month", () => {
	beforeEach(() => {
		// warn 135, allowance 150, ceiling 225
		mockSnapshot.mockResolvedValue({ limits: { ...freeLimits(), botCheckVerificationsPerMonth: 150 } });
	});

	it("writes the count in batches, not once per call", async () => {
		await chargeMany(199);
		expect(mockPrisma.hostedUsage.upsert).not.toHaveBeenCalled();
		await chargeMany(1);
		expect(stored()).toBe(200);
		expect(mockPrisma.hostedUsage.upsert).toHaveBeenCalledTimes(1);
	});

	it("keeps answering past the allowance, alerts once, and refuses above the ceiling", async () => {
		const first = await chargeMany(200);
		expect(first.every((c) => c.allowed)).toBe(true);
		// 200 of 150: past the allowance, below the ceiling. One alert, the highest crossed.
		expect(alertKinds()).toEqual(["fair_use.bot_check_reached"]);
		const more = await chargeMany(25);
		expect(more.every((c) => c.allowed)).toBe(true);
		const refused = await charge();
		expect(refused).toEqual({ allowed: false, retryAfter: 3_600 });
		await settle();
		expect(stored()).toBe(225);
		expect(alertKinds()).toEqual(["fair_use.bot_check_reached", "fair_use.bot_check_ceiling"]);
		const alert = (mockEmit.mock.calls as any[])[1][0];
		expect(alert).toMatchObject({ organisationId: "org-1", severity: "critical", link: "/bot-check?tab=analytics", dedupeKey: "fair_use:bot_check:2026-11:botCheckCeilingAt" });
		// Still refused, and no second ceiling alert.
		expect((await charge()).allowed).toBe(false);
		await settle();
		expect(alertKinds()).toHaveLength(2);
	});

	it("starts from what other pods stored, and counts again next month", async () => {
		mockDb.usage.set("org-1:2026-11", { id: "u1", organisationId: "org-1", period: "2026-11", botCheckVerifications: BigInt(225), botCheckWarnedAt: null, botCheckReachedAt: null, botCheckCeilingAt: null });
		expect((await charge()).allowed).toBe(false);
		expect((await chargeVerification("db-1", new Date("2026-12-01T00:00:01Z"), mockEmit as any)).allowed).toBe(true);
	});

	it("allows every call when unlimited, off the SaaS, or when the plan cannot be read", async () => {
		mockSnapshot.mockResolvedValue({ limits: limitsFor({ plan: "enterprise" }) });
		expect((await charge()).allowed).toBe(true);
		mockSnapshot.mockResolvedValue(null);
		resetFairUseState();
		expect((await charge()).allowed).toBe(true);
		mockDb.uses = false;
		expect((await charge()).allowed).toBe(true);
		expect(mockPrisma.hostedUsage.upsert).not.toHaveBeenCalled();
	});

	it("shows usage, including calls not yet written", async () => {
		mockDb.sites = 2;
		await chargeMany(10);
		expect(await allowanceView("org-1", NOW)).toEqual({
			sites: { used: 2, limit: 10 },
			checks: { used: 10, allowed: 150, over: false, refused: false, resetsAt: "2026-12-01T00:00:00.000Z" },
		});
	});
});
