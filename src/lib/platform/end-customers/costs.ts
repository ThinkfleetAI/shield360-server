import { readAppDaily, readAppUsage, splitByCustomer, windowDays, type AppDayRow, type AppUsageRow } from "@/lib/platform/spend/app-cost";
import { customerNames, revenueForWindow } from "./revenue";
import { getEndCustomerSettings, organisationOfTenant, DEFAULT_END_CUSTOMER_SETTINGS, type EndCustomerSettings } from "./settings";
import { marginOf, revenueInWindow, type CustomerCostReport, type CustomerCostRow, type CustomerDetail, type RevenueRow } from "./shared";

// SHIELD: cost per end customer — the Costs → Customers tab, composed from
// the one ledger's rows: the app cost read (spend/app-cost.ts) with the
// customer added to its grouping. Nothing here prices anything; a customer's
// cost is the priced usage its tagged calls recorded, split by the same
// connected-bill rule the headline uses, and the untagged calls are a bucket
// of their own so the customers add up to the apps.
//
// Reconciliation: the apps read without the customer split (what the Apps
// tab and the headline count) is read alongside, and each app's customer
// rows must add up to it.

type Window = { start: Date; end: Date };

/** Customers named one by one; the rest still count in the totals. */
export const MAX_CUSTOMER_ROWS = 2000;

const cents = (v: number) => Math.round(v * 100) / 100;
const micros = (v: number) => Math.round(v * 1e6) / 1e6;

/** Per app, the plain read against the customer rows summed; apps that differ by more than a rounding slack. */
export function reconcile(plain: AppUsageRow[], byCustomer: AppUsageRow[]): CustomerCostReport["checks"] {
	const sumBy = (rows: AppUsageRow[]) => {
		const out = new Map<string, number>();
		for (const row of rows) out.set(row.app, (out.get(row.app) ?? 0) + row.amount);
		return out;
	};
	const a = sumBy(plain);
	const c = sumBy(byCustomer);
	const differences: CustomerCostReport["checks"]["differences"] = [];
	for (const app of Array.from(new Set([...Array.from(a.keys()), ...Array.from(c.keys())]))) {
		const apps = a.get(app) ?? 0;
		const customers = c.get(app) ?? 0;
		// Each row is a float sum of its own; allow a millionth per dollar and a hundredth of a cent.
		if (Math.abs(apps - customers) > Math.max(0.0001, Math.abs(apps) * 1e-6)) differences.push({ app, apps: micros(apps), customers: micros(customers) });
	}
	return { customersMatchApps: differences.length === 0, differences };
}

/** Composes the tab's report from the reads. Exported for tests. */
export function composeCustomerCosts(input: {
	window: Window;
	current: AppUsageRow[];
	previous: AppUsageRow[];
	daily: AppDayRow[];
	plainApps: AppUsageRow[];
	billedVendors: Set<string>;
	revenue: RevenueRow[];
	names: Map<string, string>;
	settings: EndCustomerSettings;
}): CustomerCostReport {
	const span = input.window.end.getTime() - input.window.start.getTime();
	const previousWindow = { start: new Date(input.window.start.getTime() - span), end: input.window.start };
	const days = windowDays(input.window);
	const dayIndex = new Map(days.map((d, i) => [d, i]));
	const previousBy = new Map<string, number>();
	for (const row of input.previous) previousBy.set(row.customer ?? "", (previousBy.get(row.customer ?? "") ?? 0) + row.amount);
	const dailyBy = new Map<string, number[]>();
	for (const row of input.daily) {
		const i = dayIndex.get(row.day);
		if (i === undefined) continue;
		const key = row.customer ?? "";
		const series = dailyBy.get(key) ?? days.map(() => 0);
		series[i] += row.amount;
		dailyBy.set(key, series);
	}
	const revenue = revenueInWindow(input.revenue, input.window);
	const threshold = input.settings.costShareThreshold;

	const rowOf = (split: ReturnType<typeof splitByCustomer>[number]): CustomerCostRow => {
		const previous = micros(previousBy.get(split.customer) ?? 0);
		const r = split.customer ? revenue.get(split.customer) : undefined;
		const usd = r && r.currency === "USD" ? r.amount : null;
		const { margin, costShare } = marginOf(split.amount, usd);
		return {
			customer: split.customer,
			name: split.customer ? input.names.get(split.customer) ?? null : null,
			amount: split.amount,
			counted: split.counted,
			inBill: split.inBill,
			previous,
			change: previous > 0 ? Math.round(((split.amount - previous) / previous) * 1000) / 1000 : null,
			calls: split.calls,
			tokens: split.tokens,
			topModel: split.topModel,
			daily: (dailyBy.get(split.customer) ?? days.map(() => 0)).map(micros),
			apps: split.apps,
			revenue: r ? (usd ?? r.amount) : null,
			revenueSources: r?.sources ?? [],
			revenueCurrency: r && r.currency !== "USD" ? r.currency : null,
			margin,
			costShare,
			flagged: costShare !== null && costShare > threshold,
		};
	};

	const splits = splitByCustomer(input.current, input.billedVendors);
	// Customers with revenue but no AI use this window still show (cost 0, full margin).
	const seen = new Set(splits.map((s) => s.customer));
	for (const customer of Array.from(revenue.keys())) {
		if (!seen.has(customer)) splits.push({ customer, amount: 0, counted: 0, inBill: 0, calls: 0, tokens: 0, topModel: null, apps: [] });
	}
	const all = splits.map(rowOf);
	const untagged = all.find((row) => row.customer === "") ?? null;
	const tagged = all.filter((row) => row.customer !== "").sort((a, b) => b.amount - a.amount || a.customer.localeCompare(b.customer));
	const sum = (rows: CustomerCostRow[], pick: (row: CustomerCostRow) => number) => rows.reduce((t, row) => t + pick(row), 0);
	const everyone = untagged ? [...tagged, untagged] : tagged;

	return {
		window: { start: input.window.start.toISOString(), end: input.window.end.toISOString() },
		previousWindow: { start: previousWindow.start.toISOString(), end: previousWindow.end.toISOString() },
		currency: "USD",
		basis: "estimate",
		days,
		customers: tagged.slice(0, MAX_CUSTOMER_ROWS),
		omitted: Math.max(0, tagged.length - MAX_CUSTOMER_ROWS),
		untagged,
		totals: {
			amount: cents(sum(everyone, (r) => r.amount)),
			counted: cents(sum(everyone, (r) => r.counted)),
			inBill: cents(sum(everyone, (r) => r.inBill)),
			calls: sum(everyone, (r) => r.calls),
			tokens: sum(everyone, (r) => r.tokens),
			tagged: cents(sum(tagged, (r) => r.amount)),
			untagged: cents(untagged?.amount ?? 0),
			revenue: cents(sum(tagged, (r) => (r.revenueCurrency ? 0 : r.revenue ?? 0))),
			customers: tagged.length,
			flagged: tagged.filter((r) => r.flagged).length,
		},
		threshold,
		hashTenantIds: input.settings.hashTenantIds,
		billedVendors: Array.from(input.billedVendors).sort(),
		checks: reconcile(input.plainApps, input.current),
	};
}

async function settingsFor(tenantId: string): Promise<EndCustomerSettings> {
	const organisationId = await organisationOfTenant(tenantId).catch(() => null);
	if (!organisationId) return { ...DEFAULT_END_CUSTOMER_SETTINGS };
	return (await getEndCustomerSettings(organisationId)).settings;
}

/** The Costs → Customers tab for one environment and window. Throws when the usage cannot be read. */
export async function readCustomerCosts(tenantId: string, window: Window): Promise<CustomerCostReport> {
	const span = window.end.getTime() - window.start.getTime();
	const previousWindow = { start: new Date(window.start.getTime() - span), end: window.start };
	const days = windowDays(window);
	const sparkWindow = days.length ? { start: new Date(Math.max(window.start.getTime(), Date.parse(`${days[0]}T00:00:00Z`))), end: window.end } : window;
	const { connectedBillSources, vendorsBilled } = await import("@/lib/platform/spend/ai-cost");
	const [current, previous, daily, plainApps, sources, revenue, names, settings] = await Promise.all([
		readAppUsage(tenantId, window, { byCustomer: true }),
		readAppUsage(tenantId, previousWindow, { byCustomer: true }),
		readAppDaily(tenantId, sparkWindow, { byCustomer: true }),
		readAppUsage(tenantId, window),
		connectedBillSources(tenantId),
		revenueForWindow(tenantId, window),
		customerNames(tenantId).catch(() => new Map<string, string>()),
		settingsFor(tenantId),
	]);
	return composeCustomerCosts({ window, current, previous, daily, plainApps, billedVendors: vendorsBilled(sources), revenue, names, settings });
}

/** Groups one customer's rows by app and model. Exported for tests. */
export function composeCustomerDetail(customer: string, name: string | null, rows: AppUsageRow[]): CustomerDetail {
	const byApp = new Map<string, CustomerDetail["byApp"][number]>();
	for (const row of rows) {
		const entry = byApp.get(row.app) ?? { app: row.app, amount: 0, calls: 0, tokens: 0, models: [] };
		entry.amount += row.amount;
		entry.calls += row.calls;
		entry.tokens += row.tokens;
		entry.models.push({ model: row.model, provider: row.provider, amount: micros(row.amount), calls: row.calls, tokens: row.tokens });
		byApp.set(row.app, entry);
	}
	const apps = Array.from(byApp.values())
		.map((entry) => ({ ...entry, amount: micros(entry.amount), models: entry.models.sort((a, b) => b.amount - a.amount || a.model.localeCompare(b.model)) }))
		.sort((a, b) => b.amount - a.amount || a.app.localeCompare(b.app));
	return {
		customer,
		name,
		byApp: apps,
		totals: { amount: cents(apps.reduce((t, a) => t + a.amount, 0)), calls: apps.reduce((t, a) => t + a.calls, 0), tokens: apps.reduce((t, a) => t + a.tokens, 0) },
	};
}

/** One customer's cost by app and model ("" is the untagged calls). */
export async function readCustomerDetail(tenantId: string, window: Window, customer: string): Promise<CustomerDetail> {
	const [rows, names] = await Promise.all([readAppUsage(tenantId, window, { customer }), customerNames(tenantId).catch(() => new Map<string, string>())]);
	return composeCustomerDetail(customer, customer ? names.get(customer) ?? null : null, rows);
}

/**
 * Month to date, each customer whose AI cost is over `share` of its revenue:
 * what the margin alert reads. The same report the tab shows.
 */
export async function customersOverShare(tenantId: string, now: Date, share?: number): Promise<{ threshold: number; over: { customer: string; name: string | null; cost: number; revenue: number; costShare: number }[] }> {
	const window = { start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)), end: now };
	if (window.end.getTime() <= window.start.getTime()) return { threshold: share ?? DEFAULT_END_CUSTOMER_SETTINGS.costShareThreshold, over: [] };
	const report = await readCustomerCosts(tenantId, window);
	const threshold = share ?? report.threshold;
	const over = report.customers
		.filter((row) => row.costShare !== null && row.costShare > threshold)
		.map((row) => ({ customer: row.customer, name: row.name, cost: row.amount, revenue: row.revenue ?? 0, costShare: row.costShare as number }))
		.sort((a, b) => b.costShare - a.costShare);
	return { threshold, over };
}
