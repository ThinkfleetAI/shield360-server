// SHIELD: compute cost — each app's cost split by the server time of its
// requests, by route and by customer. A request's share is its duration over
// the app's total request duration in the window, so a route that runs
// twice as long, or twice as often, carries twice the cost. Pure.
//
// It is an estimate: time spent waiting on a slow call counts like time spent
// working, and work outside requests (jobs, consumers without a server span)
// is spread over the requests that were traced.

import { money, monthlyOf, type AppComputeCost, type CustomerComputeCost, type RequestSplitReport, type RouteCost } from "./shared";

export type RequestTotal = { app: string; requests: number; durationNs: number };
export type RequestRow = { app: string; key: string; requests: number; durationNs: number };

const MAX_ROUTES = 100;
const MAX_CUSTOMERS = 100;
const MAX_APPS_PER_CUSTOMER = 5;

export function splitByRequests(input: {
	apps: AppComputeCost[];
	hours: number;
	totals: RequestTotal[];
	routes: RequestRow[];
	customers: RequestRow[];
	/** Tenant id → the customer's name, where a billing connector matched one. */
	names?: Map<string, string>;
}): RequestSplitReport {
	const appCost = new Map(input.apps.filter((a) => a.cost > 0).map((a) => [a.app, a.cost]));
	const total = new Map(input.totals.filter((t) => t.durationNs > 0).map((t) => [t.app, t]));
	const shareOf = (row: RequestRow) => {
		const cost = appCost.get(row.app);
		const t = total.get(row.app);
		if (!cost || !t) return null;
		const share = Math.min(1, row.durationNs / t.durationNs);
		return { share, cost: cost * share };
	};

	const routes: RouteCost[] = [];
	for (const row of input.routes) {
		const s = shareOf(row);
		if (!s) continue;
		routes.push({
			app: row.app,
			route: row.key || "(unnamed)",
			requests: row.requests,
			share: Math.round(s.share * 10000) / 10000,
			cost: money(s.cost),
			monthly: monthlyOf(s.cost, input.hours),
			perThousand: row.requests > 0 ? Math.round((s.cost / row.requests) * 1000 * 10000) / 10000 : null,
		});
	}
	routes.sort((a, b) => b.cost - a.cost || a.route.localeCompare(b.route));

	const byCustomer = new Map<string, { requests: number; cost: number; apps: Map<string, number> }>();
	for (const row of input.customers) {
		const s = shareOf(row);
		if (!s) continue;
		const c = byCustomer.get(row.key) ?? { requests: 0, cost: 0, apps: new Map<string, number>() };
		c.requests += row.requests;
		c.cost += s.cost;
		c.apps.set(row.app, (c.apps.get(row.app) ?? 0) + s.cost);
		byCustomer.set(row.key, c);
	}
	const toRow = (customer: string, c: { requests: number; cost: number; apps: Map<string, number> }): CustomerComputeCost => ({
		customer,
		name: (customer && input.names?.get(customer)) || null,
		requests: c.requests,
		cost: money(c.cost),
		monthly: monthlyOf(c.cost, input.hours),
		apps: Array.from(c.apps.entries())
			.sort((a, b) => b[1] - a[1])
			.slice(0, MAX_APPS_PER_CUSTOMER)
			.map(([app, cost]) => ({ app, cost: money(cost) })),
	});
	const untagged = byCustomer.get("");
	const customers = Array.from(byCustomer.entries())
		.filter(([key]) => key !== "")
		.map(([key, c]) => toRow(key, c))
		.sort((a, b) => b.cost - a.cost || a.customer.localeCompare(b.customer));

	return {
		routes: routes.slice(0, MAX_ROUTES),
		customers: customers.slice(0, MAX_CUSTOMERS),
		untagged: untagged ? toRow("", untagged) : null,
		unsplitApps: Array.from(appCost.keys())
			.filter((app) => !total.has(app))
			.sort(),
	};
}
