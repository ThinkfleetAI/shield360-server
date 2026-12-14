/** @jest-environment jsdom */
// SHIELD: unified explore — the source switch, the first-visit explainer, the
// interleaved table's labels and the Request tab of the side panel.
import type { ReactNode } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import * as en from "@/constants/messages/en";

let mockQuery = "";
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: mockReplace }),
	usePathname: () => "/explore",
	useSearchParams: () => new URLSearchParams(mockQuery),
}));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: { href: string; children: ReactNode }) => <a href={href} {...rest}>{children}</a> }));
jest.mock("@/components/(playground)/observability/signal-page", () => ({
	__esModule: true,
	default: ({ title, actions, toolbar, children }: { title: string; actions: ReactNode; toolbar: ReactNode; children: ReactNode }) => (
		<div>
			<h1>{title}</h1>
			{actions}
			{toolbar}
			<main>{children}</main>
		</div>
	),
}));
jest.mock("@/components/(playground)/logs/log-explorer", () => ({ __esModule: true, default: () => <p>log explorer</p> }));
jest.mock("@/components/(playground)/traces/trace-explorer", () => ({ __esModule: true, default: ({ signal }: { signal: string }) => <p>trace explorer {signal}</p> }));
jest.mock("@/components/(playground)/explore/explore-both", () => ({ __esModule: true, default: () => <p>both</p> }));
jest.mock("@/components/(playground)/detail-panel/record-panels", () => ({ TracePreview: ({ spanId }: { spanId: string }) => <p>waterfall {spanId}</p> }));
jest.mock("@/components/(playground)/observability/trace-logs-panel", () => ({ __esModule: true, default: ({ traceId }: { traceId: string }) => <p>trace logs {traceId}</p> }));
jest.mock("@/components/(playground)/logs/log-context", () => ({ __esModule: true, default: ({ rowId }: { rowId: string }) => <p>around {rowId}</p> }));
jest.mock("@/components/(playground)/workspaces/use-workspace-href", () => ({ useWorkspaceHref: () => (href: string) => href }));

import ExplorePage, { EXPLORE_EXPLAINER_KEY } from "@/components/(playground)/explore/explore-page";
import { RequestView } from "@/components/(playground)/explore/request-view";

beforeEach(() => {
	mockQuery = "";
	mockReplace.mockClear();
	window.localStorage.clear();
});

describe("the Explore screen", () => {
	it("opens on Both, and switches source keeping the other parameters", () => {
		mockQuery = "tr=7D&fq=x&selected=log:1";
		render(<ExplorePage basePath="/explore" />);
		expect(screen.getByRole("heading", { level: 1 }).textContent).toBe(en.EXPLORE_TITLE);
		expect(screen.getByText("both")).toBeInTheDocument();
		const group = screen.getByRole("group", { name: en.EXPLORE_SOURCE_LABEL });
		expect(within(group).getByRole("button", { name: en.EXPLORE_SOURCE_NAMES.both })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(within(group).getByRole("button", { name: en.EXPLORE_SOURCE_NAMES.spans }));
		expect(mockReplace).toHaveBeenCalledWith("/explore?tr=7D&fq=x&source=spans&view=traces", { scroll: false });
	});

	it("shows the spans view switch only with spans", () => {
		mockQuery = "source=spans&view=spans";
		render(<ExplorePage basePath="/explore" />);
		expect(screen.getByText("trace explorer spans")).toBeInTheDocument();
		fireEvent.click(within(screen.getByRole("group", { name: en.EXPLORE_VIEW_LABEL })).getByRole("button", { name: en.EXPLORE_VIEW_NAMES.traces }));
		expect(mockReplace).toHaveBeenCalledWith("/explore?source=spans&view=traces", { scroll: false });
	});

	it("explains logs, spans and traces on the first visit only", () => {
		const first = render(<ExplorePage basePath="/explore" />);
		const explainer = screen.getByRole("region", { name: en.EXPLORE_EXPLAINER_TITLE });
		expect(explainer.textContent).toContain(en.EXPLORE_EXPLAINER_SPAN);
		expect(explainer.textContent).toContain(en.EXPLORE_EXPLAINER_TRACE);
		expect(explainer.textContent).toContain(en.EXPLORE_EXPLAINER_LOG);
		fireEvent.click(screen.getByRole("button", { name: en.EXPLORE_EXPLAINER_DISMISS }));
		expect(window.localStorage.getItem(EXPLORE_EXPLAINER_KEY)).toBe("1");
		first.unmount();
		render(<ExplorePage basePath="/explore" />);
		expect(screen.queryByRole("region", { name: en.EXPLORE_EXPLAINER_TITLE })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: en.EXPLORE_EXPLAINER_SHOW }));
		expect(screen.getByRole("region", { name: en.EXPLORE_EXPLAINER_TITLE })).toBeInTheDocument();
	});
});

describe("the Request tab", () => {
	it("shows a span's waterfall beside every log of its trace", () => {
		render(<RequestView kind="span" record={{ SpanId: "abcd1234", TraceId: "feed0001", Timestamp: "2026-11-24 10:00:00" }} />);
		expect(screen.getByText("waterfall abcd1234")).toBeInTheDocument();
		expect(screen.getByText("trace logs feed0001")).toBeInTheDocument();
		expect(screen.getByRole("link", { name: en.EXPLORE_PANEL_OPEN_TRACE })).toHaveAttribute("href", "/telemetry/traces/abcd1234?traceId=feed0001");
	});

	it("shows the lines around a log written outside any traced request", () => {
		render(<RequestView kind="log" record={{ rowId: "77", TraceId: "00000000000000000000000000000000", ServiceName: "api", Timestamp: "2026-11-24 10:00:00" }} />);
		expect(screen.getByText(en.EXPLORE_PANEL_SURROUNDING)).toBeInTheDocument();
		expect(screen.getByText("around 77")).toBeInTheDocument();
		expect(screen.queryByText(/waterfall/)).not.toBeInTheDocument();
	});
});
