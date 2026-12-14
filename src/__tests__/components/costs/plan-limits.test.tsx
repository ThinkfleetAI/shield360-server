/** @jest-environment jsdom */
import { render, screen } from "@testing-library/react";
import PlanLimits from "@/components/(playground)/costs/plan-limits";
import * as m from "@/constants/messages/en";
import type { PlanStatus } from "@/lib/platform/ai-plan/status";

// SHIELD: Costs → Subscriptions → Claude plan limits: the limit reached, extra
// usage billed this month, stale figures marked, each machine's health, and
// the loading, empty and error states.

const mockFetch = { state: { data: null as unknown, error: null as unknown, isLoading: false, isFetched: true }, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockFetch.state, fireRequest: mockFetch.fireRequest }),
}));

const STATUS: PlanStatus = {
	staleAfterHours: 24,
	accounts: [
		{
			account: "aaaaaaaaaaaa",
			userName: "ana",
			plan: "claude_max",
			tier: "default_claude_max_20x",
			hosts: ["desktop", "laptop"],
			asOf: "2026-10-23T09:00:00.000Z",
			stale: true,
			fiveHour: { utilization: 20, resetsAt: null, reached: false, lockedReason: "" },
			sevenDay: { utilization: 100, resetsAt: "2026-10-27T09:00:00.000Z", reached: true, lockedReason: "" },
			extra: { status: "ok", enabled: true, usedThisMonth: 295.36, currency: "USD", monthlyLimit: 500, capReached: false, month: "2026-10", monthBasis: "calendar" },
			limitReached: true,
		},
	],
	machines: [{ userName: "ana", hostName: "laptop", plan: "claude_max", status: "unrecognised", lastSeenAt: "2026-10-23T09:00:00.000Z" }],
};

beforeEach(() => {
	mockFetch.state = { data: null, error: null, isLoading: false, isFetched: true };
	mockFetch.fireRequest.mockReset();
});

describe("PlanLimits", () => {
	it("shows the limit reached, the extra usage billed, staleness and machine health", () => {
		mockFetch.state.data = STATUS;
		render(<PlanLimits />);
		expect(mockFetch.fireRequest).toHaveBeenCalledWith(expect.objectContaining({ url: "/api/subscriptions/plan-usage" }));
		expect(screen.getByText(m.PLAN_LIMITS_REACHED)).toBeTruthy();
		expect(screen.getByText("$295.36")).toBeTruthy();
		expect(screen.getByText(m.PLAN_LIMITS_CAP("$500.00"))).toBeTruthy();
		expect(screen.getByText(m.PLAN_LIMITS_STALE(24))).toBeTruthy();
		expect(screen.getByText(m.PLAN_LIMITS_CALENDAR)).toBeTruthy();
		expect(screen.getByText(m.PLAN_LIMITS_HEALTH.unrecognised)).toBeTruthy();
	});

	it("covers empty and error states", () => {
		mockFetch.state.data = { accounts: [], machines: [], staleAfterHours: 24 };
		const { unmount } = render(<PlanLimits />);
		expect(screen.getByText(m.PLAN_LIMITS_EMPTY)).toBeTruthy();
		unmount();
		mockFetch.state.error = "boom";
		render(<PlanLimits />);
		expect(screen.getByText(m.PLAN_LIMITS_FAILED)).toBeTruthy();
	});
});
