/**
 * @jest-environment node
 *
 * SHIELD: app limits (SaaS) — the hosted plan's production apps at ingest:
 * under the limit a new app is admitted and counted; at the limit a new app's
 * AI spans are refused while counted apps keep reporting; app add-ons raise
 * the limit; Enterprise (unlimited) and self-hosted are never gated; other
 * environments are never refused; two new apps racing at limit − 1 admit
 * exactly one; the refusal alert is raised once per app per month.
 *
 * The database is in memory. Its advisory lock is modelled as the real one
 * behaves: pg_advisory_xact_lock blocks until the holder's transaction ends.
 * Every read and write yields, so without the lock two admissions interleave.
 */
type Admission = { id: string; organisationId: string; month: string; appKey: string; name: string; source: string; admittedAt: Date };
type Refusal = {
	id: string;
	organisationId: string;
	month: string;
	appKey: string;
	name: string;
	refusedSpans: bigint;
	firstRefusedAt: Date;
	lastRefusedAt: Date;
	alertedAt: Date | null;
};

const db = { admissions: [] as Admission[], refusals: [] as Refusal[], snapshots: new Map<string, { apps: unknown }>() };
let seq = 0;
const tick = () => new Promise((resolve) => setImmediate(resolve));
const unique = () => Object.assign(new Error("Unique constraint failed"), { code: "P2002" });
const byKey = (where: { organisationId_month_appKey: { organisationId: string; month: string; appKey: string } }) => (row: { organisationId: string; month: string; appKey: string }) =>
	row.organisationId === where.organisationId_month_appKey.organisationId &&
	row.month === where.organisationId_month_appKey.month &&
	row.appKey === where.organisationId_month_appKey.appKey;
const inMonth = (where: { organisationId: string; month: string }) => (row: { organisationId: string; month: string }) =>
	row.organisationId === where.organisationId && row.month === where.month;

const appAdmission = {
	findMany: jest.fn(async ({ where }: any) => {
		await tick();
		return db.admissions.filter(inMonth(where)).sort((a, b) => a.admittedAt.getTime() - b.admittedAt.getTime());
	}),
	findUnique: jest.fn(async ({ where }: any) => {
		await tick();
		return db.admissions.find(byKey(where)) ?? null;
	}),
	count: jest.fn(async ({ where }: any) => {
		await tick();
		return db.admissions.filter(inMonth(where)).length;
	}),
	create: jest.fn(async ({ data }: any) => {
		await tick();
		if (db.admissions.some((r) => r.organisationId === data.organisationId && r.month === data.month && r.appKey === data.appKey)) throw unique();
		const row = { id: `a${++seq}`, admittedAt: new Date(), source: "ingest", ...data };
		db.admissions.push(row);
		return row;
	}),
	createMany: jest.fn(async ({ data }: any) => {
		await tick();
		let count = 0;
		for (const row of data) {
			if (db.admissions.some((r) => r.organisationId === row.organisationId && r.month === row.month && r.appKey === row.appKey)) continue;
			db.admissions.push({ id: `a${++seq}`, admittedAt: new Date(), ...row });
			count += 1;
		}
		return { count };
	}),
};

const appRefusal = {
	upsert: jest.fn(async ({ where, create, update }: any) => {
		await tick();
		const row = db.refusals.find(byKey(where));
		if (row) {
			row.refusedSpans += update.refusedSpans.increment;
			row.lastRefusedAt = update.lastRefusedAt;
			return { ...row };
		}
		const created = { id: `r${++seq}`, alertedAt: null, ...create };
		db.refusals.push(created);
		return { ...created };
	}),
	update: jest.fn(),
	updateMany: jest.fn(async ({ where, data }: any) => {
		await tick();
		const row = db.refusals.find((r) => r.id === where.id && r.alertedAt === null);
		if (!row) return { count: 0 };
		row.alertedAt = data.alertedAt;
		return { count: 1 };
	}),
	findMany: jest.fn(async ({ where }: any) => db.refusals.filter(inMonth(where))),
};

const locks = new Map<string, Promise<void>>();
const lockCalls: string[] = [];
const mockPrisma = {
	project: { findUnique: jest.fn(async ({ where }: any) => ({ organisationId: where.id === "proj-b" ? "org-b" : "org-a" })) },
	usageSnapshot: { findUnique: jest.fn(async ({ where }: any) => db.snapshots.get(where.id) ?? null) },
	appAdmission,
	appRefusal,
	$transaction: jest.fn(async (fn: (tx: unknown) => Promise<unknown>) => {
		let release: (() => void) | undefined;
		const tx = {
			appAdmission,
			// pg_advisory_xact_lock(hashtext(key)): waits for the holder, held until the transaction ends.
			$executeRaw: async (_strings: TemplateStringsArray, key: string) => {
				lockCalls.push(key);
				const previous = locks.get(key) ?? Promise.resolve();
				const mine = new Promise<void>((resolve) => (release = resolve));
				locks.set(key, previous.then(() => mine));
				await previous;
				return 1;
			},
		};
		try {
			return await fn(tx);
		} finally {
			release?.();
		}
	}),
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

import { limitsFor } from "@/lib/base316/plans";
import { resetFairUseState } from "@/lib/base316/fair-use";
import { admitApp, appLimitGate, appLimitsView, recordRefusal, resetAppLimitState } from "@/lib/base316/app-limits";
import { appTraceGate } from "@/lib/billing/app-limits";

const MONTH = new Date().toISOString().slice(0, 7);
const kv = (key: string, value: string) => ({ key, value: { stringValue: value } });
const ai = () => ({ name: "chat", attributes: [kv("gen_ai.request.model", "gpt-4o")] });
const plain = () => ({ name: "GET /", attributes: [kv("http.request.method", "GET")] });
const group = (service: string, environment: string, spans: unknown[]) => ({
	resource: { attributes: [kv("service.name", service), kv("deployment.environment", environment)] },
	scopeSpans: [{ scope: { name: "sdk" }, spans }],
});
const exportOf = (...groups: unknown[]) => ({ resourceSpans: groups }) as Record<string, unknown>;
const database = { id: "db-a", projectId: "proj-a", environment: "production" };

// SHIELD: four-pillar billing — what applies now: Free is Personal; a paid tier is Team.
const plan = (limits: ReturnType<typeof limitsFor>, saasTier: "free" | "team" | "business" | null = "free") => ({
	limits,
	saasTier,
	effectivePlan: saasTier === "free" ? "personal" : saasTier ? "team" : "enterprise",
});
const FREE = plan(limitsFor({ plan: "personal" }));
// Team (3 apps) with one app add-on: Base316's effective allowances say 4.
const TEAM_PLUS_ONE = plan(limitsFor({ plan: "team", saasTier: "team", storedAllowances: { productionApps: 4 } }), "team");
const ENTERPRISE = plan(limitsFor({ plan: "enterprise" }), null);

const admit = (names: string[]) => {
	for (const name of names) db.admissions.push({ id: `a${++seq}`, organisationId: "org-a", month: MONTH, appKey: name, name, source: "ingest", admittedAt: new Date() });
};

beforeEach(() => {
	jest.clearAllMocks();
	db.admissions = [];
	db.refusals = [];
	db.snapshots.clear();
	locks.clear();
	lockCalls.length = 0;
	mockUsesBase316.mockReturnValue(true);
	mockSnapshot.mockResolvedValue(FREE);
	resetFairUseState();
	resetAppLimitState();
});

describe("under the limit", () => {
	it("admits a new production app and counts it", async () => {
		const gate = await appLimitGate(database);
		const request = exportOf(group("checkout", "production", [ai()]));
		const result = await gate!.apply(request);
		expect(result).toEqual({ refusedApps: [], dropped: 0, kept: 0, limit: 1, used: 1 });
		expect(db.admissions.map((a) => a.appKey)).toEqual(["checkout"]);
		expect(lockCalls).toEqual([`shield360.app-limits.org-a.${MONTH}`]);
		// Counted: the next export is a map lookup, no transaction.
		await gate!.apply(exportOf(group("Checkout", "production", [ai()])));
		expect(mockPrisma.$transaction).toHaveBeenCalledTimes(1);
	});
});

describe("at the limit", () => {
	it("refuses a new app's AI spans and keeps the counted app's", async () => {
		admit(["checkout"]);
		const gate = await appLimitGate(database);
		const request = exportOf(group("checkout", "production", [ai(), plain()]), group("search", "production", [ai(), plain()]));
		const result = await gate!.apply(request);
		expect(result).toEqual({ refusedApps: ["search"], dropped: 1, kept: 3, limit: 1, used: 1 });
		const groups = request.resourceSpans as { scopeSpans: { spans: unknown[] }[] }[];
		expect(groups[0].scopeSpans[0].spans).toHaveLength(2);
		// The refused app's non-AI span cannot make it count, so it stays.
		expect(groups[1].scopeSpans[0].spans).toEqual([plain()]);
		expect(db.admissions.map((a) => a.appKey)).toEqual(["checkout"]);
		expect(db.refusals).toEqual([expect.objectContaining({ appKey: "search", refusedSpans: BigInt(1) })]);
	});

	it("keeps an app the usage job already counted this month, beyond the limit", async () => {
		db.snapshots.set(`org-a:${MONTH}`, { apps: [{ name: "checkout", calls: 10 }, { name: "legacy", calls: 3 }] });
		const gate = await appLimitGate(database);
		const result = await gate!.apply(exportOf(group("legacy", "production", [ai()]), group("new-app", "production", [ai()])));
		expect(result.refusedApps).toEqual(["new-app"]);
		expect(result.used).toBe(2);
		expect(db.admissions.map((a) => [a.appKey, a.source])).toEqual([
			["checkout", "meter"],
			["legacy", "meter"],
		]);
	});

	it("never refuses another environment, or an app with no AI spans", async () => {
		admit(["checkout"]);
		const gate = await appLimitGate(database);
		const request = exportOf(group("search", "staging", [ai()]), group("web", "production", [plain()]));
		expect(await gate!.apply(request)).toEqual(expect.objectContaining({ dropped: 0, refusedApps: [] }));
		expect(db.admissions).toHaveLength(1);
		expect(mockPrisma.$transaction).not.toHaveBeenCalled();
	});

	it("never refuses where the key's environment is not production and the SDK sets none", async () => {
		admit(["checkout"]);
		const gate = await appLimitGate({ ...database, environment: "staging" });
		const request = exportOf({ resource: { attributes: [kv("service.name", "search")] }, scopeSpans: [{ spans: [ai()] }] });
		expect((await gate!.apply(request)).dropped).toBe(0);
	});
});

describe("what the plan allows", () => {
	// SHIELD: four-pillar billing — Engineering is usage-based: no per-app limit on a paid plan.
	it("a paid plan never limits apps, however many report", async () => {
		mockSnapshot.mockResolvedValue(TEAM_PLUS_ONE);
		admit(["a", "b", "c", "d", "e"]);
		expect(await appLimitGate(database)).toBeNull();
		mockSnapshot.mockResolvedValue(plan(limitsFor({ plan: "team", saasTier: "business" }), "business"));
		expect(await appLimitGate(database)).toBeNull();
		expect(mockPrisma.$transaction).not.toHaveBeenCalled();
	});

	it("Enterprise without a contract limit is never gated", async () => {
		mockSnapshot.mockResolvedValue(ENTERPRISE);
		expect(await appLimitGate(database)).toBeNull();
	});

	it("self-hosted (no Base316) is never gated, and the neutral gate is absent outside the cloud edition", async () => {
		mockUsesBase316.mockReturnValue(false);
		expect(await appLimitGate(database)).toBeNull();
		mockUsesBase316.mockReturnValue(true);
		const previous = process.env.SHIELD360_EDITION;
		process.env.SHIELD360_EDITION = "enterprise";
		try {
			expect(await appTraceGate(database)).toBeNull();
		} finally {
			process.env.SHIELD360_EDITION = previous;
		}
	});

	it("fails open when admitting cannot be decided", async () => {
		mockPrisma.$transaction.mockRejectedValueOnce(new Error("database down"));
		const gate = await appLimitGate(database);
		expect((await gate!.apply(exportOf(group("checkout", "production", [ai()])))).dropped).toBe(0);
	});
});

describe("racing", () => {
	it("two new apps' first spans at once, at limit − 1, admit exactly one", async () => {
		mockSnapshot.mockResolvedValue(plan(limitsFor({ plan: "team", saasTier: "team" }), "team")); // 3 apps
		admit(["a", "b"]);
		// Two pods: neither has the other's state.
		const [one, two] = await Promise.all([admitApp("org-a", MONTH, { key: "c", name: "c" }, 3), admitApp("org-a", MONTH, { key: "d", name: "d" }, 3)]);
		expect([one, two].filter(Boolean)).toHaveLength(1);
		expect(db.admissions).toHaveLength(3);
		expect(lockCalls).toEqual([`shield360.app-limits.org-a.${MONTH}`, `shield360.app-limits.org-a.${MONTH}`]);
	});

	it("the same through two gates, and the loser's spans are refused", async () => {
		mockSnapshot.mockResolvedValue(plan(limitsFor({ plan: "personal", saasTier: "free", storedAllowances: { productionApps: 3 } })));
		admit(["a", "b"]);
		const first = await appLimitGate(database);
		resetAppLimitState();
		const second = await appLimitGate(database);
		const [x, y] = await Promise.all([
			first!.apply(exportOf(group("c", "production", [ai()]))),
			second!.apply(exportOf(group("d", "production", [ai()]))),
		]);
		expect(x.dropped + y.dropped).toBe(1);
		expect(db.admissions).toHaveLength(3);
	});

	it("the same new app twice at once is admitted once", async () => {
		const [one, two] = await Promise.all([admitApp("org-a", MONTH, { key: "c", name: "c" }, 1), admitApp("org-a", MONTH, { key: "c", name: "c" }, 1)]);
		expect([one, two]).toEqual([true, true]);
		expect(db.admissions).toHaveLength(1);
	});
});

describe("the refusal alert", () => {
	it("is raised once per app per month", async () => {
		const t0 = new Date(`${MONTH}-10T00:00:00Z`);
		await recordRefusal("org-a", MONTH, { key: "search", name: "search" }, 2, 1, t0);
		await recordRefusal("org-a", MONTH, { key: "search", name: "search" }, 3, 1, new Date(t0.getTime() + 60_000));
		await recordRefusal("org-a", MONTH, { key: "other", name: "other" }, 1, 1, new Date(t0.getTime() + 120_000));
		await recordRefusal("org-a", "2099-01", { key: "search", name: "search" }, 1, 1, new Date("2099-01-02T00:00:00Z"));
		expect(mockEmit).toHaveBeenCalledTimes(3);
		expect(mockEmit).toHaveBeenNthCalledWith(
			1,
			expect.objectContaining({ kind: "usage.app_refused", severity: "warning", link: "/settings/billing", dedupeKey: `usage:app_refused:${MONTH}:search` })
		);
		expect(db.refusals.find((r) => r.appKey === "search" && r.month === MONTH)?.refusedSpans).toBe(BigInt(5));
	});

	it("counts within the flush interval in memory, written with the next flush", async () => {
		const t0 = new Date(`${MONTH}-10T00:00:00Z`);
		await recordRefusal("org-a", MONTH, { key: "search", name: "search" }, 2, 1, t0);
		await recordRefusal("org-a", MONTH, { key: "search", name: "search" }, 4, 1, new Date(t0.getTime() + 1_000));
		expect(appRefusal.upsert).toHaveBeenCalledTimes(1);
		await recordRefusal("org-a", MONTH, { key: "search", name: "search" }, 1, 1, new Date(t0.getTime() + 20_000));
		expect(db.refusals[0].refusedSpans).toBe(BigInt(7));
	});
});

describe("Settings → Billing", () => {
	it("is null on a paid plan: its apps are not limited", async () => {
		mockSnapshot.mockResolvedValue(TEAM_PLUS_ONE);
		expect(await appLimitsView("org-a")).toBeNull();
	});

	it("lists the counted apps, and the refused ones not counted since", async () => {
		mockSnapshot.mockResolvedValue(plan(limitsFor({ plan: "personal", saasTier: "free", storedAllowances: { productionApps: 4 } })));
		admit(["checkout"]);
		const now = new Date();
		db.refusals.push(
			{ id: "r1", organisationId: "org-a", month: MONTH, appKey: "search", name: "search", refusedSpans: BigInt(9), firstRefusedAt: now, lastRefusedAt: now, alertedAt: now },
			// Refused earlier, counted since the add-on: no longer refused.
			{ id: "r2", organisationId: "org-a", month: MONTH, appKey: "checkout", name: "checkout", refusedSpans: BigInt(1), firstRefusedAt: now, lastRefusedAt: now, alertedAt: now }
		);
		const view = await appLimitsView("org-a");
		expect(view).toEqual(
			expect.objectContaining({ month: MONTH, limit: 4, used: 1, tier: "free", addOnsAvailable: false, refused: [expect.objectContaining({ name: "search", refusedSpans: 9 })] })
		);
		expect(view!.apps.map((a) => a.name)).toEqual(["checkout"]);
	});

	it("is null outside the hosted SaaS, and on Free offers an upgrade rather than add-ons", async () => {
		expect((await appLimitsView("org-a"))?.addOnsAvailable).toBe(false);
		mockUsesBase316.mockReturnValue(false);
		expect(await appLimitsView("org-a")).toBeNull();
	});
});
