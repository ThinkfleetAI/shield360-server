/**
 * @jest-environment jsdom
 */
// SHIELD: cost per end customer — Costs → Customers: loading, error, empty,
// the table with revenue, margin and the threshold flag, the untagged bucket,
// search, the reconciliation warning and the drill-down request.

const fetchState: { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean } = {};
const fireRequest = jest.fn();

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest, ...fetchState }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));
jest.mock("@/components/(playground)/costs/customer-revenue", () => () => null);

import { fireEvent, render, screen } from "@testing-library/react";
import CustomerCosts from "@/components/(playground)/costs/customer-costs";
import * as m from "@/constants/messages/en";
import type { CustomerCostReport, CustomerCostRow } from "@/lib/platform/end-customers/shared";
import { useRootStore } from "@/store";

const ROW = (over: Partial<CustomerCostRow>): CustomerCostRow => ({
	customer: "acme",
	name: null,
	amount: 40,
	counted: 30,
	inBill: 10,
	previous: 20,
	change: 1,
	calls: 14,
	tokens: 1400,
	topModel: "gpt-4o",
	daily: [1, 2, 3],
	apps: [{ app: "support", amount: 40, calls: 14 }],
	revenue: 100,
	revenueSources: ["manual"],
	revenueCurrency: null,
	margin: 0.6,
	costShare: 0.4,
	flagged: true,
	...over,
});

const REPORT: CustomerCostReport = {
	window: { start: "2026-10-01T00:00:00.000Z", end: "2026-10-11T00:00:00.000Z" },
	previousWindow: { start: "2026-09-21T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z" },
	currency: "USD",
	basis: "estimate",
	days: ["2026-10-01", "2026-10-02", "2026-10-03"],
	customers: [ROW({ name: "Acme Corp" }), ROW({ customer: "globex", amount: 5, revenue: null, margin: null, costShare: null, flagged: false, change: null, revenueSources: [] })],
	omitted: 0,
	untagged: ROW({ customer: "", amount: 1, revenue: null, margin: null, costShare: null, flagged: false, revenueSources: [] }),
	totals: { amount: 46, counted: 36, inBill: 10, calls: 30, tokens: 3000, tagged: 45, untagged: 1, revenue: 100, customers: 2, flagged: 1 },
	threshold: 0.3,
	hashTenantIds: false,
	billedVendors: ["anthropic"],
	checks: { customersMatchApps: true, differences: [] },
};

const STATE = {
	filter: { details: { timeLimit: { start: new Date("2026-10-01"), end: new Date("2026-10-11") } } },
	databaseConfig: { ping: { status: "success" } },
};

beforeEach(() => {
	fireRequest.mockReset();
	for (const key of Object.keys(fetchState)) delete fetchState[key as keyof typeof fetchState];
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(STATE));
});

describe("CustomerCosts", () => {
	it("asks for the report for the filter's window", () => {
		Object.assign(fetchState, { isLoading: true });
		render(<CustomerCosts />);
		expect(fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/costs/customers", requestType: "POST" }));
		expect(screen.getByText("Loading...")).toBeTruthy();
	});

	it("says when it could not load", () => {
		Object.assign(fetchState, { error: "boom", isFetched: true });
		render(<CustomerCosts />);
		expect(screen.getByText(m.END_CUSTOMERS_LOAD_FAILED)).toBeTruthy();
	});

	it("says when no call was tagged with a customer", () => {
		Object.assign(fetchState, { data: { ...REPORT, customers: [], untagged: null }, isFetched: true });
		render(<CustomerCosts />);
		expect(screen.getByText(m.END_CUSTOMERS_EMPTY)).toBeTruthy();
	});

	it("lists customers with revenue, margin and the threshold flag, and the untagged calls", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CustomerCosts />);
		expect(screen.getByText("Acme Corp")).toBeTruthy();
		expect(screen.getByText("globex")).toBeTruthy();
		expect(screen.getByText("60%")).toBeTruthy();
		expect(screen.getByText(m.END_CUSTOMERS_FLAGGED)).toBeTruthy();
		expect(screen.getAllByText(m.END_CUSTOMERS_UNTAGGED).length).toBeGreaterThan(0);
		expect(screen.getByText(m.END_CUSTOMERS_TILE_FLAGGED_HINT("30%"))).toBeTruthy();
		expect(screen.getByRole("img", { name: m.APP_COSTS_SPARK_LABEL("Acme Corp") })).toBeTruthy();
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("searches by id or name", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CustomerCosts />);
		fireEvent.change(screen.getByLabelText(m.END_CUSTOMERS_SEARCH), { target: { value: "glob" } });
		expect(screen.queryByText("Acme Corp")).toBeNull();
		expect(screen.getByText("globex")).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.END_CUSTOMERS_SEARCH), { target: { value: "nobody" } });
		expect(screen.getByText(m.END_CUSTOMERS_NO_MATCH)).toBeTruthy();
	});

	it("warns when the customers do not add up to the apps", () => {
		Object.assign(fetchState, { data: { ...REPORT, checks: { customersMatchApps: false, differences: [{ app: "support", apps: 36, customers: 6 }] } }, isFetched: true });
		render(<CustomerCosts />);
		expect(screen.getByRole("status").textContent).toContain("support");
	});

	it("opens a customer's cost by app and model", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<CustomerCosts />);
		fireEvent.click(screen.getAllByText(m.END_CUSTOMERS_VIEW_DETAIL)[0]);
		const call = fireRequest.mock.calls.find(([args]) => args.url === "/api/costs/customers/detail");
		expect(JSON.parse(call![0].body)).toEqual({ timeLimit: { start: "a", end: "b" }, customer: "acme" });
	});
});
