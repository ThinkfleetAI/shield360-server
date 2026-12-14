/**
 * @jest-environment node
 *
 * SHIELD: business command centers — Finance. Every figure is one the ledger
 * (or another existing read) already gives, labelled; spikes, unowned spend
 * and the forecast are worked out the same way each time; only the caller's
 * own database config is read, and the organisation's projects only for a
 * reader who may see them all.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { ackKey } from "@/lib/platform/command-center/acknowledgements";
import { clearCommandCenterCache } from "@/lib/platform/command-center/cache";
import {
	budgetRow,
	detectSpikes,
	financeCommandCenter,
	forecastMonthEnd,
	projectRows,
	rankSpikes,
	unownedSpend,
	type FinanceReadDeps,
} from "@/lib/platform/command-center/finance";

const CALLER = { organisationId: "org-a", projectId: "proj-a", databaseConfigId: "cfg-a", userId: "u1", canManage: true };
const NOW = new Date("2026-11-17T12:00:00Z");
const PERIOD = { key: "2026-11", start: new Date("2026-11-01T00:00:00Z"), end: new Date("2026-12-01T00:00:00Z"), days: Array.from({ length: 30 }, (_, i) => `2026-11-${String(i + 1).padStart(2, "0")}`) };

const breakdown = (rows: { key: string; charged: number; total?: number }[]) => ({
	rows: rows.map((r) => ({ key: r.key, chargedCost: r.charged, withSubscriptions: r.total ?? r.charged, responses: 1, tokens: 1, coveredValue: 0, untrackedValue: 0, seatCost: 0, withoutSubscriptions: 0, unpricedResponses: 0 })),
	distinct: rows.length,
});

const report = (models: { key: string; charged: number }[], shadow: unknown[] = []) =>
	({
		totals: {},
		byModel: breakdown(models),
		byTool: breakdown([]),
		byDepartment: breakdown([]),
		byPerson: breakdown([]),
		shadow: { items: shadow, summary: {} },
	}) as never;

const LEDGER = {
	window: { start: PERIOD.start.toISOString(), end: NOW.toISOString(), zone: "UTC" },
	currency: "USD",
	otherCurrencies: [],
	total: 1000,
	previousTotal: 800,
	estimated: 250,
	billedShare: 0.75,
	parts: [],
	excluded: [],
	planValue: { covered: 0, untracked: 0, seatCost: 0 },
	waste: { unassignedSeatCost: 120, idleSeats: 2, idleSeatMonthlyCost: 60 },
	byVendor: [
		{ key: "openai", label: "openai", amount: 700, estimated: 0 },
		{ key: "anthropic", label: "anthropic", amount: 300, estimated: 250 },
	],
	byDepartment: [
		{ key: "Sales", label: "Sales", amount: 400, estimated: 0 },
		{ key: "R&D", label: "R&D", amount: 200, estimated: 0 },
	],
	byPerson: [],
	byKey: [{ key: "key-1", label: "Prod key", amount: 90, estimated: 0 }],
	byApplication: [],
	byCustomer: [],
	unattributed: 400,
	freshness: { lastBillDay: null, unpricedResponses: 0, unpricedModels: [] },
	checks: { partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true, applicationsMatchUsage: true, customersMatchApplications: true },
};

const forecast = {
	periodKey: "2026-11",
	periodStart: PERIOD.start.toISOString(),
	periodEnd: PERIOD.end.toISOString(),
	timeZone: "UTC",
	spent: { charged: 500, total: 900 },
	forecast: {
		charged: { point: 0, low: 0, high: 0, method: { kind: "run_rate" }, daily: [] },
		total: { point: 1500, low: 1300, high: 1800, method: { kind: "run_rate" }, daily: [] },
	},
} as never;

function deps(overrides: Partial<FinanceReadDeps> = {}): FinanceReadDeps & { calls: Record<string, unknown[][]> } {
	const calls: Record<string, unknown[][]> = {};
	const track =
		<A extends unknown[], R>(name: string, fn: (...args: A) => R) =>
		(...args: A) => {
			(calls[name] ??= []).push(args);
			return fn(...args);
		};
	const base: FinanceReadDeps = {
		zone: async () => "UTC",
		period: () => PERIOD,
		spendReport: async (_t, window) => (window.start.getTime() < PERIOD.start.getTime() ? report([{ key: "gpt-4o", charged: 40 }]) : report([{ key: "gpt-4o", charged: 300 }, { key: "claude", charged: 20 }], [{ kind: "plan", status: "shadow", name: "ChatGPT Plus", vendor: "openai", people: ["a", "b"], value: 10 }])),
		ledger: async () => LEDGER as never,
		budgets: async () => [],
		forecast: async () => forecast,
		cloud: async () => ({ connected: true, currency: "USD", total: 5000, ai: { amount: 600, share: 0.12 }, byProvider: [], byService: [{ product: "aws", service: "EC2", amount: 3000, ai: false }], byProject: [], byDay: [] }),
		apps: async () => ({ apps: [{ app: "checkout", amount: 250, previous: 50, daily: [1, 2], counted: 0, inBill: 0, change: 4, calls: 1, tokens: 1, costPerCall: 1, topModel: null }] }) as never,
		code: async () => ({ totals: { cost: 75 }, savings: { monthlyLow: 10, monthlyHigh: 20 }, findings: [{}], paths: [{ service: "checkout", cost: 75 }] }) as never,
		compute: async () => ({ empty: false, totals: { cost: 300, monthly: 1290, monthlySaving: 5 } }) as never,
		statement: async () => ({ ledgers: [], total: 0, skipped: [] }) as never,
		costCentres: async () => [{ id: "cc1", name: "Sales", code: "CC-1", mappings: [{ kind: "department", value: "Sales" }] }],
		expected: async () => [],
		...overrides,
	};
	const wrapped = Object.fromEntries(Object.entries(base).map(([k, fn]) => [k, track(k, fn as (...a: unknown[]) => unknown)])) as unknown as FinanceReadDeps;
	return Object.assign(wrapped, { calls });
}

const VIEWER = { canReadBudgets: true, canManageBudgets: true, canManageCosts: true, organisationWide: false };

beforeEach(() => clearCommandCenterCache());

describe("pure helpers", () => {
	it("raises a spike for spend at least doubled and $25 more, and for new spend from $100", () => {
		const spikes = detectSpikes("model", [{ key: "a", amount: 100 }, { key: "b", amount: 30 }, { key: "c", amount: 150 }, { key: "d", amount: 60 }], [{ key: "a", amount: 40 }, { key: "b", amount: 14 }, { key: "d", amount: 0 }]);
		expect(spikes.map((s) => s.key)).toEqual(["model:a", "model:c"]);
		expect(spikes[1].ratio).toBeNull();
	});

	it("leaves out spikes marked expected and puts the biggest increase first", () => {
		const ranked = rankSpikes(detectSpikes("app", [{ key: "x", amount: 300 }, { key: "y", amount: 1000 }], [{ key: "x", amount: 100 }, { key: "y", amount: 100 }]), new Set([ackKey("app:x")]));
		expect(ranked.map((s) => s.key)).toEqual(["app:y"]);
	});

	it("forecasts the month from the ledger so far plus the forecast's rest of the month, never below the ledger", () => {
		expect(forecastMonthEnd(1000, forecast)).toEqual({ point: 1600, low: 1400, high: 1900 });
		expect(forecastMonthEnd(1000, null)).toBeNull();
	});

	it("finds departments and keys no cost centre owns", () => {
		expect(unownedSpend(LEDGER as never, [{ kind: "department", value: "Sales" }]).map((u) => `${u.kind}:${u.value}`)).toEqual(["department:R&D", "api_key:key-1"]);
	});

	it("adds environments up per project and marks the caller's", () => {
		const rows = projectRows(
			{ ledgers: [
				{ tenantId: "e1", projectId: "p1", projectName: "One", environment: "prod", total: 100, estimated: 10, billedShare: 1, unattributed: 0, lastBillDay: null, checksOk: true },
				{ tenantId: "e2", projectId: "p1", projectName: "One", environment: "dev", total: 50, estimated: 0, billedShare: 1, unattributed: 0, lastBillDay: null, checksOk: true },
				{ tenantId: "e3", projectId: "p2", projectName: "Two", environment: "prod", total: 20, estimated: 0, billedShare: 1, unattributed: 0, lastBillDay: null, checksOk: true },
			] },
			new Map([["e1", 50], ["e2", 25], ["e3", null]]),
			"p2"
		);
		expect(rows).toEqual([
			expect.objectContaining({ projectId: "p1", total: 150, environments: 2, current: false, trend: { previous: 75, change: 1 } }),
			expect.objectContaining({ projectId: "p2", total: 20, current: true, trend: null }),
		]);
	});

	it("says a budget is capped only with a block rule at or under 100%", () => {
		const view = { id: "b", name: "B", scopeType: "project", scopeValue: null, scopeLabel: null, period: "monthly", amountUsd: 100, basis: "total", thresholds: [80], ownerUserId: null, ownerEmail: null, enabled: true, status: "on_track", snapshot: null, lastEvaluatedAt: null, lastError: null, createdAt: "", updatedAt: "" };
		expect(budgetRow({ ...view, enforcement: { rules: [{ atPercent: 100, action: "block" }], gracePercent: 0, overridable: true, failClosed: false } } as never).capped).toBe(true);
		expect(budgetRow({ ...view, enforcement: { rules: [{ atPercent: 120, action: "block" }], gracePercent: 0, overridable: true, failClosed: false } } as never).capped).toBe(false);
	});
});

describe("financeCommandCenter", () => {
	it("shows the ledger's own total, split into billed and estimated that add back up to it", async () => {
		const d = deps();
		const data = await financeCommandCenter(CALLER, VIEWER, NOW, d);
		expect(data.ai.total).toEqual({ amount: LEDGER.total, basis: "mixed", window: { start: PERIOD.start.toISOString(), end: NOW.toISOString() } });
		expect(data.ai.billed + data.ai.estimated).toBe(LEDGER.total);
		expect(data.ai.previousTotal).toBe(LEDGER.previousTotal);
		expect(data.ai.vendors.reduce((n, v) => n + v.amount, 0)).toBe(LEDGER.total);
		expect(data.ai.reconciles).toBe(true);
		expect(data.forecast).toEqual(expect.objectContaining({ amount: 1600, basis: "forecast" }));
		expect(data.cloud).toEqual(expect.objectContaining({ connected: true, ai: 600, infrastructure: 4400 }));
		expect(data.code).toEqual(expect.objectContaining({ modelCalls: 75, compute: 300, savings: { low: 15, high: 25 } }));
	});

	it("reads only the caller's database config, and shares one spend report with the ledger", async () => {
		const d = deps();
		await financeCommandCenter(CALLER, VIEWER, NOW, d);
		for (const name of ["spendReport", "ledger", "cloud", "apps", "code", "compute", "expected"]) {
			for (const args of d.calls[name] ?? []) expect(args[0]).toBe("cfg-a");
		}
		expect(d.calls.costCentres[0][0]).toBe("org-a");
		expect(d.calls.ledger[0][3]).toBeInstanceOf(Promise);
	});

	it("raises spikes, unowned spend and paid plans the company does not pay for", async () => {
		const data = await financeCommandCenter(CALLER, VIEWER, NOW, deps());
		expect(data.attention.spikes.map((s) => s.key)).toEqual(expect.arrayContaining(["app:checkout", "model:gpt-4o"]));
		expect(data.attention.unowned.map((u) => u.value)).toEqual(["R&D", "key-1"]);
		expect(data.attention.unapprovedTools).toEqual([{ name: "ChatGPT Plus", vendor: "openai", people: 2, value: 10 }]);
		expect(data.attention.unassignedSeats).toBe(120);
	});

	it("does not raise a spike someone marked expected this month", async () => {
		const d = deps({ expected: async () => [ackKey("model:gpt-4o")] });
		const data = await financeCommandCenter(CALLER, VIEWER, NOW, d);
		expect(data.attention.spikes.map((s) => s.key)).not.toContain("model:gpt-4o");
		expect(d.calls.expected[0]).toEqual(["cfg-a", "2026-11"]);
	});

	it("reads every project only for a reader who may see the whole organisation", async () => {
		const d = deps();
		const own = await financeCommandCenter(CALLER, VIEWER, NOW, d);
		expect(own.projects).toEqual({ available: false, reason: "no_permission", rows: [], total: 0, skipped: 0 });
		expect(d.calls.statement).toBeUndefined();
		clearCommandCenterCache();
		const all = await financeCommandCenter(CALLER, { ...VIEWER, organisationWide: true }, NOW, d);
		expect(d.calls.statement[0].slice(0, 3)).toEqual(["org-a", "u1", "2026-11"]);
		expect(all.projects.available).toBe(true);
	});

	it("leaves budgets out for a reader without budgets.read, and says what cannot be changed", async () => {
		const d = deps();
		const data = await financeCommandCenter(CALLER, { canReadBudgets: false, canManageBudgets: false, canManageCosts: false, organisationWide: false }, NOW, d);
		expect(d.calls.budgets).toBeUndefined();
		expect(data.can).toEqual({ manageBudgets: false, manageCosts: false, markExpected: false, export: true });
	});

	it("shows a new account its setup steps, and keeps going when a part cannot be read", async () => {
		const d = deps({
			ledger: async () => ({ ...LEDGER, total: 0, estimated: 0, previousTotal: null, byVendor: [], byDepartment: [], byKey: [], unattributed: 0, waste: { unassignedSeatCost: 0, idleSeats: 0, idleSeatMonthlyCost: 0 } }) as never,
			cloud: async () => {
				throw new Error("not connected");
			},
			apps: async () => ({ apps: [] }) as never,
			costCentres: async () => [],
		});
		const data = await financeCommandCenter(CALLER, VIEWER, NOW, d);
		expect(data.setup).toEqual({ spend: false, budget: false, cloud: false, costCentres: false, apps: false });
		expect(data.unavailable).toContain("cloud");
		expect(data.cloud.connected).toBe(false);
		expect(data.attention.spikes.filter((s) => s.dimension === "app")).toEqual([]);
	});

	it("does not hold the page for a slow part: it shows as unavailable and arrives on a later load", async () => {
		let finish!: (v: unknown) => void;
		const slow = new Promise((r) => (finish = r));
		const d = deps({ compute: () => slow as never });
		d.deadlineMs = 20;
		const first = await financeCommandCenter(CALLER, VIEWER, NOW, d);
		expect(first.unavailable).toEqual(["compute"]);
		expect(first.code.compute).toBeNull();
		expect(first.ai.total.amount).toBeGreaterThan(0);
		finish({ empty: false, totals: { cost: 300, monthly: 1290, monthlySaving: 5 } });
		await new Promise((r) => setImmediate(r));
		const second = await financeCommandCenter(CALLER, VIEWER, NOW, d);
		expect(second.unavailable).toEqual([]);
		expect(second.code.compute).toBe(300);
		expect(d.calls.compute).toHaveLength(1);
	});

	it("does not read a failed part again on every load", async () => {
		const d = deps({
			compute: async () => {
				throw new Error("This range is too large to load.");
			},
		});
		await financeCommandCenter(CALLER, VIEWER, NOW, d);
		const again = await financeCommandCenter(CALLER, VIEWER, new Date(NOW.getTime() + 60_000), d);
		expect(again.unavailable).toContain("compute");
		expect(d.calls.compute).toHaveLength(1);
	});

	it("reads every project alongside the rest, reusing the caller's own ledger", async () => {
		const d = deps({
			statement: async (_o, _u, _m, readLedger) => {
				const own = await readLedger(CALLER.databaseConfigId, { start: PERIOD.start, end: NOW }, "UTC");
				return { ledgers: [{ tenantId: CALLER.databaseConfigId, projectId: CALLER.projectId, projectName: "Main", total: own.total, estimated: 0 }], total: own.total, skipped: [] } as never;
			},
		});
		const data = await financeCommandCenter(CALLER, { ...VIEWER, organisationWide: true }, NOW, d);
		expect(data.projects.available).toBe(true);
		expect(data.projects.rows[0].total).toBe(data.ai.total.amount);
		expect(d.calls.ledger).toHaveLength(1);
	});
});
