/**
 * @jest-environment jsdom
 */
// SHIELD: background telemetry queries in the Telemetry list. A search too
// large to wait for offers to run in the background; the drawer lists jobs
// with a progress bar, Cancel and Download, and covers its loading, empty and
// error states.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import SignalRecords from "@/components/(playground)/observability/signal-records";
import { QueryJobsDrawer, useQueryJobs, type QueryJob } from "@/components/(playground)/observability/query-jobs";
import { offersBackgroundQuery } from "@/components/(playground)/observability/list-paging";
import getMessage from "@/constants/messages";

jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const m = getMessage();
const config = { key: "traces", label: "Traces", getRowId: (row: any) => row.spanId } as any;
const base = { config, rows: [] as any[], visibilityColumns: {}, isFetched: true, isLoading: false, onOpen: jest.fn() };

describe("Run in background", () => {
	afterEach(() => jest.useRealTimers());

	it("is offered when the search was too large or too slow, not for other errors", () => {
		expect(offersBackgroundQuery(m.QUERY_RANGE_TOO_LARGE, m)).toBe(true);
		expect(offersBackgroundQuery(m.QUERY_TOOK_TOO_LONG, m)).toBe(true);
		expect(offersBackgroundQuery(m.QUERY_FAILED, m)).toBe(false);
		expect(offersBackgroundQuery(null, m)).toBe(false);
	});

	it("shows the offer in the list's error state", async () => {
		const onRun = jest.fn();
		render(<SignalRecords {...base} error={m.QUERY_TOOK_TOO_LONG} onRetry={jest.fn()} onRunInBackground={onRun} />);
		expect(screen.getByText(m.QUERY_JOB_OFFER)).toBeTruthy();
		await act(async () => {
			fireEvent.click(screen.getByText(m.QUERY_JOB_RUN_IN_BACKGROUND));
		});
		expect(onRun).toHaveBeenCalled();
	});

	it("appears beside Cancel once a search has run for 15 s", () => {
		jest.useFakeTimers();
		render(
			<SignalRecords {...base} isFetched={false} isLoading isPending startedAt={Date.now()} onCancel={jest.fn()} onRunInBackground={jest.fn()} />
		);
		act(() => {
			jest.advanceTimersByTime(5_000);
		});
		expect(screen.queryByText(m.QUERY_JOB_RUN_IN_BACKGROUND)).toBeNull();
		act(() => {
			jest.advanceTimersByTime(11_000);
		});
		expect(screen.getByText(m.QUERY_JOB_RUN_IN_BACKGROUND)).toBeTruthy();
	});
});

function job(over: Partial<QueryJob> = {}): QueryJob {
	return {
		id: "cqueryjob000000000001",
		signal: "traces",
		status: "running",
		cancelRequested: false,
		rowsRead: 250,
		totalRows: 1000,
		progress: 25,
		resultRows: 0,
		truncated: false,
		sizeBytes: null,
		error: null,
		window: { start: "2026-09-13T00:00:00.000Z", end: "2026-10-13T00:00:00.000Z" },
		createdAt: "2026-10-13T00:00:00.000Z",
		completedAt: null,
		expiresAt: null,
		...over,
	};
}

function Harness() {
	const state = useQueryJobs(true);
	return <QueryJobsDrawer open onOpenChange={() => undefined} state={state} />;
}

function respond(body: unknown, ok = true) {
	(global as any).fetch = jest.fn(async () => ({ ok, status: ok ? 200 : 500, json: async () => body, text: async () => JSON.stringify(body) }));
}

describe("the drawer", () => {
	it("shows progress, Cancel and Download", async () => {
		respond({ data: [job(), job({ id: "cqueryjob000000000002", status: "ready", progress: 100, resultRows: 1234, truncated: true })] });
		render(<Harness />);
		const bar = await screen.findByRole("progressbar");
		expect(bar.getAttribute("aria-valuenow")).toBe("25");
		expect(screen.getByText(m.QUERY_JOB_PROGRESS(250, 1000))).toBeTruthy();
		expect(screen.getByText(m.QUERY_JOB_CANCEL)).toBeTruthy();
		const download = screen.getByText(m.QUERY_JOB_DOWNLOAD).closest("a")!;
		expect(download.getAttribute("href")).toBe("/api/telemetry/query-jobs/cqueryjob000000000002/download");
		expect(screen.getByText(m.QUERY_JOB_RESULT(1234, true))).toBeTruthy();
	});

	it("says when there are none, and when they cannot be loaded", async () => {
		respond({ data: [] });
		const { unmount } = render(<Harness />);
		expect(await screen.findByText(m.QUERY_JOB_EMPTY)).toBeTruthy();
		unmount();
		respond({ err: "nope" }, false);
		render(<Harness />);
		expect(await screen.findByText(m.QUERY_JOB_LOAD_FAILED)).toBeTruthy();
	});

	it("explains a failed job in plain words", async () => {
		respond({ data: [job({ status: "failed", error: "timeout" })] });
		render(<Harness />);
		await waitFor(() => expect(screen.getByText(m.QUERY_JOB_ERRORS.timeout)).toBeTruthy());
	});
});
