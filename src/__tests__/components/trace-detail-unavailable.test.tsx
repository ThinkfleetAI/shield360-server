/**
 * @jest-environment jsdom
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TraceDetailView } from "@/components/(playground)/observability/trace-detail-page";
import { __clearTelemetryRequestCache } from "@/utils/telemetry-request-cache";
import getMessage from "@/constants/messages";

// The span detail never renders blank: when the span cannot be shown it says
// why, offers Try again, and for a session whose span has not arrived yet it
// shows the session's summary.

jest.mock("next/navigation", () => ({
	useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
	useSearchParams: () => new URLSearchParams("traceId=t-1"),
	usePathname: () => "/agents/x",
}));
jest.mock("@/store", () => ({
	useRootStore: Object.assign(() => "default", { getState: () => ({ project: {}, organisation: {}, databaseConfig: { list: [] } }) }),
}));
jest.mock("@/utils/hooks/useBreadcrumbs", () => ({ useCustomBreadcrumbs: () => undefined }));
jest.mock("@/components/(playground)/observability/span-hierarchy-explorer", () => ({
	__esModule: true,
	default: () => <div data-testid="hierarchy" />,
}));
jest.mock("@/components/ui/resizable", () => ({
	ResizablePanelGroup: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	ResizablePanel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
	ResizableHandle: () => null,
}));
jest.mock("@/components/(playground)/request/components/trace-ai-analysis-panel", () => ({
	__esModule: true,
	default: () => null,
}));
jest.mock("@/components/(playground)/request/components/evaluations", () => ({
	__esModule: true,
	default: () => null,
}));
jest.mock("@/components/(playground)/scanner/scanner-session-findings", () => ({
	__esModule: true,
	default: () => null,
}));

const m = getMessage();
const fetchMock = jest.fn();

function json(body: unknown, status = 200) {
	return Promise.resolve({
		ok: status >= 200 && status < 300,
		status,
		text: () => Promise.resolve(JSON.stringify(body)),
		json: () => Promise.resolve(body),
	});
}

beforeEach(() => {
	__clearTelemetryRequestCache();
	fetchMock.mockReset();
	(global as any).fetch = fetchMock;
});

function route(handlers: Record<string, () => Promise<unknown>>) {
	fetchMock.mockImplementation((url: string) => {
		const key = Object.keys(handlers).find((k) => String(url).startsWith(k));
		return key ? handlers[key]() : json({ records: [], total: 0 });
	});
}

describe("TraceDetailView when the span cannot be shown", () => {
	it("shows a plain error for a database failure and asks again on Try again", async () => {
		let spanCalls = 0;
		route({
			"/api/telemetry/request/span/": () => {
				spanCalls += 1;
				return spanCalls === 1
					? json({ err: "Code: 386. NO_COMMON_TYPE" })
					: json({
							err: null,
							record: {
								TraceId: "t-1",
								SpanId: "span-1",
								SpanName: "coding_agent.llm.turn",
								ServiceName: "claude-code",
								Timestamp: "2026-10-02T10:00:00Z",
								Duration: 1000000,
								SpanAttributes: {},
								ResourceAttributes: {},
							},
						});
			},
		});

		render(<TraceDetailView spanId="span-1" type="traces" variant="sheet" />);

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain(m.SPAN_DETAIL_LOAD_FAILED_TITLE);
		// SHIELD: the engine's own text never reaches the page (utils/telemetry-error.ts).
		expect(alert.textContent).toContain(m.QUERY_FAILED);
		expect(alert.textContent).not.toContain("NO_COMMON_TYPE");

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: m.SPAN_DETAIL_RETRY }));
		});
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(spanCalls).toBe(2);
		expect(screen.getByTestId("hierarchy")).toBeTruthy();
	});

	it("shows a running session's summary when its span has not arrived", async () => {
		route({
			"/api/telemetry/request/span/": () =>
				json({ err: m.TRACE_SPAN_NOT_IN_TRACE, notFound: true }),
			"/api/coding-agents/sessions/sess-1/digest": () =>
				json({
					data: {
						total_tokens: 12345,
						cost_usd: 1.5,
						duration_ms: 125000,
						model: "claude-opus",
						repo_url: "https://github.com/acme/app.git",
						branch: "main",
						lines_added: 10,
						lines_removed: 2,
						commit_count: 1,
					},
				}),
		});

		render(
			<TraceDetailView
				spanId="span-1"
				type="traces"
				variant="sheet"
				navigationRows={[{ spanId: "span-1", traceId: "t-1", sessionId: "sess-1" }]}
			/>
		);

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain(m.SPAN_DETAIL_NOT_FOUND_TITLE);
		expect(alert.textContent).toContain(m.SPAN_DETAIL_SESSION_RUNNING);
		expect(await screen.findByText("12,345")).toBeTruthy();
		expect(screen.getByText("claude-opus")).toBeTruthy();
		expect(screen.getByText("acme/app")).toBeTruthy();
		expect(screen.getByText("2m 5s")).toBeTruthy();
	});

	it("says the span was not found when there is no session to fall back to", async () => {
		route({
			"/api/telemetry/request/span/": () =>
				json({ err: m.TRACE_SPAN_NOT_FOUND, notFound: true }),
		});

		render(<TraceDetailView spanId="span-9" type="traces" variant="sheet" />);

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain(m.SPAN_DETAIL_NOT_FOUND_BODY);
		expect(fetchMock.mock.calls.some(([url]) => String(url).includes("/digest"))).toBe(false);
	});

	it("shows an error when the span request itself fails", async () => {
		route({
			"/api/telemetry/request/span/": () => json({ err: "Internal error" }, 500),
		});

		render(<TraceDetailView spanId="span-2" type="traces" variant="sheet" />);

		const alert = await screen.findByRole("alert");
		expect(alert.textContent).toContain("Internal error");
		expect(screen.getByRole("button", { name: m.SPAN_DETAIL_RETRY })).toBeTruthy();
	});
});
