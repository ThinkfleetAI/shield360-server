// SHIELD: cost per app — types and pure helpers the Costs → Apps tab, the app
// budgets, the spend alerts and the SDK budget check share. Nothing here
// reaches a database, the network or a secret, so it is safe in the browser.
//
// An "app" is the service an instrumented application reports as (OTel
// service.name, stored as ServiceName). Its cost is what its traces record per
// model call (tokens × the model's price, priced by the SDK or Shield360): an
// estimate, never an invoice. Where the vendor's bill is connected that bill
// counts in the total instead, and the app's share of it stays an estimate.

import { LOGS_TRACES_PATH } from "@/lib/platform/logs/links";

/** The longest service name accepted as an app, the same cap budgets use for a scope value. */
export const MAX_APP_NAME = 256;

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A service name as it may be used for an app budget, alert or decision: trimmed, 1–256 characters, no control characters. */
export function appNameOf(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_APP_NAME || CONTROL.test(trimmed)) return null;
	return trimmed;
}

/** The figure an app's cost is: always an estimate made from its traces. */
export type AppCostBasis = "estimate";

export type AppCostRow = {
	/** The service name; "" for spans that name no service. */
	app: string;
	/** Priced usage the app's traces recorded in the window (tokens × model price). */
	amount: number;
	/** The part of `amount` on vendors with no connected bill: counted in the total AI cost as an estimate. */
	counted: number;
	/** The part of `amount` on vendors whose connected bill counts instead. */
	inBill: number;
	/** The same app's priced usage in the window before. */
	previous: number;
	/** Change on the window before, as a fraction (0.25 = +25%); null when the app spent nothing before. */
	change: number | null;
	calls: number;
	tokens: number;
	/** amount / calls; null with no calls. */
	costPerCall: number | null;
	/** The model the app spent most on in the window. */
	topModel: string | null;
	/** Priced usage on each day of `days`, for the sparkline. */
	daily: number[];
};

export type AppCostReport = {
	window: { start: string; end: string };
	previousWindow: { start: string; end: string };
	currency: "USD";
	basis: AppCostBasis;
	/** UTC days the sparklines cover. */
	days: string[];
	apps: AppCostRow[];
	totals: { amount: number; counted: number; inBill: number; previous: number; calls: number; tokens: number };
	/** Vendors whose connected bill counts instead of the apps' priced usage. */
	billedVendors: string[];
};

/** The traces of one app, on the trace explorer's own filter. */
export function appTracesHref(app: string): string {
	const params = new URLSearchParams();
	if (app) params.set("services", app);
	const query = params.toString();
	return query ? `${LOGS_TRACES_PATH}?${query}` : LOGS_TRACES_PATH;
}

/** SHIELD: drill-down (F1) — at most this many priced calls in an app's panel, costliest first. */
export const APP_CALLS_LIMIT = 50;

/** One priced model call of an app: its trace, model, tokens and recorded cost. */
export type AppCall = { traceId: string; spanId: string; at: string; operation: string; model: string; cost: number; inputTokens: number; outputTokens: number };

export type AppCalls = { app: string; calls: AppCall[]; truncated: boolean };
