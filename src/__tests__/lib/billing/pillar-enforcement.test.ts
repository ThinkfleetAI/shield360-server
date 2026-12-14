/**
 * @jest-environment node
 *
 * SHIELD: four-pillar billing — what runs per request and per page, in both
 * deployment modes: the Free plan cap at ingest (SaaS Free only; paid plans
 * and self-hosted never get one), protected apps counted once per app and
 * month however many replicas report (self-hosted counts nothing), computers
 * counted by host name, the per-pillar view (self-hosted: all included), and
 * the bundle refused beside a single pillar.
 */
const claimed = new Set<string>();
const mockPrisma = {
	databaseConfig: { findUnique: jest.fn(async ({ where }: any) => ({ projectId: `proj-${where.id}` })), findMany: jest.fn(async () => [] as unknown[]) },
	organisation: { findUnique: jest.fn(async () => ({ name: "Acme" })) },
	project: { findUnique: jest.fn(async ({ where }: any) => ({ organisationId: where.id === "proj-cfg-paid" ? "org-paid" : "org-free" })) },
	ingestUsageDay: { groupBy: jest.fn(), findFirst: jest.fn(async () => null) },
	protectedAppMonth: { createMany: jest.fn(async ({ data }: any) => ({ count: data.length })), count: jest.fn(async () => 0), findMany: jest.fn(async () => []) },
	collectorDevice: { findMany: jest.fn(async () => []) },
	base316UsageReport: {
		groupBy: jest.fn(async () => []),
		findFirst: jest.fn(async () => null),
		createMany: jest.fn(async ({ data }: any) => {
			const fresh = data.filter((row: any) => !claimed.has(row.idempotencyKey));
			fresh.forEach((row: any) => claimed.add(row.idempotencyKey));
			return { count: fresh.length };
		}),
	},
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
jest.mock("@/lib/base316/plan-record", () => ({ planSnapshot: (...a: unknown[]) => mockSnapshot(...a) }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false }));
const mockEmit = jest.fn(async () => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (...a: unknown[]) => (mockEmit as any)(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockListAddOns = jest.fn();
jest.mock("@/lib/base316/purchase", () => {
	const actual = jest.requireActual("@/lib/base316/purchase");
	return { ...actual, listAddOns: (...a: unknown[]) => mockListAddOns(...a) };
});
jest.mock("next-auth/next", () => ({ getServerSession: jest.fn() }));
const mockStaffMail = jest.fn(async () => true);
jest.mock("@/lib/portal/mail", () => ({ sendPortalEmail: (...a: unknown[]) => (mockStaffMail as any)(...a) }));
jest.mock("@/lib/access/platform-admin", () => ({ platformAdmins: () => new Set(["ops@shield360.test"]) }));
jest.mock("@/app/auth", () => ({ authOptions: {} }));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn() }));

import { limitsFor } from "@/lib/base316/plans";
import { ceilingView, freeCapGate, resetPlanCapState } from "@/lib/base316/plan-caps";
import { recordProtectedApps, resetProtectedAppState } from "@/lib/base316/protected-apps";
import { activeComputers, pillarUsageView } from "@/lib/base316/pillar-usage";
import { resetFairUseState } from "@/lib/base316/fair-use";
import { bundleConflictResponse } from "@/lib/base316/addon-route";
import { ingestPlanCap } from "@/lib/billing/plan-caps";
import { noteProtectedApps } from "@/lib/billing/protected-apps";
import { pillarUsage } from "@/lib/billing/pillar-usage";

const FREE = { effectivePlan: "personal", saasTier: "free", modules: ["developer", "observability"], limits: limitsFor({ plan: "personal", saasTier: "free" }) };
const TEAM = { effectivePlan: "team", saasTier: "team", modules: ["developer", "observability", "security"], limits: limitsFor({ plan: "team", saasTier: "team" }) };
const env = process.env;

beforeEach(() => {
	jest.clearAllMocks();
	process.env = { ...env, SHIELD360_EDITION: "cloud" };
	mockUsesBase316.mockReturnValue(true);
	mockSnapshot.mockImplementation(async (id: string) => (id === "org-paid" ? TEAM : FREE));
	mockPrisma.ingestUsageDay.groupBy.mockResolvedValue([{ signal: "spans", _sum: { kept: BigInt(99_990), bytes: BigInt(0) } }]);
	resetPlanCapState();
	resetProtectedAppState();
	resetFairUseState();
	claimed.clear();
	mockPrisma.base316UsageReport.groupBy.mockResolvedValue([]);
});
afterAll(() => {
	process.env = env;
});

describe("the Free plan cap at ingest", () => {
	it("gives Free its month's allowance and what the organization used, then alerts at 100% once", async () => {
		const gate = await freeCapGate("cfg-free", "traces");
		expect(gate?.cap).toEqual({ limit: 100_000, unit: "records", used: 99_990 });
		await gate!.settle({ signal: "spans", usage: new Map(), capKept: new Map(), planKept: 10, planCapped: 5 });
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "plan.free_cap_reached", organisationId: "org-free", link: "/settings/billing" }));
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "plan.free_cap_warning" }));
		mockEmit.mockClear();
		const again = await freeCapGate("cfg-free", "traces");
		// The pod's own kept counts are added to the flushed ones.
		expect(again?.cap?.used).toBe(100_000);
		await again!.settle({ signal: "spans", usage: new Map(), capKept: new Map(), planKept: 0, planCapped: 3 });
		expect(mockEmit).not.toHaveBeenCalled();
	});

	it("caps logs in bytes", async () => {
		mockPrisma.ingestUsageDay.groupBy.mockResolvedValue([{ signal: "logs", _sum: { kept: BigInt(10), bytes: BigInt(5_000) } }]);
		expect((await freeCapGate("cfg-free", "logs"))?.cap).toEqual({ limit: 1e9, unit: "bytes", used: 5_000 });
	});

	it("never caps a paid plan at its allowance: only the abuse ceiling, 10× the included amount, counted as capped_ceiling", async () => {
		const gate = await freeCapGate("cfg-paid", "traces");
		// Team includes 1M spans a month: the ceiling is 10M.
		expect(gate?.cap).toEqual({ limit: 10_000_000, unit: "records", used: 99_990, kind: "ceiling" });
		const logs = await freeCapGate("cfg-paid", "logs");
		expect(logs?.cap).toMatchObject({ limit: 100 * 1e9, unit: "bytes", kind: "ceiling" });
	});

	it("never caps self-hosted, and loads no billing code there", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect(await ingestPlanCap("cfg-free", "traces")).toBeNull();
		process.env.SHIELD360_EDITION = "cloud";
		mockUsesBase316.mockReturnValue(false);
		expect(await freeCapGate("cfg-free", "traces")).toBeNull();
		expect(mockSnapshot).not.toHaveBeenCalled();
	});

	it("fails open when the plan or the counts cannot be read", async () => {
		mockSnapshot.mockRejectedValue(new Error("down"));
		expect(await freeCapGate("cfg-free", "traces")).toBeNull();
		mockSnapshot.mockResolvedValue(FREE);
		mockPrisma.ingestUsageDay.groupBy.mockRejectedValue(new Error("db"));
		expect(await freeCapGate("cfg-free", "traces")).toBeNull();
	});
});

describe("the abuse ceiling on a paid plan", () => {
	it("tells the organization and Shield360's staff at 80% / 100% included, 50% / 90% of the ceiling and when it is hit, once each", async () => {
		mockPrisma.ingestUsageDay.groupBy.mockResolvedValue([{ signal: "spans", _sum: { kept: BigInt(9_500_000), bytes: BigInt(0) } }]);
		const gate = await freeCapGate("cfg-paid", "traces");
		await gate!.settle({ signal: "spans", usage: new Map(), capKept: new Map(), planKept: 500_000, planCapped: 10 });
		const kinds = (mockEmit.mock.calls as any[]).map((c) => `${c[0].kind}:${c[0].attributes.what}:${c[0].attributes.percent}`);
		expect(kinds).toEqual([
			"plan.included_threshold:included:80",
			"plan.included_threshold:included:100",
			"plan.ceiling_warning:ceiling:50",
			"plan.ceiling_warning:ceiling:90",
			"plan.ceiling_reached:ceiling:100",
		]);
		expect(mockStaffMail).toHaveBeenCalledTimes(5);
		expect((mockStaffMail.mock.calls[0] as any[])[0]).toEqual(["ops@shield360.test"]);
		// Another pod, or a restart: claimed already, nobody is told twice.
		mockEmit.mockClear();
		resetPlanCapState();
		const again = await freeCapGate("cfg-paid", "traces");
		await again!.settle({ signal: "spans", usage: new Map(), capKept: new Map(), planKept: 0, planCapped: 1 });
		expect(mockEmit).not.toHaveBeenCalled();
	});

	it("follows the record's own ceiling (an Enterprise contract), and none at all when it says so", async () => {
		mockSnapshot.mockResolvedValue({ ...TEAM, ingestCeilings: { spans: 50_000_000, metrics: null } });
		expect((await freeCapGate("cfg-paid", "traces"))?.cap?.limit).toBe(50_000_000);
		expect(await freeCapGate("cfg-paid", "metrics")).toBeNull();
	});

	it("runs over the subscription year on an annual plan (10× the year's allowance)", async () => {
		mockSnapshot.mockResolvedValue({ ...TEAM, saasInterval: "annual", currentPeriodEnd: new Date(Date.now() + 100 * 86_400_000) });
		mockPrisma.base316UsageReport.groupBy.mockResolvedValue([{ meter: "spans", _sum: { value: 40_000_000 } }] as never);
		const gate = await freeCapGate("cfg-paid", "traces");
		expect(gate?.cap).toMatchObject({ limit: 120_000_000, kind: "ceiling" });
		expect(gate?.cap?.used).toBe(40_000_000 + 99_990);
	});

	it("shows the ceiling on Settings → Billing once it is half used, and none for Free or self-hosted", async () => {
		mockPrisma.ingestUsageDay.groupBy.mockResolvedValue([{ signal: "spans", _sum: { kept: BigInt(10_000_000), bytes: BigInt(0) } }]);
		const view = await ceilingView("org-paid");
		expect(view).toEqual([expect.objectContaining({ signal: "spans", ceiling: 10_000_000, used: 10_000_000, reached: true })]);
		expect(await ceilingView("org-free")).toEqual([]);
		mockUsesBase316.mockReturnValue(false);
		expect(await ceilingView("org-paid")).toEqual([]);
	});
});

describe("protected apps", () => {
	it("counts an app once a month, whatever the case, however many replicas poll", async () => {
		expect(await recordProtectedApps("cfg-paid", ["Checkout"], "rasp")).toBe(1);
		expect(await recordProtectedApps("cfg-paid", ["checkout", " CHECKOUT "], "rasp")).toBe(0);
		expect(mockPrisma.protectedAppMonth.createMany).toHaveBeenCalledTimes(1);
		expect(mockPrisma.protectedAppMonth.createMany.mock.calls[0][0]).toEqual({
			data: [expect.objectContaining({ organisationId: "org-paid", appKey: "checkout", name: "Checkout", source: "rasp" })],
			skipDuplicates: true,
		});
		// Edge instances of the same app: one row (skipDuplicates in the database across pods).
		await recordProtectedApps("cfg-paid", ["shop", "shop"], "edge");
		expect(mockPrisma.protectedAppMonth.createMany.mock.calls[1][0].data).toHaveLength(1);
	});

	it("counts nothing self-hosted", async () => {
		mockUsesBase316.mockReturnValue(false);
		expect(await recordProtectedApps("cfg-paid", ["checkout"], "rasp")).toBe(0);
		process.env.SHIELD360_EDITION = "oss";
		noteProtectedApps("cfg-paid", ["checkout"], "rasp");
		await new Promise((r) => setImmediate(r));
		expect(mockPrisma.protectedAppMonth.createMany).not.toHaveBeenCalled();
	});
});

describe("computers", () => {
	it("are distinct host names of collectors and extensions active this month", async () => {
		mockPrisma.collectorDevice.findMany.mockResolvedValue([{ hostname: "Laptop-1" }, { hostname: "laptop-1" }, { hostname: "build-2" }, { hostname: "" }] as never);
		const start = new Date("2026-11-01T00:00:00Z");
		expect(await activeComputers("org-paid", start, new Date("2026-11-18T00:00:00Z"))).toBe(2);
		const where = (mockPrisma.collectorDevice.findMany.mock.calls[0] as any)[0].where;
		expect(where.kind).toEqual({ in: ["machine", "browser", "ide"] });
		expect(where.databaseConfig).toEqual({ project: { organisationId: "org-paid" } });
	});
});

describe("Settings → Billing per pillar", () => {
	it("is 'all features included' self-hosted, without reading anything", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect(await pillarUsage("org-paid")).toEqual({ mode: "self_hosted" });
		process.env.SHIELD360_EDITION = "cloud";
		mockUsesBase316.mockReturnValue(false);
		expect(await pillarUsageView("org-paid")).toEqual({ mode: "self_hosted" });
		expect(mockSnapshot).not.toHaveBeenCalled();
	});

	it("shows the plan's included amounts and the month's use on SaaS", async () => {
		mockPrisma.protectedAppMonth.count.mockResolvedValue(4);
		const view = await pillarUsageView("org-paid", new Date("2026-11-18T12:00:00Z"));
		if (view.mode !== "saas") throw new Error("saas");
		expect(view.free).toBe(false);
		const security = view.pillars.find((p) => p.id === "security")!;
		expect(security.meters[0]).toMatchObject({ id: "protectedApps", used: 4, included: 3, overageUsd: 19, state: "over" });
		expect(view.banners).toContain("protected_apps_over");
		// Organization-scoped reads.
		expect((mockPrisma.ingestUsageDay.groupBy.mock.calls[0] as any)[0].where.databaseConfig).toEqual({ project: { organisationId: "org-paid" } });
	});
});

describe("Settings → Billing on an annual plan", () => {
	it("shows the year to date against the year's allowance (monthly × 12), the month beside it, projected to the year's end", async () => {
		mockSnapshot.mockResolvedValue({ ...TEAM, saasInterval: "annual", currentPeriodEnd: new Date("2027-03-01T00:00:00Z") });
		// Reported to Base316 for earlier days of the year, plus today's meter rows.
		mockPrisma.base316UsageReport.groupBy.mockResolvedValue([{ meter: "spans", _sum: { value: 6_000_000 } }] as never);
		mockPrisma.base316UsageReport.findFirst.mockResolvedValue({ day: new Date("2026-03-01T00:00:00Z") } as never);
		const view = await pillarUsageView("org-paid", new Date("2026-09-01T00:00:00Z"));
		if (view.mode !== "saas") throw new Error("saas");
		expect(view).toMatchObject({ interval: "annual", periodStart: "2026-03-01", periodEnd: "2027-03-01" });
		const spans = view.pillars[0].meters.find((m) => m.id === "spans")!;
		// 6M of 12M + today's 99,990, half the year gone: about 12.2M by the year's end.
		expect(spans).toMatchObject({ used: 6_099_990, included: 12_000_000, monthToDate: 99_990 });
		expect(spans.projected).toBeGreaterThan(12_000_000);
		expect(spans.overageUsd).toBeGreaterThan(0);
		const where = (mockPrisma.base316UsageReport.groupBy.mock.calls[0] as any)[0].where;
		expect(where.organisationId).toBe("org-paid");
		expect(where.day.gte.toISOString()).toBe("2026-03-01T00:00:00.000Z");
	});
});

describe("the bundle beside a single pillar", () => {
	const offer = (addOn: string, attached: boolean) => ({ kind: "module", addOn, key: `extra_${addOn}_monthly`, attachment: attached ? { id: `subadd_${addOn}`, quantity: 1, scheduledQuantity: null } : null });

	it("refuses All four while a pillar is held, offering the attachments to remove", async () => {
		mockListAddOns.mockResolvedValue({ status: "ok", list: { subscriptionId: "sub", addOns: [offer("security", true), offer("cost", false)] } });
		const response = await bundleConflictResponse({ token: "t", tenant: "org" }, "extra_bundle_all_monthly");
		expect(response?.status).toBe(409);
		const body = await response!.json();
		expect(body).toMatchObject({ code: "bundle_conflict", conflicts: ["security"], attachmentIds: ["subadd_security"] });
	});

	it("refuses a pillar while All four is held, and lets other combinations through", async () => {
		mockListAddOns.mockResolvedValue({ status: "ok", list: { subscriptionId: "sub", addOns: [offer("bundle_all", true)] } });
		expect((await bundleConflictResponse({ token: "t", tenant: "org" }, "extra_engineering_monthly"))?.status).toBe(409);
		mockListAddOns.mockResolvedValue({ status: "ok", list: { subscriptionId: "sub", addOns: [offer("security", true)] } });
		expect(await bundleConflictResponse({ token: "t", tenant: "org" }, "extra_engineering_monthly")).toBeNull();
		expect(await bundleConflictResponse({ token: "t", tenant: "org" }, "extra_apps_monthly")).toBeNull();
	});
});

describe("members", () => {
	// SHIELD: four-pillar billing — unlimited users on paid plans (an abuse guard of 10,000 only);
	// Free stays one person for now; self-hosted is never limited.
	it("paid plans: a team of thousands is let in, only the abuse guard refuses", () => {
		const { PAID_MEMBER_ABUSE_GUARD, limitsFor: limits } = jest.requireActual("@/lib/base316/plans");
		expect(limits({ plan: "team", seats: 1, saasTier: "team" }).seats).toBe(PAID_MEMBER_ABUSE_GUARD);
		expect(PAID_MEMBER_ABUSE_GUARD).toBe(10_000);
		expect(limits({ plan: "personal", saasTier: "free" }).seats).toBe(1);
	});

	it("self-hosted never limits members", async () => {
		process.env.SHIELD360_EDITION = "enterprise";
		const { checkPlanLimit } = jest.requireActual("@/lib/billing/limits");
		expect(await checkPlanLimit("org-free", "seats", 50_000)).toBeNull();
	});
});
