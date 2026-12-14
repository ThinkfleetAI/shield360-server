/** @jest-environment jsdom */
import { fireEvent, render, screen } from "@testing-library/react";
import LogFacets from "@/components/(playground)/logs/log-facets";
import { patternSearchText } from "@/components/(playground)/logs/log-patterns";
import { pivotLevels } from "@/components/(playground)/logs/log-volume-chart";
import { useRootStore } from "@/store";
import * as en from "@/constants/messages/en";

// SHIELD: log explorer — facets filter the list, patterns search it, the chart stacks by level.

const data = {
	facets: {
		severity: [{ value: "error", count: 4 }, { value: "info", count: 20 }],
		service: [{ value: "demo-worker", count: 24 }],
		host: [{ value: "pod-1", count: 15 }],
	},
	fields: { requestId: [{ value: "r-1", count: 3 }] },
};

const selected = () => useRootStore.getState().filter.details.selectedConfig as Record<string, any>;

beforeEach(() => {
	useRootStore.getState().filter.updateFilter("selectedConfig", {}, { clearFilter: true });
});

it("filters by a level, and clears it when picked again", () => {
	render(<LogFacets data={data} loading={false} scopedToApp={false} />);
	fireEvent.click(screen.getByTitle(en.LOG_EXPLORER_FACET_FILTER("Level", "error")));
	expect(selected().severities).toEqual(["error"]);
	fireEvent.click(screen.getByTitle(en.LOG_EXPLORER_FACET_CLEAR("Level")));
	expect(selected().severities).toBeUndefined();
});

it("filters hosts and log fields as attribute filters, one value per field", () => {
	render(<LogFacets data={data} loading={false} scopedToApp={false} />);
	fireEvent.click(screen.getByTitle(en.LOG_EXPLORER_FACET_FILTER("Host", "pod-1")));
	fireEvent.click(screen.getByTitle(en.LOG_EXPLORER_FACET_FILTER("requestId", "r-1")));
	// SHIELD: shared filter bar — facet values are its `is` clauses.
	expect(selected().filterClauses).toEqual([
		{ scope: "resource", key: "host.name", op: "is", values: ["pod-1"] },
		{ scope: "attribute", key: "requestId", op: "is", values: ["r-1"] },
	]);
	fireEvent.click(screen.getByTitle(en.LOG_EXPLORER_FACET_CLEAR("Host")));
	expect(selected().filterClauses).toEqual([{ scope: "attribute", key: "requestId", op: "is", values: ["r-1"] }]);
});

it("hides the service facet on an app's page, where the service is the app", () => {
	render(<LogFacets data={data} loading={false} scopedToApp />);
	expect(screen.queryByText("Service")).toBeNull();
	expect(screen.getByText("Host")).toBeTruthy();
});

it("says when the source cannot count values", () => {
	render(<LogFacets data={{ facets: {}, fields: {}, unsupported: true }} loading={false} scopedToApp={false} />);
	expect(screen.getByText(en.LOG_EXPLORER_FACETS_UNSUPPORTED)).toBeTruthy();
});

it("searches a pattern by its longest fixed text", () => {
	expect(patternSearchText('order <n> synced for "…" id <uuid>')).toBe("synced for");
	expect(patternSearchText("<n> <n>")).toBe("");
});

it("stacks volume by level per bucket", () => {
	expect(
		pivotLevels([
			{ label: "10:00", level: "info", count: 5 },
			{ label: "10:00", level: "error", count: 2 },
			{ label: "11:00", level: "info", count: 1 },
		])
	).toEqual([
		{ label: "10:00", counts: { info: 5, error: 2 }, total: 7 },
		{ label: "11:00", counts: { info: 1 }, total: 1 },
	]);
});
