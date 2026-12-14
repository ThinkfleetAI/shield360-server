/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { CodingScopeChips } from "@/components/(playground)/coding-agents/coding-quick-filters";

// The scope a sessions list was opened with from the Costs page, as chips.

const replaceMock = jest.fn();
let searchParams = "";

jest.mock("next/navigation", () => ({
	usePathname: () => "/agents/edf4a311fbd09793",
	useRouter: () => ({ replace: replaceMock, push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(searchParams),
}));

jest.mock("@/utils/api", () => ({ getData: jest.fn() }));

beforeEach(() => {
	replaceMock.mockClear();
});

describe("CodingScopeChips", () => {
	it("renders nothing without a scope", () => {
		searchParams = "tab=sessions&user=ryanrader";
		const { container } = render(<CodingScopeChips />);
		expect(container).toBeEmptyDOMElement();
	});

	it("shows each scope and clears one without losing the rest", () => {
		searchParams = "tab=sessions&repo=https%3A%2F%2Fgithub.com%2FShield360-AI%2Fshield360-marketing&model=claude-fable-5-1&tr=7D";
		render(<CodingScopeChips />);
		expect(screen.getByText("Shield360-AI/shield360-marketing")).toBeInTheDocument();
		expect(screen.getByText("claude-fable-5-1")).toBeInTheDocument();

		fireEvent.click(screen.getByLabelText("Clear the repository filter"));
		expect(replaceMock).toHaveBeenCalledWith("/agents/edf4a311fbd09793?tab=sessions&model=claude-fable-5-1&tr=7D", {
			scroll: false,
		});
	});
});
