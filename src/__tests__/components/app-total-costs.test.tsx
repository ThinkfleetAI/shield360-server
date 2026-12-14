/**
 * @jest-environment jsdom
 */
// SHIELD: cost to run each app — Costs → Apps: loading, error, empty, partial
// states, the reconciliation strip, and each figure's drill-down.

const fetchState: { data?: unknown; error?: unknown; isFetched?: boolean; isLoading?: boolean } = {};
const fireRequest = jest.fn();

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({ fireRequest, ...fetchState }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({ timeLimit: { start: "a", end: "b" } }) }));
jest.mock("@/components/(playground)/workspaces/drawers/finance-records", () => ({
	AppCallsSheet: ({ app }: { app: string }) => <div data-testid="calls-sheet">{app}</div>,
}));

import { fireEvent, render, screen } from "@testing-library/react";
import AppTotalCosts from "@/components/(playground)/costs/app-total-costs";
import * as m from "@/constants/messages/en";
import { composeAppTotals, type AppTotalReport } from "@/lib/platform/spend/app-total-cost-shared";
import { useRootStore } from "@/store";

const REPORT: AppTotalReport = composeAppTotals({
	window: { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") },
	compute: {
		apps: [
			{ app: "base316-api", namespaces: ["base316-prod"], pods: 3, cost: 3, servicesCost: 0, serversCost: 0 },
			{ app: "base316-saas", namespaces: ["base316-prod"], pods: 1, cost: 1, servicesCost: 0, serversCost: 0 },
			{ app: "coredns", namespaces: ["kube-system"], pods: 2, cost: 1, servicesCost: 0, serversCost: 0 },
		],
		clusters: [{ cluster: "(unnamed)", billProject: null, requestsKnown: false, capacityKnown: false, pods: 6 }],
		hours: 24,
		idle: 0,
		overhead: 0,
		empty: false,
	},
	ai: [{ app: "base316-api", amount: 2, calls: 5 }],
	bill: { connected: true, lines: [{ project: "", service: "EC2", amount: 15 }], aiServices: 0, from: "2026-11-24", to: "2026-11-30", billedDays: 7, billedTotal: 105, rate: true },
	unnamedCluster: "(unnamed)",
});

const STATE = {
	filter: { details: { timeLimit: { start: new Date("2026-12-01"), end: new Date("2026-12-02") } } },
	databaseConfig: { ping: { status: "success" } },
};

beforeEach(() => {
	fireRequest.mockReset();
	for (const key of Object.keys(fetchState)) delete fetchState[key as keyof typeof fetchState];
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(STATE));
});

describe("AppTotalCosts", () => {
	it("asks for the report for the filter's window", () => {
		Object.assign(fetchState, { isLoading: true });
		render(<AppTotalCosts />);
		expect(fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/costs/applications/total", requestType: "POST" }));
		expect(JSON.parse(fireRequest.mock.calls[0][0].body)).toEqual({ timeLimit: { start: "a", end: "b" } });
		expect(screen.getByText("Loading...")).toBeTruthy();
	});

	it("says when it could not load, and retries", () => {
		Object.assign(fetchState, { error: "boom", isFetched: true });
		render(<AppTotalCosts />);
		expect(screen.getByText(m.APP_TOTAL_LOAD_FAILED)).toBeTruthy();
		fireEvent.click(screen.getByText(m.APP_TOTAL_RETRY));
		expect(fireRequest).toHaveBeenCalledTimes(2);
	});

	it("explains what to set up when there is nothing to cost", () => {
		const empty = composeAppTotals({ window: { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") }, compute: null, ai: [], bill: null, unnamedCluster: "(unnamed)" });
		Object.assign(fetchState, { data: empty, isFetched: true });
		render(<AppTotalCosts />);
		expect(screen.getByText(m.APP_TOTAL_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_EMPTY_COMPUTE_LINK)).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_EMPTY_BILL_LINK)).toBeTruthy();
	});

	it("shows one row per app with its total, the reconciliation, and says no AI is $0 rather than empty", () => {
		const noAi = { ...REPORT, totals: { ...REPORT.totals, aiCalls: 0 } };
		Object.assign(fetchState, { data: noAi, isFetched: true });
		render(<AppTotalCosts />);
		expect(screen.getAllByTestId("app-total-row")).toHaveLength(2);
		expect(screen.getByText("base316")).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_PLATFORM)).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_RECONCILE("$15.00", "$5.00", "$10.00", "$0.00"))).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_NOTICE_NO_AI)).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_NOTICE_UNTAGGED)).toBeTruthy();
		expect(screen.getByText(m.APP_TOTAL_NOTICE_UNNAMED_CLUSTER)).toBeTruthy();
		expect(screen.getByText(m.COMPUTE_COSTS_REQUESTS_MISSING)).toBeTruthy();
	});

	it("drills compute into the Compute tab narrowed to the app's services", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppTotalCosts />);
		const link = screen.getByTitle(m.APP_TOTAL_OPEN_COMPUTE("base316")) as HTMLAnchorElement;
		expect(link.getAttribute("href")).toBe("/costs?tab=compute&apps=base316-api%2Cbase316-saas");
	});

	it("opens the app's priced calls from its AI spend", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppTotalCosts />);
		fireEvent.click(screen.getByTitle(m.APP_TOTAL_OPEN_AI("base316")));
		expect(screen.getByTestId("calls-sheet").textContent).toBe("base316-api");
	});

	it("explains how the shared cloud figure was allocated", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppTotalCosts />);
		fireEvent.click(screen.getByTitle(m.APP_TOTAL_OPEN_SHARED("base316")));
		const detail = screen.getByTestId("app-total-shared-detail");
		expect(detail.textContent).toContain(m.APP_TOTAL_SHARED_NONE_TAGGED);
		expect(detail.textContent).toContain(m.APP_TOTAL_SHARED_ALLOCATED("$8.00", "80%", "$10.00"));
		expect(screen.getAllByText(m.APP_TOTAL_OPEN_CLOUD).length).toBeGreaterThan(0);
	});

	it("shows an app's services when its row is opened", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppTotalCosts />);
		fireEvent.click(screen.getByLabelText(m.APP_TOTAL_EXPAND("base316")));
		const services = screen.getByTestId("app-total-services");
		expect(services.textContent).toContain("base316-api");
		expect(services.textContent).toContain("base316-saas");
	});

	it("says shared cloud is $0 with no bill connected", () => {
		const noBill = composeAppTotals({
			window: { start: new Date("2026-12-01T00:00:00Z"), end: new Date("2026-12-02T00:00:00Z") },
			compute: { apps: [{ app: "x-api", namespaces: ["x-prod"], pods: 1, cost: 1, servicesCost: 0, serversCost: 0 }], clusters: [], hours: 24, idle: 0, overhead: 0, empty: false },
			ai: [],
			bill: { connected: false, lines: [], aiServices: 0, from: "", to: "", billedDays: 0, billedTotal: 0, rate: true },
			unnamedCluster: "(unnamed)",
		});
		Object.assign(fetchState, { data: noBill, isFetched: true });
		render(<AppTotalCosts />);
		expect(screen.getByText(m.APP_TOTAL_NOTICE_NO_BILL)).toBeTruthy();
		expect(screen.queryByTestId("app-total-reconcile")).toBeNull();
	});

	it("says which ledger could not be read", () => {
		const partial = { ...REPORT, compute: { ...REPORT.compute, available: false } };
		Object.assign(fetchState, { data: partial, isFetched: true });
		render(<AppTotalCosts />);
		expect(screen.getByText(m.APP_TOTAL_NOTICE_UNAVAILABLE(m.APP_TOTAL_PART_COMPUTE))).toBeTruthy();
	});

	it("opens a service's priced calls when the page is opened with ?app=", () => {
		Object.assign(fetchState, { data: REPORT, isFetched: true });
		render(<AppTotalCosts focus="base316-api" />);
		expect(screen.getByTestId("calls-sheet").textContent).toBe("base316-api");
	});
});
