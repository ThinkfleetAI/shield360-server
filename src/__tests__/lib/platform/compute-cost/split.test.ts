import { splitByRequests } from "@/lib/platform/compute-cost/split";
import type { AppComputeCost } from "@/lib/platform/compute-cost/shared";

function app(name: string, cost: number): AppComputeCost {
	return { app: name, source: "traces", clusters: [], namespaces: [], pods: 1, cost, cpuCost: cost, memoryCost: 0, servicesCost: 0, serversCost: 0, monthly: 0, efficiency: null, services: [] };
}

const base = {
	apps: [app("shop", 100), app("jobs", 30)],
	hours: 24,
	totals: [{ app: "shop", requests: 1000, durationNs: 1000 }],
};

describe("splitting an app's cost by its requests", () => {
	it("gives each route its share of the app's server time", () => {
		const out = splitByRequests({
			...base,
			routes: [
				{ app: "shop", key: "GET /orders", requests: 900, durationNs: 250 },
				{ app: "shop", key: "POST /export", requests: 100, durationNs: 750 },
			],
			customers: [],
		});
		expect(out.routes.map((r) => [r.route, r.cost, r.share])).toEqual([
			["POST /export", 75, 0.75],
			["GET /orders", 25, 0.25],
		]);
		// $75 over 100 requests is $750 per thousand.
		expect(out.routes[0].perThousand).toBe(750);
		expect(out.routes[0].monthly).toBeCloseTo((75 * 730) / 24, 1);
		// jobs has a cost but no requests: not split.
		expect(out.unsplitApps).toEqual(["jobs"]);
	});

	it("adds a customer up over apps, keeps untagged requests apart, and names a customer where it can", () => {
		const out = splitByRequests({
			apps: [app("shop", 100), app("search", 50)],
			hours: 24,
			totals: [
				{ app: "shop", requests: 10, durationNs: 100 },
				{ app: "search", requests: 10, durationNs: 100 },
			],
			routes: [],
			customers: [
				{ app: "shop", key: "acme", requests: 4, durationNs: 40 },
				{ app: "search", key: "acme", requests: 5, durationNs: 50 },
				{ app: "shop", key: "globex", requests: 1, durationNs: 10 },
				{ app: "shop", key: "", requests: 5, durationNs: 50 },
			],
			names: new Map([["acme", "Acme Corp"]]),
		});
		expect(out.customers[0]).toMatchObject({ customer: "acme", name: "Acme Corp", cost: 65, requests: 9 });
		expect(out.customers[0].apps).toEqual([
			{ app: "shop", cost: 40 },
			{ app: "search", cost: 25 },
		]);
		expect(out.customers[1]).toMatchObject({ customer: "globex", name: null, cost: 10 });
		expect(out.untagged).toMatchObject({ customer: "", cost: 50 });
	});

	it("skips rows of apps with no cost or no request time, and never gives a row more than its app", () => {
		const out = splitByRequests({
			apps: [app("shop", 10), app("free", 0)],
			hours: 24,
			totals: [
				{ app: "shop", requests: 1, durationNs: 10 },
				{ app: "free", requests: 1, durationNs: 10 },
				{ app: "zero", requests: 1, durationNs: 0 },
			],
			routes: [
				{ app: "shop", key: "GET /", requests: 1, durationNs: 50 },
				{ app: "free", key: "GET /", requests: 1, durationNs: 10 },
				{ app: "ghost", key: "GET /", requests: 1, durationNs: 10 },
			],
			customers: [],
		});
		expect(out.routes).toHaveLength(1);
		expect(out.routes[0]).toMatchObject({ cost: 10, share: 1 });
	});
});
