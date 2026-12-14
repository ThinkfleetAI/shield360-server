/** @jest-environment jsdom */
// SHIELD: shared filter bar — chips, Shift+F, include/exclude from a value,
// inactive fields, the older attribute filters as chips, and lazy counts.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import FilterBar, { isFilterShortcut } from "@/components/(playground)/filter-bar/filter-bar";
import FilterableValue from "@/components/(playground)/filter-bar/filterable-value";
import { FilterBarProvider } from "@/components/(playground)/filter-bar/filter-bar-context";
import { registerQueryAction } from "@/lib/platform/filter-query/actions";
import { useRootStore } from "@/store";
import * as en from "@/constants/messages/en";
import type { FilterClause } from "@/lib/platform/filter-query/model";

const selected = () => useRootStore.getState().filter.details.selectedConfig as Record<string, any>;
const setClauses = (filterClauses: FilterClause[]) => act(() => useRootStore.getState().filter.updateFilter("selectedConfig", { filterClauses }));
const fetchMock = jest.fn();

beforeEach(() => {
	useRootStore.getState().filter.updateFilter("selectedConfig", {}, { clearFilter: true });
	fetchMock.mockReset().mockResolvedValue({
		ok: true,
		json: async () => ({ err: null, window: { clamped: true }, keys: [{ scope: "field", key: "service", count: null }, { scope: "attribute", key: "http.route", count: 42 }] }),
	});
	(global as any).fetch = fetchMock;
});

function renderBar(signal: "logs" | "traces" | "metrics" = "traces", extra: React.ReactNode = null) {
	return render(
		<FilterBarProvider signal={signal}>
			<FilterBar />
			{extra}
		</FilterBarProvider>
	);
}

it("asks for no counts until the key picker opens", async () => {
	renderBar();
	expect(fetchMock).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: new RegExp(en.FILTER_BAR_ADD) }));
	await screen.findByText("http.route");
	expect(fetchMock).toHaveBeenCalledTimes(1);
	const body = JSON.parse(fetchMock.mock.calls[0][1].body);
	expect(body).toEqual(expect.objectContaining({ signal: "traces", mode: "keys" }));
	expect(screen.getByText("42")).toBeTruthy();
	expect(screen.getByText(en.FILTER_BAR_COUNT_WINDOW(true))).toBeTruthy();
});

it("builds a clause: field, operator, values", async () => {
	renderBar();
	fireEvent.click(screen.getByRole("button", { name: new RegExp(en.FILTER_BAR_ADD) }));
	fireEvent.click(await screen.findByText("http.route"));
	fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ values: [{ value: "/orders", count: 9 }], window: { clamped: false } }) });
	fireEvent.click(screen.getByRole("option", { name: en.FILTER_BAR_OP_LABELS.is_not }));
	fireEvent.click(await screen.findByText("/orders"));
	fireEvent.click(screen.getByRole("button", { name: en.FILTER_BAR_APPLY }));
	expect(selected().filterClauses).toEqual([{ scope: "attribute", key: "http.route", op: "is_not", values: ["/orders"] }]);
	expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(expect.objectContaining({ mode: "values", scope: "attribute", key: "http.route" }));
});

it("shows clauses as chips that can be removed", () => {
	setClauses([{ scope: "field", key: "service", op: "is", values: ["checkout"] }]);
	renderBar();
	const label = "Service is checkout";
	expect(screen.getByRole("button", { name: en.FILTER_BAR_EDIT(label) })).toBeTruthy();
	fireEvent.click(screen.getByRole("button", { name: en.FILTER_BAR_REMOVE(label) }));
	expect(selected().filterClauses).toEqual([]);
});

it("shows a field this list does not have as inactive, and keeps it", () => {
	setClauses([{ scope: "field", key: "severity", op: "is", values: ["error"] }]);
	const { container } = renderBar("traces");
	const chip = container.querySelector("[data-inactive]");
	expect(chip?.getAttribute("title")).toBe(en.FILTER_BAR_INACTIVE);
	expect(selected().filterClauses).toHaveLength(1);
});

it("turns the older attribute filters into chips", async () => {
	act(() => useRootStore.getState().filter.updateFilter("selectedConfig", { customFilters: [{ attributeType: "ResourceAttributes", key: "host.name", value: "pod-1" }] }));
	renderBar();
	await waitFor(() => expect(selected().filterClauses).toEqual([{ scope: "resource", key: "host.name", op: "is", values: ["pod-1"] }]));
	expect(selected().customFilters).toBeUndefined();
});

describe("Shift+F", () => {
	it("opens the bar from the page", async () => {
		renderBar();
		fireEvent.keyDown(window, { key: "F", shiftKey: true });
		expect(await screen.findByTestId("clause-editor")).toBeTruthy();
	});

	it("is ignored while typing, and with other modifiers", () => {
		const input = document.createElement("input");
		document.body.appendChild(input);
		const typing = new KeyboardEvent("keydown", { key: "F", shiftKey: true });
		Object.defineProperty(typing, "target", { value: input });
		expect(isFilterShortcut(typing)).toBe(false);
		expect(isFilterShortcut(new KeyboardEvent("keydown", { key: "F", shiftKey: true, metaKey: true }))).toBe(false);
		expect(isFilterShortcut(new KeyboardEvent("keydown", { key: "f", shiftKey: false }))).toBe(false);
		renderBar();
		fireEvent.keyDown(input, { key: "F", shiftKey: true });
		expect(screen.queryByTestId("clause-editor")).toBeNull();
		input.remove();
	});
});

describe("include and exclude from a value", () => {
	it("adds and flips a clause from the hover buttons", () => {
		renderBar("logs", <FilterableValue scope="resource" fieldKey="host.name" value="pod-1" />);
		fireEvent.click(screen.getByRole("button", { name: en.FILTER_BAR_INCLUDE("pod-1") }));
		expect(selected().filterClauses).toEqual([{ scope: "resource", key: "host.name", op: "is", values: ["pod-1"] }]);
		expect(screen.getByRole("button", { name: en.FILTER_BAR_INCLUDE("pod-1") }).getAttribute("aria-pressed")).toBe("true");
		fireEvent.click(screen.getByRole("button", { name: en.FILTER_BAR_EXCLUDE("pod-1") }));
		expect(selected().filterClauses).toEqual([{ scope: "resource", key: "host.name", op: "is_not", values: ["pod-1"] }]);
	});

	it("is plain text outside a list with a filter bar", () => {
		render(<FilterableValue scope="resource" fieldKey="host.name" value="pod-1" />);
		expect(screen.getByText("pod-1")).toBeTruthy();
		expect(screen.queryByRole("button")).toBeNull();
	});
});

it("offers actions registered on the query (the extension point)", () => {
	const run = jest.fn();
	const remove = registerQueryAction({ id: "test", label: "Make rule", placements: ["filter-bar"], run });
	setClauses([{ scope: "field", key: "service", op: "is", values: ["checkout"] }]);
	renderBar("logs");
	fireEvent.click(screen.getByRole("button", { name: "Make rule" }));
	expect(run).toHaveBeenCalledWith({ query: expect.objectContaining({ signal: "logs", clauses: [{ scope: "field", key: "service", op: "is", values: ["checkout"] }] }) });
	remove();
});
