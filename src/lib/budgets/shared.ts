// Types and constants the Budgets screens share with the server. Nothing here
// reaches a database, the network or a secret, so it is safe in the browser.

import type { BudgetEnforcement } from "@/lib/budgets/enforcement/shared";

/** What a budget is on: the whole project, or one slice of its spend. */
// SHIELD: cost per app — "app" is an instrumented application's service name.
export const BUDGET_SCOPE_TYPES = ["project", "team", "person", "tool", "model", "api_key", "app"] as const;
export type BudgetScopeType = (typeof BUDGET_SCOPE_TYPES)[number];
export const isBudgetScopeType = (value: unknown): value is BudgetScopeType =>
	typeof value === "string" && (BUDGET_SCOPE_TYPES as readonly string[]).includes(value);

/** Calendar months or quarters, in the organisation's zone. */
export const BUDGET_PERIODS = ["monthly", "quarterly"] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];
export const isBudgetPeriod = (value: unknown): value is BudgetPeriod =>
	typeof value === "string" && (BUDGET_PERIODS as readonly string[]).includes(value);

/**
 * charged: usage billed by the token, on top of the seats.
 * total:   the seats (prorated) plus what is charged — what the scope costs as things are.
 */
export const BUDGET_BASES = ["charged", "total"] as const;
export type BudgetBasis = (typeof BUDGET_BASES)[number];
export const isBudgetBasis = (value: unknown): value is BudgetBasis =>
	typeof value === "string" && (BUDGET_BASES as readonly string[]).includes(value);

export const BUDGET_STATUSES = ["on_track", "at_risk", "over", "no_data"] as const;
export type BudgetStatus = (typeof BUDGET_STATUSES)[number];

export const DEFAULT_THRESHOLDS = [50, 80, 100];

/** How the forecast was made, so the screen can say it in words. */
export type ForecastMethodKind =
	/** The average day over the last two weeks, carried to the end of the period. */
	| "run_rate"
	/** A steady rise or fall over the window, followed to the end of the period. */
	| "trend"
	/** Fewer than three days of spend: a rough rate and a wide range. */
	| "short_history"
	/** Only a total is known for the window (API keys): its average day, and a wide range. */
	| "flat_average"
	/** Nothing spent in the window: only what is committed. */
	| "no_usage";

/** How the scope's daily history was obtained. */
export type HistorySource =
	/** The scope's own daily spend. */
	| "own"
	/** The project's daily spend times the scope's share of it over the window. */
	| "share_of_project"
	/** A total over the window, spread evenly. */
	| "flat";

export type ForecastMethod = {
	kind: ForecastMethodKind;
	/** Days of history used, after dropping the days before any spend. */
	historyDays: number;
	/** What a weekday is expected to cost, from which the point forecast is made. */
	dailyRate: number;
	/** A weekend day's cost as a share of a weekday's, when the history shows a difference; else null. */
	weekendFactor: number | null;
	/** Averages over the last 7 and 28 days, per weekday. */
	recentRate: number;
	windowRate: number;
	/** Change per day of the straight-line fit, when a steady trend was found. */
	trendPerDay: number | null;
	/** Days (and part of today) left in the period. */
	remainingDays: number;
	/** Seat cost still to come in the period, counted as committed. */
	seatsRemaining: number;
	history: HistorySource;
};

export type ForecastDay = { day: string; amount: number; low: number; high: number };

export type Forecast = {
	/** Expected spend at the end of the period. */
	point: number;
	low: number;
	high: number;
	method: ForecastMethod;
	/** Expected usage cost on each remaining day (seats excluded), for charts. */
	daily: ForecastDay[];
};

export type BudgetSnapshot = {
	periodKey: string;
	periodStart: string;
	periodEnd: string;
	timeZone: string;
	spent: number;
	amount: number;
	/** spent / amount, as a percentage. */
	percent: number;
	forecast: Forecast;
	/** The scope's row was beyond the rows the report keeps, so its spend may be understated. */
	approximate: boolean;
	measuredAt: string;
};

export type BudgetView = {
	id: string;
	name: string;
	scopeType: BudgetScopeType;
	scopeValue: string | null;
	scopeLabel: string | null;
	period: BudgetPeriod;
	amountUsd: number;
	basis: BudgetBasis;
	thresholds: number[];
	ownerUserId: string | null;
	ownerEmail: string | null;
	enabled: boolean;
	/** SHIELD: budget enforcement. */
	enforcement: BudgetEnforcement;
	status: BudgetStatus;
	snapshot: BudgetSnapshot | null;
	lastEvaluatedAt: string | null;
	lastError: string | null;
	createdAt: string;
	updatedAt: string;
};

export type BudgetList = {
	canManage: boolean;
	timeZone: string;
	budgets: BudgetView[];
};

export type BudgetOptions = {
	people: string[];
	tools: string[];
	models: string[];
	/** Departments from the connected directory; empty when none is connected. */
	teams: string[];
	apiKeys: { id: string; label: string }[];
	/** SHIELD: cost per app — apps (service names) with priced usage in the last 30 days. */
	apps: string[];
	owners: { id: string; email: string; name: string | null }[];
};

export type ProjectForecast = {
	periodKey: string;
	periodStart: string;
	periodEnd: string;
	timeZone: string;
	spent: { charged: number; total: number };
	forecast: { charged: Forecast; total: Forecast };
};

export type BudgetsOverview = { total: number; atRisk: number; over: number };

/** How full a budget is and how full it is forecast to be, capped for drawing. */
export function budgetBars(spent: number, forecast: number | null, amount: number): { spent: number; forecast: number | null; scaleMax: number } {
	const top = Math.max(amount, spent, forecast ?? 0, 0.01);
	return {
		spent: Math.min(100, (Math.max(0, spent) / top) * 100),
		forecast: forecast === null ? null : Math.min(100, (Math.max(0, forecast) / top) * 100),
		scaleMax: top,
	};
}
