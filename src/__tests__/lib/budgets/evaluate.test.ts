/**
 * @jest-environment node
 *
 * The budgets job against an in-memory database and a stand-in Costs report:
 * what each scope and basis counts as spent, the forecast each gets, the
 * status, and the alerts — each threshold once per period, exceeded at 100%,
 * the forecast variant once, all afresh when the period turns. Budgets whose
 * config has moved out of their project or organisation are not read.
 */
const { createBudgetsDb } = require("../../fixtures/budgets-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { alertInput, budgetStatus, planBudgetAlerts, runBudgetEvaluation } from "@/lib/budgets/evaluate";
import type { SpendReportLike, SpendSources } from "@/lib/budgets/measure";
import { emitAlertEvent, resetAlertEmitMemo } from "@/lib/alerts/emit";
import { addDays, daysBetween } from "@/lib/budgets/period";

const NOW = new Date("2026-09-16T00:00:00Z");
const TRAILING_START = "2026-08-19";

type Row = { key: string; chargedCost: number; seatCost: number };
const row = ({ key, chargedCost, seatCost }: Row) => ({
	key,
	responses: 1,
	tokens: 1,
	chargedCost,
	coveredValue: 0,
	untrackedValue: 0,
	seatCost,
	withSubscriptions: chargedCost + seatCost,
	withoutSubscriptions: chargedCost,
	unpricedResponses: 0,
});

function report(opts: {
	charged: number;
	seats: number;
	daily?: number;
	days?: string[];
	tools?: Row[];
	models?: Row[];
	modelsDistinct?: number;
	departments?: Row[];
}): SpendReportLike {
	const totals = {
		billed: opts.charged + opts.seats,
		withSubscriptions: opts.charged + opts.seats,
		withoutSubscriptions: opts.charged,
		savings: 0,
		subscriptionSavings: 0,
		seatCost: opts.seats,
		unassignedSeatCost: 0,
		chargeCost: 0,
		chargedByVendor: {},
		chargedCost: opts.charged,
		coveredValue: 0,
		untrackedValue: 0,
		apiEquivalent: opts.charged,
		responses: 1,
		tokens: 1,
		unpricedResponses: 0,
	};
	const breakdown = (rows: Row[] = [], distinct?: number) => ({ rows: rows.map(row), distinct: distinct ?? rows.length });
	return {
		totals,
		overTime: (opts.days ?? []).map((bucket) => ({ bucket, chargedCost: opts.daily ?? 0, coveredValue: 0, untrackedValue: 0, tokens: 1 })),
		byTool: breakdown(opts.tools),
		byModel: breakdown(opts.models, opts.modelsDistinct),
		byDepartment: breakdown(opts.departments),
		options: { people: ["ana"], machines: [] },
	};
}

/** The stand-in world: $100 a day for the project, 60% of it Claude Code, 10% of it Ana. */
function world(overrides: { projectToDate?: number; departments?: boolean } = {}) {
	const trailingDays = daysBetween(TRAILING_START, "2026-09-16");
	const calls: { window: { start: Date; end: Date }; scope: { userName?: string } }[] = [];
	const sources: SpendSources = {
		async report(_tenant, window, scope) {
			calls.push({ window, scope });
			const trailing = window.start.toISOString().startsWith(TRAILING_START);
			const departments = overrides.departments === false ? [] : undefined;
			if (scope.userName === "ana") {
				return trailing
					? report({ charged: 280, seats: 56, daily: 10, days: trailingDays })
					: report({ charged: 150, seats: 30 });
			}
			if (trailing) {
				return report({
					charged: 2800,
					seats: 560,
					daily: 100,
					days: trailingDays,
					tools: [{ key: "Claude Code", chargedCost: 1680, seatCost: 280 }],
					models: [{ key: "claude-sonnet-4", chargedCost: 1400, seatCost: 0 }],
					modelsDistinct: 150,
					departments: departments ?? [{ key: "Engineering", chargedCost: 1400, seatCost: 280 }],
				});
			}
			const toDate = overrides.projectToDate ?? 1500;
			return report({
				charged: toDate,
				seats: 300,
				tools: [{ key: "Claude Code", chargedCost: 900, seatCost: 150 }],
				models: [{ key: "claude-sonnet-4", chargedCost: 750, seatCost: 0 }],
				modelsDistinct: 150,
				departments: departments ?? [{ key: "Engineering", chargedCost: 750, seatCost: 150 }],
			});
		},
		async keySpend(_tenant, window) {
			return window.start.toISOString().startsWith(TRAILING_START) ? [{ keyId: "key_1", amount: 560 }] : [{ keyId: "key_1", amount: 300 }];
		},
	};
	return { sources, calls };
}

let db: any;
const emitted: any[] = [];
const emit = async (input: any) => {
	emitted.push(input);
};

function budget(fields: Record<string, unknown>) {
	return db.budget.create({
		data: {
			organisationId: "org_a",
			projectId: "proj_a",
			databaseConfigId: "cfg_a",
			name: "Budget",
			scopeType: "project",
			period: "monthly",
			amountUsd: 10_000,
			...fields,
		},
	});
}

const stored = (id: string) => db.budget.rows.find((b: any) => b.id === id);

beforeEach(() => {
	db = mockHolder.db = createBudgetsDb();
	emitted.length = 0;
	db.organisation.rows.push({ id: "org_a", timezone: null }, { id: "org_b", timezone: "America/New_York" });
	db.project.rows.push({ id: "proj_a", organisationId: "org_a" }, { id: "proj_b", organisationId: "org_b" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" });
});

describe("what each scope and basis counts", () => {
	it("project: charged usage, or seats and charged usage, with seats still to come committed", async () => {
		const charged = await budget({ basis: "charged" });
		const total = await budget({ basis: "total" });
		const { sources } = world();
		const result = await runBudgetEvaluation({ sources, now: NOW, emit });
		expect(result).toEqual(expect.objectContaining({ considered: 2, evaluated: 2, failed: 0 }));

		const c = stored(charged.id).snapshot;
		expect(c.periodKey).toBe("2026-09");
		expect(c.timeZone).toBe("UTC");
		expect(c.spent).toBe(1500);
		// $100 a day for the 15 days left.
		expect(c.forecast.point).toBe(3000);
		expect(c.forecast.method.history).toBe("own");
		expect(c.forecast.method.seatsRemaining).toBe(0);

		const t = stored(total.id).snapshot;
		expect(t.spent).toBe(1800);
		// $560 of seats over 28 days is $20 a day, 15 days of it still to come.
		expect(t.forecast.method.seatsRemaining).toBe(300);
		expect(t.forecast.point).toBe(1800 + 1500 + 300);
	});

	it("tool: its row of the report, with the project's days scaled by its share", async () => {
		const charged = await budget({ scopeType: "tool", scopeValue: "claude code", basis: "charged" });
		const total = await budget({ scopeType: "tool", scopeValue: "Claude Code", basis: "total" });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		const c = stored(charged.id).snapshot;
		expect(c.spent).toBe(900);
		expect(c.forecast.method.history).toBe("share_of_project");
		expect(c.forecast.point).toBe(900 + 15 * 60);
		const t = stored(total.id).snapshot;
		expect(t.spent).toBe(1050);
		expect(t.forecast.point).toBe(1050 + 15 * 60 + 15 * 10);
	});

	it("person: the report narrowed to them, exactly", async () => {
		const b = await budget({ scopeType: "person", scopeValue: "ana", basis: "total" });
		const { sources, calls } = world();
		await runBudgetEvaluation({ sources, now: NOW, emit });
		expect(calls.filter((c) => c.scope.userName === "ana")).toHaveLength(2);
		const s = stored(b.id).snapshot;
		expect(s.spent).toBe(180);
		expect(s.forecast.point).toBe(180 + 15 * 10 + 15 * 2);
		expect(s.forecast.method.history).toBe("own");
	});

	it("team: the directory's department row; without a directory it says so and measures nothing", async () => {
		const b = await budget({ scopeType: "team", scopeValue: "Engineering" });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		expect(stored(b.id).snapshot.spent).toBe(750);
		expect(stored(b.id).status).toBe("on_track");

		db.budget.rows.forEach((r: any) => (r.lockedUntil = null));
		const result = await runBudgetEvaluation({ sources: world({ departments: false }).sources, now: new Date(NOW.getTime() + 3600_000), emit });
		expect(result.failed).toBe(1);
		expect(stored(b.id).status).toBe("no_data");
		expect(stored(b.id).lastError).toMatch(/directory/);
		expect(stored(b.id).lockedUntil).toBeNull();
	});

	it("model: a row beyond the report's largest is flagged approximate, not silently zero", async () => {
		const known = await budget({ scopeType: "model", scopeValue: "claude-sonnet-4" });
		const unknown = await budget({ scopeType: "model", scopeValue: "some-rare-model" });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		expect(stored(known.id).snapshot).toEqual(expect.objectContaining({ spent: 750, approximate: false }));
		expect(stored(unknown.id).snapshot).toEqual(expect.objectContaining({ spent: 0, approximate: true }));
	});

	it("API key: what the vendor billed against it, the same on either basis, bracketed widely", async () => {
		const charged = await budget({ scopeType: "api_key", scopeValue: "key_1", basis: "charged" });
		const total = await budget({ scopeType: "api_key", scopeValue: "key_1", basis: "total" });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		for (const id of [charged.id, total.id]) {
			const s = stored(id).snapshot;
			expect(s.spent).toBe(300);
			expect(s.forecast.method.kind).toBe("flat_average");
			expect([s.forecast.low, s.forecast.point, s.forecast.high]).toEqual([300 + 210, 300 + 300, 300 + 420]);
		}
	});

	it("reads each report once per run, however many budgets share it", async () => {
		for (let i = 0; i < 4; i += 1) await budget({ scopeType: "tool", scopeValue: "Claude Code" });
		const { sources, calls } = world();
		await runBudgetEvaluation({ sources, now: NOW, emit });
		expect(calls).toHaveLength(2);
	});
});

describe("periods follow the organization's zone", () => {
	it("measures from local midnight on the 1st", async () => {
		db.organisation.rows[0].timezone = "America/New_York";
		const b = await budget({});
		const { sources, calls } = world();
		await runBudgetEvaluation({ sources, now: NOW, emit });
		expect(stored(b.id).snapshot.timeZone).toBe("America/New_York");
		expect(stored(b.id).snapshot.periodStart).toBe("2026-09-01T04:00:00.000Z");
		expect(calls.some((c) => c.window.start.toISOString() === "2026-09-01T04:00:00.000Z")).toBe(true);
	});

	it("a quarterly budget measures from the start of the quarter", async () => {
		const b = await budget({ period: "quarterly" });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		expect(stored(b.id).snapshot.periodKey).toBe("2026-Q3");
		expect(stored(b.id).snapshot.periodStart).toBe("2026-07-01T00:00:00.000Z");
	});
});

describe("alerts", () => {
	const later = (hours: number) => new Date(NOW.getTime() + hours * 3600_000);
	const unlock = () => db.budget.rows.forEach((r: any) => (r.lockedUntil = null));

	it("raises each threshold once per period, exceeded at 100%, and the forecast once", async () => {
		const b = await budget({ name: "Engineering AI", amountUsd: 2000 });

		// 75% spent, forecast $3,000: the 50% threshold and the forecast.
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		expect(emitted.map((e) => [e.kind, e.dedupeKey, e.attributes.variant])).toEqual([
			["budget.threshold", `budget:${b.id}:2026-09:50`, "actual"],
			["budget.threshold", `budget:${b.id}:2026-09:forecast`, "forecast"],
		]);
		expect(emitted[1].title).toMatch(/^Forecast:/);
		expect(emitted[1].body).toMatch(/forecast, not spend/);
		expect(stored(b.id).status).toBe("at_risk");
		expect(stored(b.id).alertState).toEqual({ period: "2026-09", fired: [50], forecast: true });

		// Same spend an hour later: nothing new.
		unlock();
		await runBudgetEvaluation({ sources: world().sources, now: later(1), emit });
		expect(emitted).toHaveLength(2);

		// Over: 80% and exceeded, once each.
		unlock();
		await runBudgetEvaluation({ sources: world({ projectToDate: 2100 }).sources, now: later(2), emit });
		expect(emitted.slice(2).map((e) => [e.kind, e.severity, e.dedupeKey])).toEqual([
			["budget.threshold", "warning", `budget:${b.id}:2026-09:80`],
			["budget.exceeded", "critical", `budget:${b.id}:2026-09:100`],
		]);
		expect(stored(b.id).status).toBe("over");
		unlock();
		await runBudgetEvaluation({ sources: world({ projectToDate: 2500 }).sources, now: later(3), emit });
		expect(emitted).toHaveLength(4);

		// A new month starts afresh (the stand-in has no daily history then, so no forecast alert).
		unlock();
		await runBudgetEvaluation({ sources: world({ projectToDate: 1100 }).sources, now: new Date("2026-10-20T00:00:00Z"), emit });
		expect(emitted.slice(4).map((e) => e.dedupeKey)).toEqual([`budget:${b.id}:2026-10:50`]);
		expect(stored(b.id).alertState.period).toBe("2026-10");
	});

	it("thresholds above 100% raise exceeded again, once each", () => {
		const snap = (spent: number) => ({ periodKey: "2026-09", spent, amount: 100, percent: spent, forecast: { point: spent } as any });
		let state: unknown = {};
		const run = (spent: number) => {
			const out = planBudgetAlerts({ id: "b1", thresholds: [80, 100, 150] }, snap(spent), state);
			state = out.state;
			return out.alerts.map((a) => `${a.kind}:${a.level}`);
		};
		expect(run(90)).toEqual(["budget.threshold:80"]);
		expect(run(120)).toEqual(["budget.exceeded:100"]);
		expect(run(160)).toEqual(["budget.exceeded:150"]);
		expect(run(170)).toEqual([]);
	});

	it("always raises exceeded at 100% even when no threshold says 100", () => {
		const { alerts } = planBudgetAlerts(
			{ id: "b1", thresholds: [50] },
			{ periodKey: "p", spent: 101, amount: 100, percent: 101, forecast: { point: 101 } as any },
			{}
		);
		expect(alerts.map((a) => a.kind)).toEqual(["budget.threshold", "budget.exceeded"]);
	});

	it("a disabled budget, or one someone else holds, is left alone", async () => {
		const off = await budget({ enabled: false, amountUsd: 100 });
		const held = await budget({ amountUsd: 100 });
		stored(held.id).lockedUntil = later(1);
		const result = await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		expect(result).toEqual(expect.objectContaining({ considered: 1, evaluated: 0, skipped: 1 }));
		expect(emitted).toEqual([]);
		expect(stored(off.id).snapshot).toBeNull();
	});

	it("never names a person in an alert", async () => {
		await budget({ name: "Ana Lima's AI", scopeType: "person", scopeValue: "ana", amountUsd: 100 });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit });
		expect(emitted.length).toBeGreaterThan(0);
		for (const e of emitted) {
			expect(JSON.stringify(e)).not.toMatch(/Ana|ana"/);
			expect(e.title).toMatch(/per-person budget/);
		}
	});

	it("lands in the Alerts inbox through emitAlertEvent, deduplicated by its key", async () => {
		resetAlertEmitMemo();
		const b = await budget({ amountUsd: 2000 });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit: emitAlertEvent });
		const events = db.alertEvent.rows;
		expect(events.map((e: any) => [e.kind, e.dedupeKey, e.projectId])).toEqual([
			["budget.threshold", `budget:${b.id}:2026-09:50`, "proj_a"],
			["budget.threshold", `budget:${b.id}:2026-09:forecast`, "proj_a"],
		]);
		expect(events[1].attributes).toEqual(expect.objectContaining({ variant: "forecast", budget_id: b.id }));
	});
});

describe("isolation", () => {
	it("does not read a budget whose config now belongs to another organization or project", async () => {
		const moved = await budget({ databaseConfigId: "cfg_b" });
		const { sources, calls } = world();
		const result = await runBudgetEvaluation({ sources, now: NOW, emit });
		expect(result).toEqual(expect.objectContaining({ considered: 1, evaluated: 0, skipped: 1 }));
		expect(calls).toHaveLength(0);
		expect(stored(moved.id).snapshot).toBeNull();
	});

	it("recalculating one project reads only that project's budgets", async () => {
		const mine = await budget({});
		db.project.rows.push({ id: "proj_a2", organisationId: "org_a" });
		db.databaseConfig.rows.push({ id: "cfg_a2", projectId: "proj_a2" });
		const other = await budget({ projectId: "proj_a2", databaseConfigId: "cfg_a2" });
		await runBudgetEvaluation({ sources: world().sources, now: NOW, emit }, { organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a" });
		expect(stored(mine.id).snapshot).not.toBeNull();
		expect(stored(other.id).snapshot).toBeNull();
	});
});

describe("status", () => {
	const snap = (spent: number, point: number) => ({ spent, amount: 100, forecast: { point } as any });
	it("over, forecast to exceed, or on track", () => {
		expect(budgetStatus(snap(100, 120))).toBe("over");
		expect(budgetStatus(snap(60, 100))).toBe("at_risk");
		expect(budgetStatus(snap(60, 99.99))).toBe("on_track");
	});

	it("alert links point at the budget on the Budgets tab", () => {
		const input = alertInput(
			{ id: "b1", organisationId: "o", projectId: "p", databaseConfigId: "c", name: "N", scopeType: "tool", scopeValue: "Cursor", period: "quarterly", amountUsd: 100, basis: "charged", thresholds: [], alertState: {} },
			{ periodKey: "2026-Q3", periodStart: "", periodEnd: "", timeZone: "UTC", spent: 50, amount: 100, percent: 50, approximate: false, measuredAt: "", forecast: { point: 90, low: 80, high: 110, daily: [], method: {} as any } },
			{ kind: "budget.threshold", severity: "warning", level: 50, dedupeKey: "budget:b1:2026-Q3:50" }
		);
		expect(input.link).toBe("/costs?tab=budgets#budget-b1");
		expect(input.title).toBe("N has used 50% of its quarterly AI budget");
		expect(addDays("2026-09-30", 1)).toBe("2026-10-01");
	});
});

// SHIELD: cost per app — an app budget reads the app cost (its traces' priced
// usage) with its own daily history; apps have no seats.
describe("an app budget", () => {
	it("measures the app's own priced usage and days, the same on both bases", async () => {
		const charged = await budget({ scopeType: "app", scopeValue: "checkout-api", basis: "charged" });
		const total = await budget({ scopeType: "app", scopeValue: "checkout-api", basis: "total" });
		const asked: string[] = [];
		const trailingDays = daysBetween(TRAILING_START, "2026-09-16");
		const sources: SpendSources = {
			...world().sources,
			async appSpend(_tenant, window, app) {
				asked.push(app);
				return window.start.toISOString().startsWith(TRAILING_START)
					? { total: 20 * trailingDays.length, daily: trailingDays.map((day) => ({ day, amount: 20 })) }
					: { total: 300, daily: [] };
			},
		};
		const result = await runBudgetEvaluation({ sources, now: NOW, emit });
		expect(result).toEqual(expect.objectContaining({ evaluated: 2, failed: 0 }));
		const c = stored(charged.id).snapshot;
		const t = stored(total.id).snapshot;
		expect(c.spent).toBe(300);
		expect(t.spent).toBe(300);
		expect(c.forecast.method.history).toBe("own");
		expect(t.forecast.method.seatsRemaining).toBe(0);
		// $20 a day for the 15 days left.
		expect(c.forecast.point).toBe(300 + 15 * 20);
		expect(Array.from(new Set(asked))).toEqual(["checkout-api"]);
	});
});
