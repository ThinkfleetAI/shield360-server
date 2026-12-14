/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import SavedViews, { currentViewFilters } from "@/components/(playground)/logs/saved-views";
import * as en from "@/constants/messages/en";

// SHIELD: saved views — the log explorer's Views menu.

const mockUpdateFilter = jest.fn();
const mockFilter = { selectedConfig: { search: "timeout", serviceNames: ["orders"] }, timeLimit: { type: "24H", start: new Date(), end: new Date() } };
jest.mock("@/store", () => ({ useRootStore: (sel: (s: unknown) => unknown) => sel({}) }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: () => mockFilter, getUpdateFilter: () => mockUpdateFilter }));
jest.mock("@/components/ui/checkbox", () => ({ Checkbox: ({ checked, onCheckedChange, ...rest }: any) => <input type="checkbox" checked={checked} onChange={(e) => onCheckedChange(e.target.checked)} {...rest} /> }));
jest.mock("@/components/ui/popover", () => ({
	Popover: ({ children, onOpenChange }: any) => <div onClick={() => onOpenChange(true)}>{children}</div>,
	PopoverTrigger: ({ children }: any) => <div>{children}</div>,
	PopoverContent: ({ children }: any) => <div>{children}</div>,
}));

const view = (over = {}) => ({ id: "v1", name: "Checkout errors", shared: false, mine: true, updatedAt: "", filters: { selectedConfig: { search: "checkout" }, timeLimit: { type: "7D" } }, ...over });

beforeEach(() => mockUpdateFilter.mockReset());

it("saves the explorer's filters without the page's locked app scope", () => {
	expect(currentViewFilters(mockFilter as never)).toEqual({ selectedConfig: { search: "timeout" }, timeLimit: { type: "24H" } });
});

it("applies a view, keeping the app scope, and deletes only the caller's own", async () => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: [view(), view({ id: "v2", name: "Team view", mine: false, shared: true })] }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<SavedViews />);
	});
	// The list loads when the menu opens.
	await act(async () => {
		fireEvent.click(screen.getByText(en.SAVED_VIEWS_BUTTON));
	});
	expect(screen.queryByLabelText(en.SAVED_VIEWS_DELETE("Team view"))).toBeNull();
	expect(screen.getByLabelText(en.SAVED_VIEWS_DELETE("Checkout errors"))).toBeTruthy();
	fireEvent.click(screen.getByText("Checkout errors"));
	expect(mockUpdateFilter).toHaveBeenCalledWith("selectedConfig", { search: "checkout", serviceNames: ["orders"] }, { clearFilter: true });
	expect(mockUpdateFilter).toHaveBeenCalledWith("timeLimit.type", "7D");
});

it("posts a new view with its name and sharing", async () => {
	global.fetch = jest.fn(async (_url: string, init?: RequestInit) => ({ ok: true, json: async () => ({ data: init?.method === "POST" ? view({ name: "Mine" }) : [] }) })) as unknown as typeof fetch;
	await act(async () => {
		render(<SavedViews />);
	});
	await act(async () => {
		fireEvent.click(screen.getByText(en.SAVED_VIEWS_BUTTON));
	});
	fireEvent.click(screen.getByText(en.SAVED_VIEWS_SAVE));
	fireEvent.change(screen.getByLabelText(en.SAVED_VIEWS_NAME), { target: { value: "Mine" } });
	await act(async () => {
		fireEvent.click(screen.getByText(en.SAVED_VIEWS_SAVE_CONFIRM));
	});
	const post = (global.fetch as jest.Mock).mock.calls.find((c) => c[1]?.method === "POST");
	expect(JSON.parse(post[1].body)).toEqual({ name: "Mine", shared: false, filters: { selectedConfig: { search: "timeout" }, timeLimit: { type: "24H" } } });
});
