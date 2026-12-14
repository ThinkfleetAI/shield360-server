/**
 * @jest-environment jsdom
 */
// SHIELD: People / Computers rosters tell an empty time range, a search with
// no match and a failed load apart, instead of "0 people seen" for all three.
import { fireEvent, render, screen } from "@testing-library/react";
import Roster from "@/components/(playground)/collector/roster";
import * as m from "@/constants/messages/en";

let mockReply: { data?: unknown; err?: string } = { data: [] };
let mockCalls = 0;

jest.mock("@/utils/hooks/useFetchWrapper", () => {
	const React = jest.requireActual("react");
	return {
		__esModule: true,
		default: function useMockFetchWrapper() {
			const [data, setData] = React.useState(null);
			const [error, setError] = React.useState(null);
			const fireRequest = React.useCallback(async () => {
				mockCalls += 1;
				if (mockReply.err) {
					setError(mockReply.err);
					return;
				}
				setError(null);
				setData(mockReply.data);
			}, []);
			return { data, error, isLoading: false, fireRequest, isFetched: true };
		},
	};
});
jest.mock("@/store", () => ({
	useRootStore: (selector: (s: unknown) => unknown) => selector({}),
}));
jest.mock("@/selectors/filter", () => ({
	getFilterDetails: () => ({ timeLimit: { start: "2026-10-01", end: "2026-10-02" } }),
}));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: () => "success" }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: () => ({}) }));
jest.mock("@/components/(playground)/filter", () => () => null);
jest.mock("@/components/(playground)/feature-page-header", () => () => null);

const row = (name: string) => ({
	name,
	displayName: "",
	department: "",
	jobTitle: "",
	related: ["Ryans-MacBook-Pro.local"],
	tools: ["Claude Code"],
	models: [],
	tokens: 0,
	spend: 1,
	activeHours: 1,
	responses: 3,
	lastSeen: "2026-10-02 10:00:00",
	os: "",
	risk: [],
	alerts: 0,
});

beforeEach(() => {
	mockCalls = 0;
});

describe("Roster states", () => {
	it("explains an empty time range", async () => {
		mockReply = { data: [] };
		render(<Roster kind="person" />);
		expect(await screen.findByText(m.ROSTER_EMPTY(true))).toBeTruthy();
	});

	it("says a search matched nothing, not that nobody was seen", async () => {
		mockReply = { data: [row("ryanrader")] };
		render(<Roster kind="person" />);
		expect(await screen.findByText(m.ROSTER_COUNT(1, true))).toBeTruthy();
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "zzz" } });
		expect(screen.getByText(m.ROSTER_NO_MATCH("zzz", 1, true))).toBeTruthy();
	});

	// SHIELD: a quiet computer shows as the gap against those enrolled.
	it("counts computers against those enrolled when the reply says how many", async () => {
		mockReply = { data: { data: [row("NWD-MBP-001"), row("NWD-MBP-002")], enrolled: 3 } };
		render(<Roster kind="computer" />);
		expect(await screen.findByText(m.ROSTER_COUNT_OF_ENROLLED(2, 3))).toBeTruthy();
	});

	it("falls back to the plain count without an enrolment figure", async () => {
		mockReply = { data: { data: [row("NWD-MBP-001")] } };
		render(<Roster kind="computer" />);
		expect(await screen.findByText(m.ROSTER_COUNT(1, false))).toBeTruthy();
	});

	it("shows a load failure with a retry that asks again", async () => {
		mockReply = { err: "boom" };
		render(<Roster kind="computer" />);
		expect(await screen.findByRole("alert")).toBeTruthy();
		const before = mockCalls;
		fireEvent.click(screen.getByText(m.ROSTER_RETRY));
		expect(mockCalls).toBe(before + 1);
	});
});
