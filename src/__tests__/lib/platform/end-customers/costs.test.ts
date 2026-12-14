/**
 * @jest-environment node
 */
// SHIELD: cost per end customer — composed from the one ledger's rows (the
// app cost read with the customer added to its grouping). The customers,
// untagged calls included, add up to the apps; revenue is weighted by the
// share of each month the window covers; margin and the threshold flag come
// from it; the read binds every value and adds the customer only when asked.

jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/platform/llm/cost", () => ({ getProviderKeyPath: () => ({ paths: [], keyPath: "SpanAttributes['gen_ai.system']" }) }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { readAppUsage, splitByApp, splitByCustomer, type AppUsageRow } from "@/lib/platform/spend/app-cost";
import { customerRowsOf, LEDGER_CUSTOMERS } from "@/lib/platform/spend/ai-cost";
import { composeCustomerCosts, composeCustomerDetail, reconcile } from "@/lib/platform/end-customers/costs";
import { DEFAULT_END_CUSTOMER_SETTINGS } from "@/lib/platform/end-customers/settings";

const window = { start: new Date("2026-10-01T00:00:00Z"), end: new Date("2026-10-11T00:00:00Z") };
const row = (app: string, customer: string, vendor: string, amount: number, calls = 1, model = `${vendor}-m`): AppUsageRow => ({ app, customer, provider: vendor, model, vendor, amount, calls, tokens: calls * 100 });

const current = [
	row("support", "acme", "openai", 30, 10),
	row("support", "globex", "openai", 5, 2),
	row("support", "", "openai", 1, 1),
	row("search", "acme", "anthropic", 10, 4, "claude-sonnet"),
];
const plain = (rows: AppUsageRow[]) => {
	const byKey = new Map<string, AppUsageRow>();
	for (const r of rows) {
		const key = `${r.app}|${r.provider}|${r.model}`;
		const e = byKey.get(key) ?? { ...r, customer: undefined, amount: 0, calls: 0, tokens: 0 };
		e.amount += r.amount;
		e.calls += r.calls;
		e.tokens += r.tokens;
		byKey.set(key, e);
	}
	return Array.from(byKey.values());
};

function compose(over: Partial<Parameters<typeof composeCustomerCosts>[0]> = {}) {
	return composeCustomerCosts({
		window,
		current,
		previous: [row("support", "acme", "openai", 20)],
		daily: [{ app: "support", customer: "acme", day: "2026-10-02", amount: 3 }],
		plainApps: plain(current),
		billedVendors: new Set(["anthropic"]),
		// October has 31 days; the window covers 10 of them.
		revenue: [
			{ customerId: "acme", month: "2026-10", amount: 310, currency: "USD", source: "manual" },
			{ customerId: "globex", month: "2026-10", amount: 31, currency: "EUR", source: "csv" },
			{ customerId: "initech", month: "2026-10", amount: 62, currency: "USD", source: "base316" },
		],
		names: new Map([["acme", "Acme Corp"]]),
		settings: { ...DEFAULT_END_CUSTOMER_SETTINGS },
		...over,
	});
}

describe("the customer split of the app rows", () => {
	it("adds up to the apps, untagged calls included", () => {
		const customers = splitByCustomer(current, new Set());
		const apps = splitByApp(current, new Set());
		const total = (xs: { amount: number }[]) => xs.reduce((t, x) => t + x.amount, 0);
		expect(total(customers)).toBeCloseTo(total(apps), 6);
		expect(customers.find((c) => c.customer === "")?.amount).toBe(1);
		expect(customers[0]).toEqual(expect.objectContaining({ customer: "acme", amount: 40, calls: 14, topModel: "openai-m" }));
		expect(customers[0].apps.map((a) => a.app)).toEqual(["support", "search"]);
	});

	it("splits a customer's usage into counted and inside a connected bill, like the apps", () => {
		const acme = splitByCustomer(current, new Set(["anthropic"])).find((c) => c.customer === "acme")!;
		expect([acme.counted, acme.inBill]).toEqual([30, 10]);
	});

	it("names the largest customers in the headline, the untagged bucket and the long tail as one row", () => {
		const many = Array.from({ length: LEDGER_CUSTOMERS + 5 }, (_, i) => row("a", `c${i}`, "openai", i + 1));
		const rows = customerRowsOf([...many, row("a", "", "openai", 7)], new Set());
		expect(rows.filter((r) => r.customer && !r.other)).toHaveLength(LEDGER_CUSTOMERS);
		expect(rows.find((r) => r.customer === "" && !r.other)?.amount).toBe(7);
		const other = rows.find((r) => r.other)!;
		expect(other.amount).toBe(1 + 2 + 3 + 4 + 5);
		expect(rows.reduce((t, r) => t + r.amount, 0)).toBeCloseTo(many.reduce((t, r) => t + r.amount, 0) + 7, 6);
	});
});

describe("the Customers tab", () => {
	it("reconciles the customers against the plain app read", () => {
		const report = compose();
		expect(report.checks).toEqual({ customersMatchApps: true, differences: [] });
		expect(report.totals.amount).toBe(46);
		expect(report.totals.tagged).toBe(45);
		expect(report.totals.untagged).toBe(1);
		expect(report.untagged?.customer).toBe("");
	});

	it("says which app differs when the customer rows do not add up", () => {
		const checks = reconcile(plain(current), current.slice(1));
		expect(checks.customersMatchApps).toBe(false);
		expect(checks.differences).toEqual([{ app: "support", apps: 36, customers: 6 }]);
	});

	it("weights revenue by the share of the month, works out margin and flags past the threshold", () => {
		const acme = compose().customers.find((c) => c.customer === "acme")!;
		// 310 × 10/31 = 100; cost 40 → margin 60%, share 40% > 30%.
		expect(acme).toEqual(expect.objectContaining({ name: "Acme Corp", revenue: 100, margin: 0.6, costShare: 0.4, flagged: true, revenueSources: ["manual"] }));
		expect(acme.previous).toBe(20);
		expect(acme.change).toBe(1);
		expect(acme.daily[1]).toBe(3);
	});

	it("never sets revenue in another currency against USD cost", () => {
		const globex = compose().customers.find((c) => c.customer === "globex")!;
		expect(globex).toEqual(expect.objectContaining({ revenue: 10, revenueCurrency: "EUR", margin: null, costShare: null, flagged: false }));
		expect(compose().totals.revenue).toBe(100 + 20);
	});

	it("lists a customer with revenue and no AI use at full margin", () => {
		const initech = compose().customers.find((c) => c.customer === "initech")!;
		expect(initech).toEqual(expect.objectContaining({ amount: 0, revenue: 20, margin: 1, costShare: 0, flagged: false }));
	});

	it("uses the organisation's threshold", () => {
		const report = compose({ settings: { hashTenantIds: true, costShareThreshold: 0.5 } });
		expect(report.customers.find((c) => c.customer === "acme")!.flagged).toBe(false);
		expect(report.threshold).toBe(0.5);
		expect(report.hashTenantIds).toBe(true);
	});

	it("groups one customer's rows by app and model", () => {
		const detail = composeCustomerDetail("acme", "Acme Corp", current.filter((r) => r.customer === "acme"));
		expect(detail.byApp.map((a) => [a.app, a.amount, a.models.map((m) => m.model)])).toEqual([
			["support", 30, ["openai-m"]],
			["search", 10, ["claude-sonnet"]],
		]);
		expect(detail.totals).toEqual({ amount: 40, calls: 14, tokens: 1400 });
	});
});

describe("the read", () => {
	beforeEach(() => (dataCollector as jest.Mock).mockReset().mockResolvedValue({ data: [], err: null }));

	it("adds the customer to the grouping only when asked, and binds a customer filter", async () => {
		await readAppUsage("tenant-a", window);
		expect((dataCollector as jest.Mock).mock.calls[0][0].query).not.toContain("shield360.customer.tenant_id");
		const hostile = "x' OR 1=1 --";
		await readAppUsage("tenant-a", window, { byCustomer: true, customer: hostile });
		const { query, query_params } = (dataCollector as jest.Mock).mock.calls[1][0];
		expect(query).toContain("SpanAttributes['shield360.customer.tenant_id']");
		expect(query).toContain("GROUP BY app, customer, provider, model");
		expect(query).toContain("{customer:String}");
		expect(query).not.toContain(hostile);
		expect(query_params.customer).toBe(hostile);
	});

	it("returns the customer on each row of a split read", async () => {
		(dataCollector as jest.Mock).mockResolvedValue({ data: [{ app: "a", customer: "acme", provider: "openai", model: "m", amount: 1, calls: 1, tokens: 5 }], err: null });
		const rows = await readAppUsage("tenant-a", window, { byCustomer: true });
		expect(rows[0].customer).toBe("acme");
	});
});
