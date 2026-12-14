/**
 * @jest-environment jsdom
 *
 * SHIELD: Executive — switching the window (7D → 1M) keeps the old figures on
 * screen for several seconds while the new ones load. They are dimmed and an
 * "Updating" status shows until the new window's figures arrive, as on Costs.
 */

type Callbacks = { successCb?: (data: unknown) => void; failureCb?: (err: unknown) => void };
const calls: Callbacks[] = [];
const fetchState: { data?: unknown } = {};

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/hooks/useFetchWrapper", () => () => ({
	fireRequest: (props: Callbacks) => {
		calls.push(props);
	},
	error: null,
	isFetched: true,
	isLoading: false,
	...fetchState,
}));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({}) }));
jest.mock("@/components/(playground)/filter", () => {
	const Filter = () => <div />;
	return Filter;
});
jest.mock("@/components/(playground)/analyst/weekly-briefing-card", () => {
	const WeeklyBriefingCard = () => <div />;
	return WeeklyBriefingCard;
});
jest.mock("@/components/(playground)/collector/entity-link", () => {
	const EntityLink = ({ name, label }: { name: string; label?: string }) => <span>{label || name}</span>;
	return EntityLink;
});

import { act, render, screen } from "@testing-library/react";
import ExecutivePage from "@/components/(playground)/executive/executive-page";
import getMessage from "@/constants/messages";
import type { ExecutiveSummary } from "@/lib/platform/executive/summary";
import { useRootStore } from "@/store";

const m = getMessage();

const SUMMARY: ExecutiveSummary = {
	window: { start: "2026-10-06T00:00:00Z", end: "2026-10-13T00:00:00Z" },
	currency: "USD",
	settings: { hourlyRate: 95, minutesPerLine: 1.5, windowDays: 30 } as ExecutiveSummary["settings"],
	ai: { billedApi: 900, billedSeats: 600, estimateApi: 800, variancePct: 0.1, cloudAiServices: 60, total: 1560, apiEstimated: false, vendorsConnected: true },
	cloud: { total: 4000, aiShare: 0.02, connected: true },
	code: { aiLinesWritten: 1000, aiLinesKept: 900, aiLinesReworked: 100, reworkRate: 0.1, reworkHours: 2.5, reworkCost: 237.5, agentFixEvents: 1, findingsAgent: 2, findingsHuman: 1, costPerKeptLine: 1.9 },
	people: [],
	departments: [],
	repos: [],
};

// The store hands out the same objects until the filter changes.
const END = new Date("2026-10-13T00:00:00Z");
let state = stateFor(new Date("2026-10-06T00:00:00Z"));
function stateFor(start: Date) {
	return { filter: { details: { timeLimit: { start, end: END } } }, databaseConfig: { ping: { status: "success" } } };
}
beforeEach(() => {
	calls.length = 0;
	fetchState.data = SUMMARY;
	state = stateFor(new Date("2026-10-06T00:00:00Z"));
	(useRootStore as unknown as jest.Mock).mockImplementation((selector) => selector(state));
});

describe("Executive, when the window changes", () => {
	it("dims the figures and says it is updating until the new window arrives", () => {
		const { rerender } = render(<ExecutivePage />);
		const figures = screen.getByTestId("executive-figures");
		// The first load's own request is still out.
		expect(calls).toHaveLength(1);
		act(() => calls[0].successCb?.(SUMMARY));
		expect(figures.getAttribute("aria-busy")).toBe("false");
		expect(figures.className).not.toContain("opacity-50");
		expect(screen.queryByText(m.SPEND_REPORT_UPDATING)).toBeNull();

		// 7D → 1M: a new request, the old figures stay but dimmed.
		state = stateFor(new Date("2026-09-13T00:00:00Z"));
		rerender(<ExecutivePage />);
		expect(calls).toHaveLength(2);
		expect(screen.getByTestId("executive-figures").getAttribute("aria-busy")).toBe("true");
		expect(screen.getByTestId("executive-figures").className).toContain("opacity-50");
		expect(screen.getByRole("status").textContent).toContain(m.SPEND_REPORT_UPDATING);

		act(() => calls[1].successCb?.(SUMMARY));
		expect(screen.getByTestId("executive-figures").getAttribute("aria-busy")).toBe("false");
		expect(screen.queryByRole("status")).toBeNull();
	});

	it("stops showing it as updating when the request fails", () => {
		render(<ExecutivePage />);
		act(() => calls[0].failureCb?.("boom"));
		expect(screen.getByTestId("executive-figures").getAttribute("aria-busy")).toBe("false");
	});
});
