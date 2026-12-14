/**
 * @jest-environment jsdom
 */
import { render, screen } from "@testing-library/react";
import { TraceDetailView } from "@/components/(playground)/observability/trace-detail-page";
import { __clearTelemetryRequestCache } from "@/utils/telemetry-request-cache";
import getMessage from "@/constants/messages";

// SHIELD: on a coding-agent span the header's time card shows the session's
// wall-clock length from the session digest, not the span's own duration, so
// it is labelled "Session length". A 0 ms tool span read "Duration 32.4h".

jest.mock("next/navigation", () => ({
	useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
	useSearchParams: () => new URLSearchParams("traceId=t-1"),
	usePathname: () => "/telemetry",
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

function span(attrs: Record<string, string>) {
	return {
		err: null,
		record: {
			TraceId: "t-1",
			SpanId: "span-1",
			SpanName: "coding_agent.tool.call",
			ServiceName: "claude-code",
			Timestamp: "2026-10-14T02:50:14Z",
			Duration: 0,
			SpanAttributes: attrs,
			ResourceAttributes: {},
		},
	};
}

describe("TraceDetailView time card", () => {
	it("labels a coding-agent session's wall-clock length as Session length", async () => {
		route({
			"/api/telemetry/request/span/": () =>
				json(span({ "coding_agent.client": "claude-code", "coding_agent.session.id": "sess-1" })),
			"/api/coding-agents/sessions/sess-1/digest": () =>
				json({ data: { total_tokens: 7577996, duration_ms: 116_640_000, model: "claude-opus-5-5" } }),
		});

		render(<TraceDetailView spanId="span-1" type="traces" variant="sheet" />);

		// The view loads the span and then the session digest; on a busy runner that takes longer than findBy's 1 s default.
		const card = (await screen.findByText("32.4h", undefined, { timeout: 8_000 })).parentElement!;
		expect(card.textContent).toContain(m.OBSERVABILITY_SESSION_LENGTH);
		expect(card.textContent).not.toContain(m.OBSERVABILITY_DURATION);
	}, 15_000);

	it("keeps Duration for a span that is not part of a coding-agent session", async () => {
		route({
			"/api/telemetry/request/span/": () => json(span({})),
		});

		render(<TraceDetailView spanId="span-1" type="traces" variant="sheet" />);

		expect((await screen.findAllByText(m.OBSERVABILITY_DURATION)).length).toBeGreaterThan(0);
		expect(screen.queryByText(m.OBSERVABILITY_SESSION_LENGTH)).toBeNull();
	});
});
