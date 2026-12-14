/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import SeatSuggestions from "@/components/(playground)/costs/seat-suggestions";
import * as m from "@/constants/messages/en";
import type { SeatSuggestion } from "@/lib/platform/collector/seat-suggestions";

// SHIELD: Costs → Subscriptions → plans in use with no subscription on file:
// pre-filled, one click to add, nothing shown when there is nothing to add.

const mockFetch = { state: { data: null as unknown, error: null as unknown, isLoading: false }, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockFetch.state, fireRequest: mockFetch.fireRequest }),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }));

const SUGGESTION: SeatSuggestion = {
	id: "ana|claude-code|claude-max-20x",
	userName: "ana",
	tool: "claude-code",
	vendor: "anthropic",
	reportedPlan: "claude_max",
	tier: "default_claude_max_20x",
	choices: [{ planKey: "claude-max-20x", name: "Claude Max 20x", seatCostMonthly: 200 }],
	action: "add",
	subscriptionId: null,
	subscriptionName: "",
	lastSeenAt: "2026-10-23T09:00:00.000Z",
};

beforeEach(() => {
	mockFetch.state = { data: null, error: null, isLoading: false };
	mockFetch.fireRequest.mockReset();
});

describe("SeatSuggestions", () => {
	it("offers the plan pre-filled and posts it in one click", () => {
		mockFetch.state.data = [SUGGESTION];
		render(<SeatSuggestions onAdded={jest.fn()} />);
		fireEvent.click(screen.getByText(m.SEAT_SUGGESTION_ADD("Claude Max 20x", "$200")));
		const post = mockFetch.fireRequest.mock.calls.find(([a]) => a.requestType === "POST")?.[0];
		expect(post.url).toBe("/api/subscriptions/suggestions");
		expect(JSON.parse(post.body)).toEqual({ userName: "ana", tool: "claude-code", planKey: "claude-max-20x" });
	});

	it("shows nothing when there is nothing to add, and says so when it fails", () => {
		mockFetch.state.data = [];
		const { container, unmount } = render(<SeatSuggestions onAdded={jest.fn()} />);
		expect(container.textContent).toBe("");
		unmount();
		mockFetch.state.error = "boom";
		render(<SeatSuggestions onAdded={jest.fn()} />);
		expect(screen.getByText(m.SEAT_SUGGESTIONS_FAILED)).toBeTruthy();
	});
});
