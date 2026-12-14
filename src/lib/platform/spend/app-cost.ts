import { dataCollector, OTEL_TRACES_TABLE_NAME } from "@/lib/platform/common";
import { EXCLUDE_CODING_AGENT_WHERE } from "@/helpers/server/platform";
import { readCoverage } from "@/lib/platform/telemetry/trace-rollups/coverage";
import { rollupReadsEnabled } from "@/lib/platform/telemetry/trace-rollups/reads";
import { END_CUSTOMER_SQL, finiteFloat } from "@/lib/platform/telemetry/trace-rollups/schema";
import { consoleLog } from "@/utils/log";
import { attributeNotEmptySql } from "@/lib/clickhouse-attribute";
import { appCostExprs, appDailyRollupSql, appUsageRollupSql, APP_COST_ROLLUP_MIN_HOURS } from "./app-cost-rollup";
import { billingVendorOf } from "./types";
import type { AppCostReport, AppCostRow } from "./app-cost-shared";

// SHIELD: cost per app — the one read of what instrumented applications'
// model calls cost, split by the app (service) that made them.
//
// The headline AI cost (spend/ai-cost.ts) counts application usage from this
// read: it sums these rows by vendor, so the apps' priced usage on the Costs →
// Apps tab, in the Finance ledger's split by app, in an app budget and in an
// app's spend alert are the same rows the total is made from — not a second
// engine. Per row:
//
//   app       ServiceName, else the resource's service.name, else the legacy
//             gen_ai.application_name span attribute ("" when none)
//   amount    sum of the cost each call recorded (gen_ai.usage.cost): tokens
//             × the model's price. Always an estimate.
//   calls     model calls with a recorded cost
//   tokens    input + output tokens
//
// Coding-agent telemetry is left out: the collector counts its usage.
// Every value a caller passes (window, app, zone) is a bound parameter; the
// tenant is the data source the query runs on (one database per project).

export type AppUsageRow = {
	app: string;
	provider: string;
	model: string;
	vendor: string;
	amount: number;
	calls: number;
	tokens: number;
	/** SHIELD: cost per end customer — the tenant id the calls were tagged with ("" untagged); only on a byCustomer read. */
	customer?: string;
};
export type AppDayRow = { app: string; day: string; amount: number; customer?: string };

const APP_PATHS = ["ServiceName", "ResourceAttributes['service.name']", "SpanAttributes['gen_ai.application_name']"];
/** The app a span belongs to, as SQL. Fixed text only. */
export const APP_NAME_SQL = `coalesce(${APP_PATHS.map((p) => `nullIf(${p}, '')`).join(", ")}, '')`;

// SHIELD: cost per end customer — the builder's customer a call was tagged
// with (SDK setCustomer / customer context), on the span or its resource, as
// ingest stored it (end-customers/identity.ts). "" when untagged. The span
// rollups keep the same expression as their `customer` dimension.
/** The customer a span was tagged with, as SQL. Fixed text only. */
export const CUSTOMER_SQL = END_CUSTOMER_SQL;

const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};

const exprs = appCostExprs;

// SHIELD: the sums, as the span rollups' measures compute them (schema.ts
// MEASURES, plan.ts PARTIALS), so a window read from otel_traces and one read
// from the rollups give the same figures. A cost of "nan" or "inf" counts 0
// (before, it made the whole sum NaN), and a negative token count is summed
// as given (before, 0): neither is a value a model call reports.
const amountSql = (cost: string) => `sum(${finiteFloat(cost)})`;
const tokensSql = (input: string, output: string) => `sum(toInt64OrZero(${input}) + toInt64OrZero(${output}))`;

type Window = { start: Date; end: Date };

export function whereOf(cost: string, app: string | undefined, customer?: string): string {
	return [
		"Timestamp >= parseDateTime64BestEffort({start:String})",
		"Timestamp < parseDateTime64BestEffort({end:String})",
		attributeNotEmptySql(cost),
		EXCLUDE_CODING_AGENT_WHERE,
		...(app !== undefined ? [`${APP_NAME_SQL} = {app:String}`] : []),
		// SHIELD: cost per end customer — one customer ("" is the untagged calls).
		...(customer !== undefined ? [`${CUSTOMER_SQL} = {customer:String}`] : []),
	].join(" AND ");
}

/** SHIELD: what a read may narrow to and split by. */
export type UsageReadOptions = {
	app?: string;
	/** Only calls tagged with this customer ("" for untagged calls). */
	customer?: string;
	/** Add the customer to the grouping: each row is one app × provider × model × customer. */
	byCustomer?: boolean;
};

function boundOf(window: Window, options: UsageReadOptions, extra: Record<string, string> = {}): Record<string, string> {
	const params: Record<string, string> = { start: window.start.toISOString(), end: window.end.toISOString(), ...extra };
	if (options.app !== undefined) params.app = options.app;
	if (options.customer !== undefined) params.customer = options.customer;
	return params;
}

async function run(query: string, params: Record<string, string>, tenantId: string, what: string): Promise<Record<string, unknown>[]> {
	const { data, err } = await dataCollector({ query, query_params: params }, "query", tenantId);
	if (err) {
		// A data source with no traces table yet has no app cost, not a broken page.
		if (/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) return [];
		consoleLog(`${what} query failed: ${String(err).slice(0, 300)}`);
		throw new Error(`${what} could not be read.`);
	}
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

/**
 * SHIELD: the rows from the span rollups (app-cost-rollup.ts), or null when
 * they cannot answer this read exactly — rollup reads off, a short window,
 * hours the rollups do not hold, or a failed read — and otel_traces is read
 * as before.
 */
async function fromRollups(
	tenantId: string,
	window: Window,
	plan: (coverage: Awaited<ReturnType<typeof readCoverage>>) => { sql: string } | null,
	params: Record<string, string>,
	what: string
): Promise<Record<string, unknown>[] | null> {
	if (!rollupReadsEnabled()) return null;
	if (!(window.end.getTime() - window.start.getTime() > APP_COST_ROLLUP_MIN_HOURS * 3_600_000)) return null;
	try {
		const coverage = await readCoverage(
			OTEL_TRACES_TABLE_NAME,
			(query) => dataCollector({ query }, "query", tenantId) as Promise<{ data?: unknown; err?: unknown }>,
			tenantId
		);
		const planned = plan(coverage);
		if (!planned) return null;
		const { data, err } = await dataCollector({ query: planned.sql, query_params: params }, "query", tenantId);
		if (err || !Array.isArray(data)) {
			consoleLog(`${what} fell back to otel_traces: ${String(err).slice(0, 300)}`);
			return null;
		}
		return data as Record<string, unknown>[];
	} catch (err) {
		consoleLog(`${what} fell back to otel_traces: ${String(err).slice(0, 300)}`);
		return null;
	}
}

/**
 * Instrumented applications' priced usage in the window, by app, provider and
 * model. With `app`, that app only. Throws when the read fails.
 */
export async function readAppUsage(tenantId: string, window: Window, options: UsageReadOptions = {}): Promise<AppUsageRow[]> {
	const e = exprs();
	const params = boundOf(window, options);
	const split = options.byCustomer === true;
	const rawWhere = whereOf(e.cost, options.app, options.customer);
	const rows =
		(await fromRollups(
			tenantId,
			window,
			(coverage) =>
				appUsageRollupSql({
					tracesTable: OTEL_TRACES_TABLE_NAME,
					start: window.start,
					end: window.end,
					rawWhere,
					app: options.app,
					customer: options.customer,
					coverage,
					byCustomer: split,
					raw: { app: APP_NAME_SQL, customer: CUSTOMER_SQL },
				}),
			params,
			"App cost"
		)) ??
		(await run(
			`SELECT ${APP_NAME_SQL} AS app, ${split ? `${CUSTOMER_SQL} AS customer, ` : ""}${e.provider} AS provider, ${e.model} AS model, ${amountSql(e.cost)} AS amount, count() AS calls, ${tokensSql(e.input, e.output)} AS tokens FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${rawWhere} GROUP BY app, ${split ? "customer, " : ""}provider, model`,
			params,
			tenantId,
			"App cost"
		));
	return rows
		.map((row) => {
			const provider = String(row.provider ?? "");
			const model = String(row.model ?? "");
			return {
				app: String(row.app ?? ""),
				provider,
				model,
				vendor: billingVendorOf(provider || model),
				amount: n(row.amount),
				calls: n(row.calls),
				tokens: n(row.tokens),
				...(split ? { customer: String(row.customer ?? "") } : {}),
			};
		})
		.filter((row) => row.amount > 0 || row.calls > 0);
}

/** Priced usage by app and UTC day (or `zone`'s days), for sparklines and budget history. */
export async function readAppDaily(tenantId: string, window: Window, options: UsageReadOptions & { zone?: string } = {}): Promise<AppDayRow[]> {
	const e = exprs();
	const zone = options.zone || "UTC";
	const params = boundOf(window, options, { zone });
	const split = options.byCustomer === true;
	const rawWhere = whereOf(e.cost, options.app, options.customer);
	const rows =
		(await fromRollups(
			tenantId,
			window,
			(coverage) =>
				appDailyRollupSql({
					tracesTable: OTEL_TRACES_TABLE_NAME,
					start: window.start,
					end: window.end,
					rawWhere,
					app: options.app,
					customer: options.customer,
					coverage,
					byCustomer: split,
					zone,
					raw: { app: APP_NAME_SQL, customer: CUSTOMER_SQL },
				}),
			params,
			"App daily cost"
		)) ??
		(await run(
			`SELECT ${APP_NAME_SQL} AS app, ${split ? `${CUSTOMER_SQL} AS customer, ` : ""}toString(toDate(Timestamp, {zone:String})) AS day, ${amountSql(e.cost)} AS amount FROM ${OTEL_TRACES_TABLE_NAME} WHERE ${rawWhere} GROUP BY app, ${split ? "customer, " : ""}day`,
			params,
			tenantId,
			"App daily cost"
		));
	return rows.map((row) => ({
		app: String(row.app ?? ""),
		day: String(row.day ?? "").slice(0, 10),
		amount: n(row.amount),
		...(split ? { customer: String(row.customer ?? "") } : {}),
	}));
}

/** The rows summed by vendor: the application part of the headline's usage. */
export function appUsageByVendor(rows: AppUsageRow[]): { vendor: string; amount: number }[] {
	const byVendor = new Map<string, number>();
	for (const row of rows) if (row.amount > 0) byVendor.set(row.vendor, (byVendor.get(row.vendor) ?? 0) + row.amount);
	return Array.from(byVendor.entries()).map(([vendor, amount]) => ({ vendor, amount }));
}

const cents = (v: number) => Math.round(v * 100) / 100;
/** Small amounts keep more digits: a call can cost a fraction of a cent. */
const micros = (v: number) => Math.round(v * 1e6) / 1e6;

export type AppSplit = { app: string; amount: number; counted: number; inBill: number; calls: number; tokens: number; topModel: string | null };

/**
 * Each app's priced usage, and how much of it the total counts: usage on a
 * vendor with a connected bill is inside that bill, so only the rest is
 * counted (as an estimate). The same rule the headline applies by vendor
 * (ai-cost.ts usageAgainstBills), so the apps' counted parts add up to the
 * application part of the estimate.
 */
export function splitByApp(rows: AppUsageRow[], billed: Set<string>): AppSplit[] {
	const byApp = new Map<string, AppSplit & { models: Map<string, number> }>();
	for (const row of rows) {
		const entry = byApp.get(row.app) ?? { app: row.app, amount: 0, counted: 0, inBill: 0, calls: 0, tokens: 0, topModel: null, models: new Map() };
		entry.amount += row.amount;
		if (billed.has(row.vendor)) entry.inBill += row.amount;
		else entry.counted += row.amount;
		entry.calls += row.calls;
		entry.tokens += row.tokens;
		if (row.model) entry.models.set(row.model, (entry.models.get(row.model) ?? 0) + row.amount);
		byApp.set(row.app, entry);
	}
	return Array.from(byApp.values())
		.map(({ models, ...entry }) => ({
			...entry,
			amount: micros(entry.amount),
			counted: micros(entry.counted),
			inBill: micros(entry.inBill),
			topModel: Array.from(models.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null,
		}))
		.sort((a, b) => b.amount - a.amount || a.app.localeCompare(b.app));
}

// ---------------------------------------------------------------------------
// SHIELD: cost per end customer — the same rows split by the builder's
// customer instead of (or as well as) the app. Read with byCustomer, the rows
// are app × customer × provider × model, so splitting them by app gives the
// apps exactly as before and splitting them by customer gives customers whose
// amounts add up to the same application usage, untagged calls included.

export type CustomerSplit = {
	/** The tenant id as stored ("" for calls tagged with no customer). */
	customer: string;
	amount: number;
	counted: number;
	inBill: number;
	calls: number;
	tokens: number;
	topModel: string | null;
	/** The customer's priced usage by app, largest first. */
	apps: { app: string; amount: number; calls: number }[];
};

/** Each customer's priced usage and how much of it the total counts (the splitByApp rule). */
export function splitByCustomer(rows: AppUsageRow[], billed: Set<string>): CustomerSplit[] {
	type Entry = Omit<CustomerSplit, "apps" | "topModel"> & { models: Map<string, number>; apps: Map<string, { amount: number; calls: number }> };
	const byCustomer = new Map<string, Entry>();
	for (const row of rows) {
		const key = row.customer ?? "";
		const entry = byCustomer.get(key) ?? { customer: key, amount: 0, counted: 0, inBill: 0, calls: 0, tokens: 0, models: new Map(), apps: new Map() };
		entry.amount += row.amount;
		if (billed.has(row.vendor)) entry.inBill += row.amount;
		else entry.counted += row.amount;
		entry.calls += row.calls;
		entry.tokens += row.tokens;
		if (row.model) entry.models.set(row.model, (entry.models.get(row.model) ?? 0) + row.amount);
		const app = entry.apps.get(row.app) ?? { amount: 0, calls: 0 };
		app.amount += row.amount;
		app.calls += row.calls;
		entry.apps.set(row.app, app);
		byCustomer.set(key, entry);
	}
	return Array.from(byCustomer.values())
		.map(({ models, apps, ...entry }) => ({
			...entry,
			amount: micros(entry.amount),
			counted: micros(entry.counted),
			inBill: micros(entry.inBill),
			topModel: Array.from(models.entries()).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0] ?? null,
			apps: Array.from(apps.entries())
				.map(([app, v]) => ({ app, amount: micros(v.amount), calls: v.calls }))
				.sort((a, b) => b.amount - a.amount || a.app.localeCompare(b.app)),
		}))
		.sort((a, b) => b.amount - a.amount || a.customer.localeCompare(b.customer));
}

const DAY_MS = 86_400_000;
const MAX_SPARK_DAYS = 92;

/** The UTC days a window touches, capped to the last MAX_SPARK_DAYS. */
export function windowDays(window: Window): string[] {
	const out: string[] = [];
	const last = Date.UTC(window.end.getUTCFullYear(), window.end.getUTCMonth(), window.end.getUTCDate());
	const endInclusive = window.end.getTime() === last ? last - DAY_MS : last;
	let t = Date.UTC(window.start.getUTCFullYear(), window.start.getUTCMonth(), window.start.getUTCDate());
	for (; t <= endInclusive; t += DAY_MS) out.push(new Date(t).toISOString().slice(0, 10));
	return out.slice(-MAX_SPARK_DAYS);
}

/** Composes the Apps tab's report from the reads. Exported for tests. */
export function composeAppCosts(input: {
	window: Window;
	current: AppUsageRow[];
	previous: AppUsageRow[];
	daily: AppDayRow[];
	billedVendors: Set<string>;
}): AppCostReport {
	const span = input.window.end.getTime() - input.window.start.getTime();
	const previousWindow = { start: new Date(input.window.start.getTime() - span), end: input.window.start };
	const days = windowDays(input.window);
	const dayIndex = new Map(days.map((d, i) => [d, i]));
	const previousByApp = new Map<string, number>();
	for (const row of input.previous) previousByApp.set(row.app, (previousByApp.get(row.app) ?? 0) + row.amount);
	const dailyByApp = new Map<string, number[]>();
	for (const row of input.daily) {
		const i = dayIndex.get(row.day);
		if (i === undefined) continue;
		const series = dailyByApp.get(row.app) ?? days.map(() => 0);
		series[i] += row.amount;
		dailyByApp.set(row.app, series);
	}

	const apps: AppCostRow[] = splitByApp(input.current, input.billedVendors).map((split) => {
		const previous = micros(previousByApp.get(split.app) ?? 0);
		return {
			app: split.app,
			amount: split.amount,
			counted: split.counted,
			inBill: split.inBill,
			previous,
			change: previous > 0 ? Math.round(((split.amount - previous) / previous) * 1000) / 1000 : null,
			calls: split.calls,
			tokens: split.tokens,
			costPerCall: split.calls > 0 ? micros(split.amount / split.calls) : null,
			topModel: split.topModel,
			daily: (dailyByApp.get(split.app) ?? days.map(() => 0)).map(micros),
		};
	});
	const sum = (pick: (row: AppCostRow) => number) => apps.reduce((total, row) => total + pick(row), 0);
	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString() },
		previousWindow: { start: previousWindow.start.toISOString(), end: previousWindow.end.toISOString() },
		currency: "USD",
		basis: "estimate",
		days,
		apps,
		totals: {
			amount: cents(sum((r) => r.amount)),
			counted: cents(sum((r) => r.counted)),
			inBill: cents(sum((r) => r.inBill)),
			// Apps that spent only in the window before count in its total too.
			previous: cents(Array.from(previousByApp.values()).reduce((a, b) => a + b, 0)),
			calls: sum((r) => r.calls),
			tokens: sum((r) => r.tokens),
		},
		billedVendors: Array.from(input.billedVendors).sort(),
	};
}

/**
 * The Costs → Apps tab: each app's priced usage this window and the one
 * before, calls, tokens, top model and a daily series, and which part the
 * total AI cost counts. Reads the same rows and the same connected bills the
 * headline does.
 */
export async function readApplicationCosts(tenantId: string, window: Window): Promise<AppCostReport> {
	const span = window.end.getTime() - window.start.getTime();
	const previousWindow = { start: new Date(window.start.getTime() - span), end: window.start };
	const days = windowDays(window);
	const sparkWindow = days.length ? { start: new Date(Math.max(window.start.getTime(), Date.parse(`${days[0]}T00:00:00Z`))), end: window.end } : window;
	const { connectedBillSources, vendorsBilled } = await import("./ai-cost");
	const [current, previous, daily, sources] = await Promise.all([
		readAppUsage(tenantId, window),
		readAppUsage(tenantId, previousWindow),
		readAppDaily(tenantId, sparkWindow),
		connectedBillSources(tenantId),
	]);
	return composeAppCosts({ window, current, previous, daily, billedVendors: vendorsBilled(sources) });
}

/** One app's priced usage in a window: what an app budget and an app spend alert read. */
export async function appSpend(tenantId: string, window: Window, app: string): Promise<number> {
	const rows = await readAppUsage(tenantId, window, { app });
	return rows.reduce((total, row) => total + row.amount, 0);
}
