/**
 * @jest-environment jsdom
 */
// SHIELD: cost per app — Costs → Apps: loading, error, empty and a table of
// apps with each figure labelled an estimate and linked to the app's traces.

const fetchState: { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean } = {};
const fireRequest = jest.fn();

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest, ...fetchState }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));

import { fireEvent, render, screen } from "@testing-library/react";
import AppCosts from "@/components/(playground)/costs/app-costs";
import * as m from "@/constants/messages/en";
import type { AppCostReport } from "@/lib/platform/spend/app-cost-shared";
import { useRootStore } from "@/store";

const REPORT: AppCostReport = {
	window: { start: "2026-10-10T00:00:00.000Z", end: "2026-10-13T00:00:00.000Z" },
	previousWindow: { start: "2026-10-07T00:00:00.000Z", end: "2026-10-10T00:00:00.000Z" },
	currency: "USD",
	basis: "estimate",
	days: ["2026-10-10", "2026-10-11", "2026-10-12"],
	apps: [
		{ app: "checkout-api", amount: 6.5, counted: 2.5, inBill: 4, previous: 5, change: 0.3, calls: 7, tokens: 800, costPerCall: 0.928571, topModel: "gpt-4o", daily: [1, 2, 3.5] },
		{ app: "", amount: 1.25, counted: 1.25, inBill: 0, previous: 0, change: null, calls: 10, tokens: 1000, costPerCall: 0.125, topModel: null, daily: [0, 0, 1.25] },
	],
	totals: { amount: 7.75, counted: 3.75, inBill: 4, previous: 5, calls: 17, tokens: 1800 },
	billedVendors: ["openai"],
};

const STATE = {
	filter: { details: { timeLimit: { start: new Date("2026-10-10"), end: new Date("2026-10-13") } } },
	databaseConfig: { ping: { status: "success" } },
};

beforeEach(() => {
	fireRequest.mockReset();
	for (const key of Object.keys(fetchState)) delete fetchState[key as keyof typeof fetchState];
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(STATE));
});

describe("AppCosts", () => {
	it("asks for the report for the filter's window", () => {
		Object.assign(fetchState, { isLoading: true });
		render(<AppCosts />);
		expect(fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/costs/applications", requestType: "POST" }));
		expect(JSON.parse(fireRequest.mock.calls[0][0].body)).toEqual({ timeLimit: { start: "a", end: "b" } });
		expect(screen.getByText("Loading...")).toBeTruthy();
	});

	it("says when it could not load, and retries", () => {
		Object.assign(fetchState, { error: "boom", isFetched: true });
		render(<AppCosts />);
		expect(screen.getByText(m.APP_COSTS_LOAD_FAILED)).toBeTruthy();
		fireEvent.click(screen.getByText(m.APP_COSTS_RETRY));
		expect(fireRequest).toHaveBeenCalledTimes(2);
	});

	it("says when no app spent anything", () => {
		Object.assign(fetchState, { data: { ...REPORT, apps: [] }, isFetched: true });
		render(<AppCosts />);
		expect(screen.getByText(m.APP_COSTS_EMPTY)).toBeTruthy();
	});

	it("lists apps with change, cost per call, top model, a sparkline and their traces, and labels the basis", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppCosts />);
		expect(screen.getByText("checkout-api")).toBeTruthy();
		expect(screen.getByText("+30%")).toBeTruthy();
		expect(screen.getByText(m.APP_COSTS_CHANGE_NEW)).toBeTruthy();
		expect(screen.getByText(m.APP_COSTS_UNNAMED)).toBeTruthy();
		expect(screen.getByText("gpt-4o")).toBeTruthy();
		expect(screen.getByText("$0.93")).toBeTruthy();
		expect(screen.getByRole("img", { name: m.APP_COSTS_SPARK_LABEL("checkout-api") })).toBeTruthy();
		const links = screen.getAllByText(m.APP_COSTS_VIEW_TRACES);
		// The unnamed row has no service to filter traces by.
		expect(links).toHaveLength(1);
		expect(links[0].closest("a")?.getAttribute("href")).toBe("/logs/traces?services=checkout-api");
		expect(screen.getByText(m.APP_COSTS_TILE_COUNTED)).toBeTruthy();
		expect(screen.getByText(m.APP_COSTS_TILE_IN_BILL_HINT("openai"))).toBeTruthy();
		expect(screen.getByText(m.APP_COSTS_BASIS_NOTE)).toBeTruthy();
	});

	// SHIELD: the app hub — the one app's costs on its own page.
	it("with an app, shows only that app's row and its own totals", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppCosts app="checkout-api" />);
		expect(screen.getByText(m.APP_COSTS_INTRO_ONE)).toBeTruthy();
		expect(screen.getAllByText("checkout-api")).toHaveLength(1);
		expect(screen.queryByText(m.APP_COSTS_UNNAMED)).toBeNull();
		expect(screen.getByText(m.APP_COSTS_TILE_CALLS_HINT("800"))).toBeTruthy();
	});

	it("with an app that spent nothing, says so without the setup link", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppCosts app="quiet-app" />);
		expect(screen.getByText(m.APP_COSTS_EMPTY_ONE)).toBeTruthy();
		expect(screen.queryByText(m.APP_COSTS_EMPTY_LINK)).toBeNull();
	});
});
