/** @jest-environment jsdom */
// SHIELD: application logs — on screen: the Logs tab's empty state says how
// to send logs (off until turned on), body search commits after typing, a
// trace's logs are scoped and can be widened, the trace view's Logs tab reads
// the trace's (or span's) logs with loading, empty and error states, and the
// log rule form offers the log measures.
import { act, fireEvent, render, screen } from "@testing-library/react";

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => (
		<a href={href} {...rest}>
			{children}
		</a>
	),
}));

const mockFetch = { state: { data: null as unknown, error: null as unknown, isLoading: false, isFetched: true }, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	default: () => ({ ...mockFetch.state, fireRequest: mockFetch.fireRequest }),
}));

const mockStore: { details: any; updateFilter: jest.Mock } = { details: { selectedConfig: {} }, updateFilter: jest.fn() };
jest.mock("@/store", () => ({
	useRootStore: (selector: (state: unknown) => unknown) => selector({ filter: { details: mockStore.details, updateFilter: mockStore.updateFilter } }),
}));

import LogsEmptyState from "@/components/(playground)/observability/logs-empty-state";
import LogSearch, { LogTraceScope } from "@/components/(playground)/observability/log-search";
import TraceLogsPanel, { traceLogsRequest, TRACE_LOGS_LIMIT } from "@/components/(playground)/observability/trace-logs-panel";
import LogHealthFields from "@/components/(playground)/alerts/log-rule-fields";
import { LOG_HEALTH_DEFAULTS } from "@/lib/alerts/log-rules/health";

beforeEach(() => {
	jest.useRealTimers();
	mockFetch.fireRequest.mockReset();
	mockFetch.state = { data: null, error: null, isLoading: false, isFetched: true };
	mockStore.details = { selectedConfig: {} };
	mockStore.updateFilter.mockReset();
});

describe("the Logs tab's empty state", () => {
	it("says logs are off until turned on, with each SDK's snippet", () => {
		render(<LogsEmptyState />);
		const empty = screen.getByTestId("logs-empty-state");
		expect(empty.textContent).toContain("No logs in this time range");
		expect(empty.textContent).toContain("off until you do");
		expect(empty.textContent).toContain("capture_logs=True");
		expect(screen.getByText("Setup").getAttribute("href")).toBe("/setup?tab=logs");
	});
});

describe("log search", () => {
	it("commits the text after a pause, and on Enter", () => {
		jest.useFakeTimers();
		render(<LogSearch />);
		const input = screen.getByLabelText("Search the text of log messages");
		fireEvent.change(input, { target: { value: "timeout" } });
		expect(mockStore.updateFilter).not.toHaveBeenCalled();
		act(() => {
			jest.advanceTimersByTime(600);
		});
		expect(mockStore.updateFilter).toHaveBeenCalledWith("selectedConfig", { search: "timeout" });
		mockStore.updateFilter.mockReset();
		fireEvent.change(input, { target: { value: "boom " } });
		fireEvent.keyDown(input, { key: "Enter" });
		expect(mockStore.updateFilter).toHaveBeenCalledWith("selectedConfig", { search: "boom" });
	});

	it("clears the search", () => {
		mockStore.details = { selectedConfig: { search: "boom" } };
		render(<LogSearch />);
		fireEvent.click(screen.getByLabelText("Clear search"));
		expect(mockStore.updateFilter).toHaveBeenCalledWith("selectedConfig", { search: undefined });
	});

	it("shows the trace a link narrowed to, and widens on request", () => {
		const { container, rerender } = render(<LogTraceScope />);
		expect(container.textContent).toBe("");
		mockStore.details = { selectedConfig: { traceIds: ["0123456789abcdef0123"] } };
		rerender(<LogTraceScope />);
		expect(screen.getByText("Trace 0123456789ab…")).toBeTruthy();
		fireEvent.click(screen.getByLabelText("Show logs from every trace"));
		expect(mockStore.updateFilter).toHaveBeenCalledWith("selectedConfig", { traceIds: undefined, spanIds: undefined });
	});
});

describe("the trace view's Logs tab", () => {
	// SHIELD: log stream — the tab reads pages itself, by fetch.
	const answer = (json: unknown, ok = true) => jest.fn(async () => ({ ok, json: async () => json }));
	const bodyOf = (call: unknown[]) => JSON.parse((call[1] as { body: string }).body);

	it("reads the trace's logs, oldest first, around the span", async () => {
		global.fetch = answer({ records: [], total: 0 }) as unknown as typeof fetch;
		await act(async () => {
			render(<TraceLogsPanel traceId="ab12" spanId="cd34" around="2026-10-29T12:00:00.000Z" />);
		});
		const calls = (global.fetch as jest.Mock).mock.calls;
		expect(calls[0][0]).toBe("/api/telemetry/logs");
		expect(bodyOf(calls[0])).toEqual(traceLogsRequest("ab12", null, "2026-10-29T12:00:00.000Z"));
		expect(bodyOf(calls[0])).toMatchObject({ limit: TRACE_LOGS_LIMIT, sorting: { type: "Timestamp", direction: "asc" }, selectedConfig: { traceIds: ["ab12"] } });
		await act(async () => {
			fireEvent.click(screen.getByText("This span"));
		});
		expect(bodyOf(calls.at(-1)).selectedConfig).toEqual({ traceIds: ["ab12"], spanIds: ["cd34"] });
		expect(screen.getByText("Open in Logs").closest("a")?.getAttribute("href")).toContain("logTrace=ab12");
	});

	it("lists the logs with their severity and links each one", async () => {
		global.fetch = answer({ records: [{ rowId: "123", Timestamp: "2026-10-29 12:00:01", SeverityText: "ERROR", SeverityNumber: 17, Body: "payment failed" }], total: 1 }) as unknown as typeof fetch;
		await act(async () => {
			render(<TraceLogsPanel traceId="ab12" spanId={null} />);
		});
		expect(screen.getByText("payment failed").closest("a")?.getAttribute("href")).toContain("/telemetry/logs/123");
		expect(screen.getByText("ERROR")).toBeTruthy();
		expect(screen.getByText("End of this trace's logs.")).toBeTruthy();
		// No span is open: only the whole trace.
		expect((screen.getByText("This span") as HTMLButtonElement).disabled).toBe(true);
	});

	it("says how logs link to traces when there are none, and offers a retry on failure", async () => {
		global.fetch = answer({ records: [], total: 0 }) as unknown as typeof fetch;
		const { unmount } = await act(async () => render(<TraceLogsPanel traceId="ab12" />));
		expect(screen.getByText(/No logs carry this trace's id/)).toBeTruthy();
		unmount();
		global.fetch = answer({ err: "boom" }, false) as unknown as typeof fetch;
		await act(async () => {
			render(<TraceLogsPanel traceId="ab12" />);
		});
		expect(screen.getByRole("alert").textContent).toContain("could not be loaded");
		await act(async () => {
			fireEvent.click(screen.getByText("Try again"));
		});
		expect(global.fetch).toHaveBeenCalledTimes(2);
	});
});

describe("the log rule form", () => {
	it("offers the log measures and keeps the other params when one changes", () => {
		const onChange = jest.fn();
		render(<LogHealthFields params={{ ...LOG_HEALTH_DEFAULTS }} onChange={onChange} />);
		const measure = screen.getByDisplayValue("Error log rate") as HTMLSelectElement;
		expect(Array.from(measure.options).map((o) => o.value)).toEqual(["log_count", "error_log_count", "error_log_rate"]);
		fireEvent.change(measure, { target: { value: "error_log_count" } });
		expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ metric: "error_log_count", windowSec: 300, groupBy: ["service"] }));
		fireEvent.click(screen.getByText("Add condition"));
		expect(onChange).toHaveBeenLastCalledWith(expect.objectContaining({ conditions: [{ field: "severity", op: "gte", values: [] }] }));
	});
});
