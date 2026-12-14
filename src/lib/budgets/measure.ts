import type { Window } from "@/lib/platform/collector/queries";
import type { SpendReport, SpendReportBreakdown, SpendRow, SpendSummary } from "@/lib/platform/collector/spend-report";
import { FORECAST_WINDOW_DAYS, forecastPeriod, type DayAmount } from "@/lib/budgets/forecast";
import { historyDays, periodAt, remainingDays, startOfDay, type Period } from "@/lib/budgets/period";
import type { BudgetBasis, BudgetPeriod, BudgetScopeType, Forecast, HistorySource } from "@/lib/budgets/shared";

// What a budget's scope has spent in its period, and the daily history its
// forecast is made from.
//
// Nothing here writes cost SQL. Every figure is what the Costs report
// (collector/spend-report) or the API-key attribution (spend/attribution)
// already reads, so a budget never disagrees with the screen it links to:
//
//   project      the report's totals and daily series
//   person       the report narrowed to that person (exact, with their seats)
//   team         the report's department row (directory data)
//   tool, model  the report's tool or model row
//   api_key      what the vendor billed against that key
//   app          SHIELD: the app's priced usage from its traces (spend/app-cost:
//                the rows the headline's application usage is made from),
//                with its own daily history. An estimate; no seats.
//
// Bases: "charged" is the usage billed by the token (chargedCost); "total"
// adds the seats prorated to the period (withSubscriptions, the report's
// billed figure). An API key has no seats, so both bases read the same.
//
// The report's daily series is for the whole project (or a person). A team,
// tool or model gets the project's days scaled by its share of the project's
// usage over the window — said in the forecast's method, not hidden.

export type SpendReportLike = Pick<SpendReport, "totals" | "overTime" | "byTool" | "byModel" | "byDepartment"> & {
	options?: SpendReport["options"];
};

/** The report's totals and daily series alone: all a project or person budget reads. */
export type SpendSummaryLike = Pick<SpendSummary, "totals" | "overTime">;

export type SpendSources = {
	report(tenantId: string, window: Window, scope: { userName?: string }, zone: string): Promise<SpendReportLike>;
	/**
	 * The same totals and daily series as `report`, without the rest of the
	 * report's reads. Optional: without it the full report is read.
	 */
	summary?(tenantId: string, window: Window, scope: { userName?: string }, zone: string): Promise<SpendSummaryLike>;
	/** Vendor-billed spend per API key id over the window. */
	keySpend(tenantId: string, window: Window): Promise<{ keyId: string; amount: number }[]>;
	/**
	 * SHIELD: the window's total AI spend as Home and Costs show it (seats,
	 * charges, vendor and cloud bills, estimates for unbilled vendors). A
	 * project budget on the total basis measures this, so "spent" matches the
	 * Costs headline. Optional: without it, seats plus priced usage.
	 */
	aiTotal?(tenantId: string, window: Window, totals: SpendSummaryLike["totals"]): Promise<number>;
	/**
	 * SHIELD: cost per app — one app's priced usage over the window, and by
	 * day in `zone`. Optional: without it an app budget measures nothing.
	 */
	appSpend?(tenantId: string, window: Window, app: string, zone: string): Promise<{ total: number; daily: DayAmount[] }>;
	/** SHIELD: apps (service names) with priced usage in the window, for the budget form. */
	apps?(tenantId: string, window: Window): Promise<string[]>;
};

export const liveSpendSources: SpendSources = {
	async report(tenantId, window, scope, zone) {
		const { getSpendReport } = await import("@/lib/platform/collector/spend-report");
		return getSpendReport(window, tenantId, scope, zone);
	},
	async summary(tenantId, window, scope, zone) {
		const { getSpendSummary } = await import("@/lib/platform/collector/spend-report");
		return getSpendSummary(window, tenantId, scope, zone);
	},
	async keySpend(tenantId, window) {
		const { attributeKeySpend } = await import("@/lib/platform/spend/attribution");
		const attribution = await attributeKeySpend(tenantId, window);
		return attribution.keys.map((k) => ({ keyId: k.keyId, amount: k.amount }));
	},
	async aiTotal(tenantId, window, totals) {
		const { readAiCost } = await import("@/lib/platform/spend/ai-cost");
		return (await readAiCost(tenantId, window, totals)).total;
	},
	async appSpend(tenantId, window, app, zone) {
		const { readAppUsage, readAppDaily } = await import("@/lib/platform/spend/app-cost");
		const [rows, days] = await Promise.all([readAppUsage(tenantId, window, { app }), readAppDaily(tenantId, window, { app, zone })]);
		return {
			total: rows.reduce((sum, row) => sum + row.amount, 0),
			daily: days.map((row) => ({ day: row.day, amount: row.amount })),
		};
	},
	async apps(tenantId, window) {
		const { readAppUsage } = await import("@/lib/platform/spend/app-cost");
		const rows = await readAppUsage(tenantId, window);
		return Array.from(new Set(rows.filter((row) => row.app && row.amount > 0).map((row) => row.app))).sort((a, b) => a.localeCompare(b));
	},
};

export type BudgetScope = { scopeType: BudgetScopeType; scopeValue: string | null; basis: BudgetBasis; period: BudgetPeriod };

export type Measurement = {
	period: Period;
	spent: number;
	forecast: Forecast;
	approximate: boolean;
};

export class MeasureError extends Error {
	constructor(readonly reason: "team_unavailable") {
		super(reason);
	}
}

const num = (value: unknown) => {
	const n = Number(value);
	return Number.isFinite(n) ? n : 0;
};

/** Reads each window and scope once per run, however many budgets ask. */
export class SpendReader {
	private reports = new Map<string, Promise<SpendReportLike>>();
	private summaries = new Map<string, Promise<SpendSummaryLike>>();
	private keys = new Map<string, Promise<{ keyId: string; amount: number }[]>>();
	private totals = new Map<string, Promise<number>>();
	private apps = new Map<string, Promise<{ total: number; daily: DayAmount[] }>>();

	constructor(
		private readonly sources: SpendSources,
		readonly tenantId: string,
		readonly zone: string
	) {}

	report(window: Window, userName?: string): Promise<SpendReportLike> {
		const key = `${window.start.toISOString()}|${window.end.toISOString()}|${userName ?? ""}`;
		let found = this.reports.get(key);
		if (!found) {
			found = this.sources.report(this.tenantId, window, userName ? { userName } : {}, this.zone);
			this.reports.set(key, found);
		}
		return found;
	}

	/** Totals and the daily series: from a full report already read for this window, else the lighter read. */
	summary(window: Window, userName?: string): Promise<SpendSummaryLike> {
		const key = `${window.start.toISOString()}|${window.end.toISOString()}|${userName ?? ""}`;
		const report = this.reports.get(key);
		if (report) return report;
		if (!this.sources.summary) return this.report(window, userName);
		let found = this.summaries.get(key);
		if (!found) {
			found = this.sources.summary(this.tenantId, window, userName ? { userName } : {}, this.zone);
			this.summaries.set(key, found);
		}
		return found;
	}

	/** The headline total for a window, once per run. */
	aiTotal(window: Window, totals: SpendSummaryLike["totals"]): Promise<number> | null {
		if (!this.sources.aiTotal) return null;
		const key = `${window.start.toISOString()}|${window.end.toISOString()}`;
		let found = this.totals.get(key);
		if (!found) {
			found = this.sources.aiTotal(this.tenantId, window, totals);
			this.totals.set(key, found);
		}
		return found;
	}

	/** SHIELD: one app's priced usage over a window, once per run; null without the source. */
	appSpend(window: Window, app: string): Promise<{ total: number; daily: DayAmount[] }> | null {
		if (!this.sources.appSpend) return null;
		const key = `${window.start.toISOString()}|${window.end.toISOString()}|${app}`;
		let found = this.apps.get(key);
		if (!found) {
			found = this.sources.appSpend(this.tenantId, window, app, this.zone);
			this.apps.set(key, found);
		}
		return found;
	}

	keySpend(window: Window) {
		const key = `${window.start.toISOString()}|${window.end.toISOString()}`;
		let found = this.keys.get(key);
		if (!found) {
			found = this.sources.keySpend(this.tenantId, window);
			this.keys.set(key, found);
		}
		return found;
	}
}

function breakdownOf(report: SpendReportLike, scopeType: BudgetScopeType): SpendReportBreakdown | null {
	if (scopeType === "tool") return report.byTool;
	if (scopeType === "model") return report.byModel;
	if (scopeType === "team") return report.byDepartment;
	return null;
}

/** The scope's row; exact name first, then ignoring case. */
function rowOf(breakdown: SpendReportBreakdown | null, value: string): SpendRow | null {
	if (!breakdown) return null;
	return breakdown.rows.find((r) => r.key === value) ?? breakdown.rows.find((r) => r.key.toLowerCase() === value.toLowerCase()) ?? null;
}

/** The report's daily usage cost on each day asked for, zero where it has none. */
function dailyCharged(report: SpendSummaryLike, days: string[], scale = 1): DayAmount[] {
	const byDay = new Map<string, number>();
	for (const row of report.overTime || []) {
		const day = String(row.bucket).slice(0, 10);
		byDay.set(day, (byDay.get(day) ?? 0) + num(row.chargedCost));
	}
	return days.map((day) => ({ day, amount: (byDay.get(day) ?? 0) * scale }));
}

export async function measureBudget(budget: BudgetScope, reader: SpendReader, now: Date): Promise<Measurement> {
	const zone = reader.zone;
	const period = periodAt(budget.period, now, zone);
	const days = historyDays(now, zone, FORECAST_WINDOW_DAYS);
	const trailing: Window = { start: startOfDay(days[0], zone), end: now };
	const trailingMs = Math.max(1, trailing.end.getTime() - trailing.start.getTime());
	const toDate: Window = { start: period.start, end: now };
	const left = remainingDays(period, now, zone);
	const leftMs = Math.max(0, period.end.getTime() - now.getTime());
	const total = budget.basis === "total";

	let spent = 0;
	let history: DayAmount[] = [];
	let seatRate = 0;
	let source: HistorySource = "own";
	let approximate = false;

	if (budget.scopeType === "project" || budget.scopeType === "person") {
		const userName = budget.scopeType === "person" ? budget.scopeValue || undefined : undefined;
		const [current, window] = await Promise.all([reader.summary(toDate, userName), reader.summary(trailing, userName)]);
		spent = total ? num(current.totals.withSubscriptions) : num(current.totals.chargedCost);
		// SHIELD: a whole-project total is the headline figure.
		const headline = total && budget.scopeType === "project" ? reader.aiTotal(toDate, current.totals) : null;
		if (headline) spent = num(await headline.catch(() => spent));
		history = dailyCharged(window, days);
		seatRate = num(window.totals.seatCost) / trailingMs;
	} else if (budget.scopeType === "app") {
		// SHIELD: cost per app — the app's own priced usage and days. No seats, so both bases read the same.
		const app = budget.scopeValue || "";
		const [current, window] = await Promise.all([reader.appSpend(toDate, app), reader.appSpend(trailing, app)]);
		spent = num(current?.total);
		const byDay = new Map<string, number>();
		for (const row of window?.daily ?? []) byDay.set(row.day, (byDay.get(row.day) ?? 0) + num(row.amount));
		history = days.map((day) => ({ day, amount: byDay.get(day) ?? 0 }));
	} else if (budget.scopeType === "api_key") {
		const [current, window] = await Promise.all([reader.keySpend(toDate), reader.keySpend(trailing)]);
		spent = num(current.find((k) => k.keyId === budget.scopeValue)?.amount);
		const windowAmount = num(window.find((k) => k.keyId === budget.scopeValue)?.amount);
		// Vendors bill by the day; only the window's total is read here.
		history = days.map((day) => ({ day, amount: windowAmount / days.length }));
		source = "flat";
	} else {
		const [current, window] = await Promise.all([reader.report(toDate), reader.report(trailing)]);
		const currentBreakdown = breakdownOf(current, budget.scopeType);
		if (budget.scopeType === "team" && !(current.byDepartment?.rows?.length || window.byDepartment?.rows?.length)) {
			throw new MeasureError("team_unavailable");
		}
		const value = budget.scopeValue || "";
		const row = rowOf(currentBreakdown, value);
		spent = row ? (total ? num(row.withSubscriptions) : num(row.chargedCost)) : 0;
		// The report keeps its largest rows; a scope beyond them has spent less
		// than the smallest kept, but how much less is not known here.
		approximate = !row && !!currentBreakdown && currentBreakdown.distinct > currentBreakdown.rows.length;
		const windowRow = rowOf(breakdownOf(window, budget.scopeType), value);
		const projectCharged = num(window.totals.chargedCost);
		const share = windowRow && projectCharged > 0 ? Math.min(1, num(windowRow.chargedCost) / projectCharged) : 0;
		history = dailyCharged(window, days, share);
		seatRate = windowRow ? num(windowRow.seatCost) / trailingMs : 0;
		source = "share_of_project";
	}

	const forecast = forecastPeriod({
		spent,
		history,
		remaining: left,
		seatsRemaining: total ? seatRate * leftMs : 0,
		source,
	});
	return { period, spent: Math.round(spent * 100) / 100, forecast, approximate };
}

/** The whole project's month so far and where it is heading, on both bases. */
export async function measureProject(reader: SpendReader, now: Date) {
	const [charged, total] = await Promise.all([
		measureBudget({ scopeType: "project", scopeValue: null, basis: "charged", period: "monthly" }, reader, now),
		measureBudget({ scopeType: "project", scopeValue: null, basis: "total", period: "monthly" }, reader, now),
	]);
	return { period: charged.period, charged, total };
}
