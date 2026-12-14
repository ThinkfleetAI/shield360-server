/**
 * @jest-environment node
 *
 * SHIELD: free app protection (SaaS) — the free tool's narrower view: one
 * protected app (a second is refused with an upgrade), the monthly cap on
 * stored WAF and RASP events (storing stops, protection does not), and the
 * plan's retention on RASP rows. With Security none of it applies.
 */
type Usage = { id: string; organisationId: string; period: string; protectionEvents: bigint; protectionCappedAt: Date | null };
const mockDb = {
	settings: [] as { databaseConfigId: string; app: string; enabled: boolean; createdAt: Date }[],
	usage: new Map<string, Usage>(),
};
const mockPrisma = {
	project: { findUnique: jest.fn(async () => ({ organisationId: "org-1" })) },
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: { where: { id: string } }) => ({ projectId: where.id === "db-orphan" ? null : "proj-1" })),
		findMany: jest.fn(async () => [{ id: "db-1" }, { id: "db-2" }]),
	},
	raspSetting: {
		findMany: jest.fn(async ({ where }: { where: { databaseConfigId: { in: string[] }; enabled: boolean } }) =>
			mockDb.settings
				.filter((s) => where.databaseConfigId.in.includes(s.databaseConfigId) && s.enabled === where.enabled)
				.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())
				.map((s) => ({ app: s.app }))
		),
	},
	hostedUsage: {
		findUnique: jest.fn(async ({ where }: { where: { organisationId_period: { organisationId: string; period: string } } }) => {
			const k = where.organisationId_period;
			return mockDb.usage.get(`${k.organisationId}:${k.period}`) ?? null;
		}),
		upsert: jest.fn(async ({ where, create, update }: any) => {
			const k = `${where.organisationId_period.organisationId}:${where.organisationId_period.period}`;
			const row = mockDb.usage.get(k);
			if (!row) {
				const created = { id: `u-${k}`, protectionCappedAt: null, ...create };
				mockDb.usage.set(k, created);
				return created;
			}
			row.protectionEvents += update.protectionEvents.increment;
			return row;
		}),
		update: jest.fn(),
		updateMany: jest.fn(async ({ where, data }: any) => {
			const row = Array.from(mockDb.usage.values()).find((r) => r.id === where.id);
			if (!row || row.protectionCappedAt !== null) return { count: 0 };
			row.protectionCappedAt = data.protectionCappedAt;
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
jest.mock("@/lib/base316/config", () => ({ usesBase316: () => true }));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false }));
const mockSnapshot = jest.fn();
jest.mock("@/lib/base316/plan-record", () => ({ planSnapshot: (...a: unknown[]) => mockSnapshot(...a) }));
const mockModules = { security: false };
jest.mock("@/lib/modules/entitlements", () => ({ holdsModule: jest.fn(async (_o: string, module: string) => module === "security" && mockModules.security) }));
jest.mock("@/lib/modules/enforcement", () => ({ narrowedModuleFor: jest.fn(async () => (mockModules.security ? null : "security")) }));
const mockEmit = jest.fn(async () => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (...a: unknown[]) => (mockEmit as any)(...a) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { limitsFor } from "@/lib/base316/plans";
import { resetFairUseState } from "@/lib/base316/fair-use";
import { freeProtectionView, protectionEventGate, protectionRetentionDays, refuseUnprotectedApp, resetAppProtectionState } from "@/lib/base316/app-protection";
import { capRecords, capWafEvents, countWafEvents, withPlanRetention } from "@/lib/billing/app-protection-events";

const NOW = new Date("2026-11-08T12:00:00Z");
const req = (path = "/api/app-security/rasp", method = "PUT") => new Request(`http://x${path}`, { method });
const freeLimits = () => limitsFor({ plan: "personal", saasTier: "free" });
const setting = (app: string, enabled = true, at = "2026-11-01T00:00:00Z", databaseConfigId = "db-1") =>
	mockDb.settings.push({ app, enabled, databaseConfigId, createdAt: new Date(at) });

beforeEach(() => {
	mockDb.settings = [];
	mockDb.usage = new Map();
	mockModules.security = false;
	mockSnapshot.mockReset();
	mockSnapshot.mockResolvedValue({ limits: freeLimits() });
	mockEmit.mockClear();
	resetAppProtectionState();
	resetFairUseState();
});

describe("one protected app", () => {
	it("lets the first app be protected, and the same app again", async () => {
		expect(await refuseUnprotectedApp(req(), "org-1", "checkout")).toBeNull();
		setting("checkout");
		expect(await refuseUnprotectedApp(req(), "org-1", "checkout")).toBeNull();
		expect(await refuseUnprotectedApp(req(), "org-1", "Checkout")).toBeNull();
	});

	it("refuses a second app with a clear upgrade message", async () => {
		setting("checkout");
		const refused = await refuseUnprotectedApp(req(), "org-1", "billing");
		expect(refused?.status).toBe(402);
		const body = await refused!.json();
		expect(body).toMatchObject({ code: "app_protection_limit", allowed: 1, apps: ["checkout"], upgrade: true });
		expect(body.err).toContain("1 app (checkout)");
		expect(body.err).toMatch(/Upgrade/);
	});

	it("counts across the organization's environments, and a switched-off app frees its place", async () => {
		setting("checkout", true, "2026-11-01T00:00:00Z", "db-2");
		expect((await refuseUnprotectedApp(req(), "org-1", "billing"))?.status).toBe(402);
		mockDb.settings[0].enabled = false;
		expect(await refuseUnprotectedApp(req(), "org-1", "billing")).toBeNull();
	});

	it("follows the plan's production apps (Team: three)", async () => {
		mockSnapshot.mockResolvedValue({ limits: limitsFor({ plan: "team", saasTier: "team" }) });
		setting("a");
		setting("b");
		expect(await refuseUnprotectedApp(req(), "org-1", "c")).toBeNull();
		setting("c");
		expect((await refuseUnprotectedApp(req(), "org-1", "d"))?.status).toBe(402);
	});

	it("never applies with Security", async () => {
		mockModules.security = true;
		setting("checkout");
		expect(await refuseUnprotectedApp(req(), "org-1", "billing")).toBeNull();
		expect(await freeProtectionView(req("/api/application-security/protection", "GET"), "org-1", NOW)).toBeNull();
	});

	it("says what Free includes on the protection overview", async () => {
		setting("checkout");
		const view = await freeProtectionView(req("/api/application-security/protection", "GET"), "org-1", NOW);
		expect(view).toEqual({
			limit: 1,
			apps: ["checkout"],
			retentionDays: 7,
			events: { allowed: 100_000, used: 0, capped: false, resetsAt: "2026-12-01T00:00:00.000Z" },
		});
	});
});

describe("the monthly event cap", () => {
	it("stores events up to the cap, then stops storing and says so once", async () => {
		mockSnapshot.mockResolvedValue({ limits: { ...freeLimits(), protectionEventsPerMonth: 10 } });
		const gate = await protectionEventGate("db-1", NOW, mockEmit as any);
		expect(gate).not.toBeNull();
		expect(await gate!(6)).toBe(6);
		expect(await gate!(6)).toBe(4);
		expect(mockEmit).toHaveBeenCalledTimes(1);
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "fair_use.protection_events_capped", link: "/waf-rasp" }));
		expect(await gate!(5)).toBe(0);
		expect(await gate!(5)).toBe(0);
		expect(mockEmit).toHaveBeenCalledTimes(1);
		expect(Number(mockDb.usage.get("org-1:2026-11")!.protectionEvents)).toBe(10);
		const view = await freeProtectionView(req("/api/application-security/protection", "GET"), "org-1", NOW);
		expect(view?.events).toMatchObject({ allowed: 10, used: 10, capped: true });
	});

	it("is not applied with Security, nor where the plan has no cap", async () => {
		mockModules.security = true;
		expect(await protectionEventGate("db-1", NOW)).toBeNull();
		mockModules.security = false;
		resetAppProtectionState();
		mockSnapshot.mockResolvedValue({ limits: { ...freeLimits(), protectionEventsPerMonth: null } });
		expect(await protectionEventGate("db-1", NOW)).toBeNull();
		expect(await protectionEventGate("db-orphan", NOW)).toBeNull();
	});

	it("drops only events past the cap: RASP reports that are not events, and WAF spans, stay", async () => {
		mockSnapshot.mockResolvedValue({ limits: { ...freeLimits(), protectionEventsPerMonth: 2 } });
		const gate = (await protectionEventGate("db-1", NOW, mockEmit as any))!;
		const records = [
			{ name: "shield360.rasp.event", id: 1 },
			{ name: "shield360.rasp.component", id: 2 },
			{ name: "shield360.rasp.event", id: 3 },
			{ name: "shield360.rasp.event", id: 4 },
		];
		const { kept, capped } = await capRecords(records, (r) => r.name === "shield360.rasp.event", gate);
		expect(kept.map((r) => r.id)).toEqual([1, 2, 3]);
		expect(capped).toBe(1);

		const traces = {
			resourceSpans: [
				{
					scopeSpans: [
						{
							spans: [
								{ name: "GET /", events: [{ name: "shield360.edge.event" }, { name: "other" }] },
								{ name: "POST /login", events: [{ name: "shield360.edge.event" }] },
							],
						},
					],
				},
			],
		};
		expect(countWafEvents(traces)).toBe(2);
		expect(await capWafEvents(traces, gate)).toBe(2);
		const spans = traces.resourceSpans[0].scopeSpans[0].spans;
		expect(spans).toHaveLength(2);
		expect(spans[0].events).toEqual([{ name: "other" }]);
		expect(spans[1].events).toEqual([]);
	});
});

describe("retention", () => {
	it("keeps RASP rows for the plan's retention on the free tool, and leaves the tenant's periods with Security", async () => {
		expect(await protectionRetentionDays("db-1")).toBe(7);
		mockModules.security = true;
		resetAppProtectionState();
		expect(await protectionRetentionDays("db-1")).toBeNull();
		expect(withPlanRetention({ events: 30, snippets: 7, components: 90 }, 7)).toEqual({ events: 7, snippets: 7, components: 7 });
		expect(withPlanRetention({ events: 3, snippets: 1, components: 90 }, 7)).toEqual({ events: 3, snippets: 1, components: 7 });
		expect(withPlanRetention({ events: 30, snippets: 7, components: 90 }, null)).toEqual({ events: 30, snippets: 7, components: 90 });
	});
});
