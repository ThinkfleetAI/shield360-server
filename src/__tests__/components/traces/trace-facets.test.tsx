/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import TraceFacets, { shownStatuses, toggleStatus } from "@/components/(playground)/traces/trace-facets";
import { useRootStore } from "@/store";
import * as en from "@/constants/messages/en";

// SHIELD: traces explorer — the facet sidebar sets the list's filters.

const data = {
	facets: {
		status: [{ value: "ok", count: 70 }, { value: "error", count: 3 }],
		service: [{ value: "orders", count: 70 }],
		operation: [{ value: "GET /orders/{id}", count: 50 }],
		http_status: [{ value: "200", count: 68 }],
	},
	duration: { p50: 40, p90: 220, p99: 1800, max: 4000 },
};

const selected = () => useRootStore.getState().filter.details.selectedConfig as Record<string, any>;

beforeEach(() => useRootStore.getState().filter.updateFilter("selectedConfig", {}, { clearFilter: true }));

it("treats no choice as the list's default (OK only), and toggles from there", () => {
	expect(shownStatuses(undefined)).toEqual(["ok"]);
	expect(toggleStatus(undefined, "error")).toEqual(["ok", "error"]);
	expect(toggleStatus(undefined, "ok")).toBeUndefined();
	expect(toggleStatus(["ok", "error"], "ok")).toEqual(["error"]);
	expect(toggleStatus(["ok", "error"], "error")).toBeUndefined();
});

it("shows errors on top of OK, filters by operation and HTTP status, and sets a duration", () => {
	render(<TraceFacets data={data} loading={false} scopedToApp={false} />);
	fireEvent.click(screen.getByTitle(en.TRACE_FACET_TOGGLE(en.TRACE_FACET_STATUS_LABELS.error)));
	expect(selected().statuses).toEqual(["ok", "error"]);
	fireEvent.click(screen.getByTitle(en.TRACE_FACET_TOGGLE(`${en.TRACE_FACET_OPERATION}: GET /orders/{id}`)));
	expect(selected().spanNames).toEqual(["GET /orders/{id}"]);
	fireEvent.click(screen.getByTitle(en.TRACE_FACET_TOGGLE(`${en.TRACE_FACET_HTTP_STATUS}: 200`)));
	// SHIELD: shared filter bar — facet values are its `is` clauses.
	expect(selected().filterClauses).toEqual([{ scope: "attribute", key: "http.response.status_code", op: "is", values: ["200"] }]);
	fireEvent.click(screen.getByText(en.TRACE_FACET_SLOWER_THAN("p99", "1.8 s")));
	expect(selected().durationMs).toEqual({ minMs: 1800 });
	fireEvent.click(screen.getByText(en.TRACE_FACET_CLEAR_DURATION));
	expect(selected().durationMs).toBeUndefined();
	fireEvent.change(screen.getByLabelText(en.TRACE_FACET_MAX_LABEL), { target: { value: "500" } });
	fireEvent.click(screen.getByText(en.TRACE_FACET_APPLY));
	expect(selected().durationMs).toEqual({ maxMs: 500 });
});

it("hides the service facet on an app's page", () => {
	render(<TraceFacets data={data} loading={false} scopedToApp />);
	expect(screen.queryByText(en.TRACE_FACET_SERVICE)).toBeNull();
	expect(screen.getByText(en.TRACE_FACET_OPERATION)).toBeTruthy();
});
