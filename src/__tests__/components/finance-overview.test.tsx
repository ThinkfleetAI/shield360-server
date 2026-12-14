/**
 * @jest-environment jsdom
 *
 * SHIELD: the Finance overview — every tile is its child page's figure and
 * links there, the working behind a figure opens on request, and the CFO
 * pack is offered for the same period.
 */

const states: Record<string, { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean }> = {};
const fireRequest = jest.fn();
let hookCall = 0;
const URLS = ["/api/finance/ledger", "/api/budgets", "/api/costs/code"];

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/components/(playground)/filter", () => ({ __esModule: true, default: () => null }));
jest.mock("@/components/(playground)/feature-page-header", () => ({ __esModule: true, default: ({ title }: { title: string }) => <h1>{title}</h1> }));
// The page reads three routes, in this order, through three hooks.
jest.mock("@/utils/hooks/useFetchWrapper", () => () => {
	const url = URLS[hookCall++ % URLS.length];
	return { fireRequest, ...(states[url] ?? {}) };
});
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" }, timezone: "UTC" }) }));

import { fireEvent, render, screen } from "@testing-library/react";
import FinanceOverview from "@/components/(playground)/finance/finance-overview";
import * as m from "@/constants/messages/en";
import { useRootStore } from "@/store";

const LEDGER = {
	window: { start: "2026-09-01T00:00:00.000Z", end: "2026-10-01T00:00:00.000Z", zone: "UTC" },
	currency: "USD",
	otherCurrencies: [],
	total: 715,
	previousTotal: 650,
	estimated: 15,
	billedShare: 0.979,
	parts: [
		{ key: "seats", amount: 600, basis: "contract", lines: [{ label: "Engineering Claude", amount: 600, detail: "3 seats × $200.00 a month × 1.00 months", source: "Subscription on file" }], href: "/costs?tab=subscriptions" },
		{ key: "api", amount: 100, basis: "invoice", lines: [], href: "/costs?tab=reconcile" },
		{ key: "estimated", amount: 15, basis: "estimate", lines: [{ label: "google: endpoint usage", amount: 15, detail: "tokens × price", source: "Shield360 price table" }], href: "/costs" },
	],
	excluded: [{ key: "plan-covered", label: "Plan usage at API rates", amount: 900, reason: "Covered by seats on file." }],
	planValue: { covered: 900, untracked: 0, seatCost: 600 },
	waste: { unassignedSeatCost: 200, idleSeats: 2, idleSeatMonthlyCost: 400 },
	byVendor: [{ key: "anthropic", label: "anthropic", amount: 700, estimated: 0 }, { key: "google", label: "google", amount: 15, estimated: 15 }],
	byDepartment: [{ key: "Platform", label: "Platform", amount: 415, estimated: 0 }],
	byPerson: [],
	unattributed: 300,
	freshness: { lastBillDay: "2026-09-30", unpricedResponses: 0, unpricedModels: [] },
	checks: { partsSumToTotal: true, vendorsSumToTotal: true, peopleSumToTotal: true, seatsMatchReport: true },
};

beforeEach(() => {
	hookCall = 0;
	fireRequest.mockClear();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: (s: unknown) => unknown) =>
		selector({ filter: { details: { timeLimit: { start: "a", end: "b" } } }, databaseConfig: { ping: { status: "success" } } })
	);
	states["/api/finance/ledger"] = { data: LEDGER, isFetched: true };
	states["/api/budgets"] = { data: { budgets: [{ enabled: true, status: "over" }, { enabled: true, status: "on_track" }, { enabled: false, status: "over" }] }, isFetched: true };
	states["/api/costs/code"] = { data: { currency: "USD", findings: [{}, {}], savings: { monthlyLow: 10, monthlyHigh: 20 } }, isFetched: true };
});

describe("FinanceOverview", () => {
	it("asks for the ledger, and for the budgets and code savings from their own pages' routes", () => {
		render(<FinanceOverview />);
		const urls = fireRequest.mock.calls.map((c) => c[0].url);
		expect(urls).toEqual(expect.arrayContaining(["/api/finance/ledger", "/api/budgets", "/api/costs/code"]));
	});

	it("shows each figure with the page it comes from", () => {
		render(<FinanceOverview />);
		expect(screen.getByText("$715.00")).toBeTruthy();
		expect(screen.getByText(m.FINANCE_TILE_SPEND_CHANGE("+10.0%", "$650.00"))).toBeTruthy();
		expect(screen.getByText("97.9%")).toBeTruthy();
		// Enabled budgets only: one of two is over.
		expect(screen.getByText("1 / 2")).toBeTruthy();
		expect(screen.getByText("$10.00–$20.00")).toBeTruthy();
		const open = screen.getAllByLabelText(new RegExp(`^${m.FINANCE_OPEN}: `)).map((a) => a.getAttribute("href"));
		expect(open).toEqual(["/costs", "/costs?tab=reconcile", "/costs?tab=budgets", "/costs?tab=subscriptions", "/costs?tab=code", "/costs"]);
	});

	it("opens the working behind the total on request: the sum, the line items, what was left out", () => {
		render(<FinanceOverview />);
		expect(screen.queryByText("3 seats × $200.00 a month × 1.00 months")).toBeNull();
		fireEvent.click(screen.getAllByText(m.FINANCE_HOW)[0]);
		expect(screen.getByText(m.FINANCE_EQUATION("Seats $600.00 + API billed by vendors $100.00 + Usage priced for unbilled vendors $15.00", "$715.00"))).toBeTruthy();
		expect(screen.getByText("3 seats × $200.00 a month × 1.00 months")).toBeTruthy();
		expect(screen.getByText(m.FINANCE_CHECKS_OK)).toBeTruthy();
		fireEvent.click(screen.getByText(m.FINANCE_HIDE_HOW));
		expect(screen.queryByText(m.FINANCE_CHECKS_OK)).toBeNull();
	});

	it("adds the departments back up to the total, and says what no one carries", () => {
		render(<FinanceOverview />);
		expect(screen.getByText(m.FINANCE_UNATTRIBUTED)).toBeTruthy();
		expect(screen.getByText("$300.00")).toBeTruthy();
	});

	it("offers the CFO pack for the same period", () => {
		render(<FinanceOverview />);
		const pdf = screen.getByText(m.FINANCE_EXPORT_PDF).getAttribute("href")!;
		expect(pdf).toContain("/api/finance/export?format=pdf");
		expect(pdf).toContain("start=2026-09-01T00%3A00%3A00.000Z");
		expect(screen.getByText(m.FINANCE_EXPORT_CSV).getAttribute("href")).toContain("format=csv");
	});

	it("says when the overview cannot be loaded, with a way to try again", () => {
		states["/api/finance/ledger"] = { error: "boom", isFetched: true };
		render(<FinanceOverview />);
		expect(screen.getByText(m.FINANCE_LOAD_FAILED)).toBeTruthy();
		fireRequest.mockClear();
		fireEvent.click(screen.getByText(m.FINANCE_RETRY));
		expect(fireRequest).toHaveBeenCalled();
	});
});
