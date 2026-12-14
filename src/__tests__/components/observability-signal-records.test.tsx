/**
 * @jest-environment jsdom
 */
// SHIELD: the Telemetry list on a long range. Production showed "signal is
// aborted without reason" above "No traces found for the selected filters";
// a failed read is an error state, and a slow one says what it is doing.
import { act, fireEvent, render, screen } from "@testing-library/react";
import SignalRecords from "@/components/(playground)/observability/signal-records";
import { listCursorKey, listRangeLabel } from "@/components/(playground)/observability/list-paging";

const config = {
	key: "traces",
	label: "Traces",
	getRowId: (row: any) => row.spanId,
} as any;

const base = {
	config,
	rows: [] as any[],
	visibilityColumns: {},
	isFetched: true,
	isLoading: false,
	onOpen: jest.fn(),
};

describe("SignalRecords", () => {
	afterEach(() => jest.useRealTimers());

	it("shows a failed read as an error with Try again, never as no results", () => {
		const onRetry = jest.fn();
		render(
			<SignalRecords
				{...base}
				error="This took too long to load. Try a shorter range."
				onRetry={onRetry}
			/>
		);
		expect(screen.getByRole("alert").textContent).toContain(
			"This took too long to load. Try a shorter range."
		);
		expect(screen.queryByText(/No traces found/)).toBeNull();
		expect(document.body.textContent).not.toMatch(/signal is aborted/i);
		fireEvent.click(screen.getByText("Try again"));
		expect(onRetry).toHaveBeenCalled();
	});

	it("still says no results when the read succeeded empty", () => {
		render(<SignalRecords {...base} />);
		expect(screen.getByText("No traces found for the selected filters.")).toBeTruthy();
	});

	it("shows elapsed time and Cancel once a read passes 2 s, over skeleton rows", () => {
		jest.useFakeTimers();
		jest.setSystemTime(new Date("2026-10-13T12:00:00Z"));
		const onCancel = jest.fn();
		render(
			<SignalRecords
				{...base}
				isFetched={false}
				isLoading
				isPending
				startedAt={Date.now()}
				rangeLabel="the last 30 days"
				onCancel={onCancel}
			/>
		);
		expect(screen.queryByRole("status")).toBeNull();
		act(() => {
			jest.advanceTimersByTime(6_000);
		});
		expect(screen.getByRole("status").textContent).toContain("Searching the last 30 days… 6 s");
		fireEvent.click(screen.getByText("Cancel"));
		expect(onCancel).toHaveBeenCalled();
	});

	it("keeps the previous rows on screen while a new range loads", () => {
		jest.useFakeTimers();
		jest.setSystemTime(new Date("2026-10-13T12:00:00Z"));
		const row = { spanId: "s1", traceId: "t1", name: "chat gpt-4o", timestamp: "2026-10-13T11:00:00Z" };
		render(
			<SignalRecords
				{...base}
				rows={[row]}
				isPending
				startedAt={Date.now() - 3_000}
				rangeLabel="the last 7 days"
				onCancel={jest.fn()}
			/>
		);
		expect(screen.getByRole("status").textContent).toContain("Searching the last 7 days… 3 s");
		expect(screen.queryByText(/No traces found/)).toBeNull();
		expect(document.querySelectorAll("button").length).toBeGreaterThan(1);
	});
});

describe("list paging helpers", () => {
	it("keys cursors by everything but the offset, and by type for relative ranges", () => {
		const a = listCursorKey("/api/telemetry/request", {
			offset: 0,
			limit: 25,
			timeLimit: { type: "1M", start: "2026-09-13T00:00:00Z", end: "2026-10-13T00:00:00Z" },
		});
		const b = listCursorKey("/api/telemetry/request", {
			offset: 50,
			limit: 25,
			timeLimit: { type: "1M", start: "2026-09-13T00:01:00Z", end: "2026-10-13T00:01:00Z" },
		});
		const c = listCursorKey("/api/telemetry/request", {
			offset: 0,
			limit: 50,
			timeLimit: { type: "1M" },
		});
		expect(a).toBe(b);
		expect(a).not.toBe(c);
	});

	it("names the range being searched", () => {
		expect(
			listRangeLabel({ type: "1M", start: "2026-09-13T00:00:00Z", end: "2026-10-13T00:00:00Z" })
		).toBe("the last 30 days");
		expect(
			listRangeLabel({ type: "24H", start: "2026-10-12T00:00:00Z", end: "2026-10-13T00:00:00Z" })
		).toBe("the last 24 hours");
		expect(listRangeLabel({ type: "CUSTOM", start: "a", end: "b" })).toBe("the selected range");
	});
});
