/**
 * @jest-environment jsdom
 */
jest.mock("@/utils/api", () => ({ getData: jest.fn() }));
jest.mock("next/navigation", () => ({
	usePathname: () => "/agents/0123456789abcdef",
	useSearchParams: () => new URLSearchParams("versionHash=v1&spanNames=old&selected=s9"),
	useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import NodeDetailPanel from "@/components/(playground)/agents/node-detail-panel";
import {
	buildMonitoringHref,
	linkedMonitoringFilter,
} from "@/components/(playground)/agents/node-detail-links";
import { getData } from "@/utils/api";
import { useRootStore } from "@/store";
import type { AggregateGraph } from "@/lib/platform/agents/aggregate-graph";
import type { NodeDetail } from "@/lib/platform/agents/node-detail";

const mockGetData = jest.mocked(getData);

const graph: AggregateGraph = {
	nodes: [
		{ id: "agent run", spanName: "agent run", spanCount: 50, p50Ms: 900, errorRate: 0, depth: 0, kind: "span" },
		{ id: "chat gpt-4o", spanName: "chat gpt-4o", spanCount: 40, p50Ms: 400, errorRate: 0.1, depth: 1, kind: "span" },
		{ id: "tool:lookup_weather", spanName: "lookup_weather", spanCount: 12, p50Ms: 300, errorRate: 0, depth: 2, kind: "tool" },
	],
	edges: [
		{ from: "agent run", to: "chat gpt-4o", count: 40, p50Ms: 400, errorRate: 0 },
		{ from: "chat gpt-4o", to: "tool:lookup_weather", count: 12, p50Ms: 300, errorRate: 0 },
	],
	traceCount: 50,
	spanCount: 90,
};

const detail: NodeDetail = {
	name: "chat gpt-4o",
	kind: "span",
	window: { start: "2026-09-26T00:00:00.000Z", end: "2026-09-27T00:00:00.000Z" },
	summary: { calls: 40, errors: 4, errorRate: 0.1, p50Ms: 400, p95Ms: 1500, llmCalls: 40 },
	models: [{ model: "gpt-4o", calls: 40, inputTokens: 1200, outputTokens: 300, cost: 0.0123 }],
	examples: [
		{ traceId: "t1", spanId: "span-1", timestampMs: 1790000000000, durationMs: 420, statusCode: "STATUS_CODE_OK", error: false },
		{ traceId: "t2", spanId: "span-2", timestampMs: 1790000001000, durationMs: 2100, statusCode: "STATUS_CODE_ERROR", error: true },
	],
	slowest: [],
};

function renderPanel(nodeId = "chat gpt-4o", onSelectNode = jest.fn(), onClose = jest.fn()) {
	const node = graph.nodes.find((n) => n.id === nodeId) ?? null;
	render(
		<NodeDetailPanel
			agentKey="0123456789abcdef"
			node={node}
			graph={graph}
			onSelectNode={onSelectNode}
			onClose={onClose}
		/>
	);
	return { onSelectNode, onClose };
}

beforeEach(() => {
	mockGetData.mockReset();
	const { updateFilter } = useRootStore.getState().filter;
	updateFilter("timeLimit.type", "24H");
	updateFilter("selectedConfig", {}, { clearFilter: true });
});

describe("NodeDetailPanel", () => {
	it("asks for the node over the page's time window and shows its stats", async () => {
		mockGetData.mockResolvedValue({ data: detail });
		renderPanel();

		expect(screen.getByText("Loading node details…")).toBeInTheDocument();
		expect(await screen.findByText("10.0%")).toBeInTheDocument();

		const url = new URL(mockGetData.mock.calls[0][0].url, "http://localhost");
		expect(url.pathname).toBe("/api/agents/0123456789abcdef/graph/node");
		expect(url.searchParams.get("name")).toBe("chat gpt-4o");
		expect(url.searchParams.get("kind")).toBe("span");
		const { start, end } = useRootStore.getState().filter.details.timeLimit;
		expect(url.searchParams.get("start")).toBe(new Date(start as Date).toISOString());
		expect(url.searchParams.get("end")).toBe(new Date(end as Date).toISOString());
		expect(url.searchParams.has("versionHash")).toBe(false);

		expect(screen.getByText("Calls", { selector: "div" })).toBeInTheDocument();
		expect(screen.getByText("400ms")).toBeInTheDocument();
		expect(screen.getByText("1.50s")).toBeInTheDocument();
		// Models, tokens and cost.
		expect(screen.getByText("gpt-4o")).toBeInTheDocument();
		expect(screen.getByText("1.2K")).toBeInTheDocument();
		expect(screen.getByText("$0.0123")).toBeInTheDocument();
	});

	it("passes the page's active version", async () => {
		useRootStore.getState().filter.updateFilter("selectedConfig", {
			versionFilter: { versionHash: "v1", firstSeen: "a", lastSeen: "b", hasAttributeSpans: false },
		});
		mockGetData.mockResolvedValue({ data: detail });
		renderPanel();
		await screen.findByText("gpt-4o");
		const url = new URL(mockGetData.mock.calls[0][0].url, "http://localhost");
		expect(url.searchParams.get("versionHash")).toBe("v1");
	});

	it("lists incoming and outgoing edges, each selecting its node", async () => {
		mockGetData.mockResolvedValue({ data: detail });
		const { onSelectNode } = renderPanel();
		await screen.findByText("gpt-4o");

		fireEvent.click(screen.getByRole("button", { name: "Show agent run" }));
		expect(onSelectNode).toHaveBeenCalledWith("agent run");
		fireEvent.click(screen.getByRole("button", { name: "Show lookup_weather" }));
		expect(onSelectNode).toHaveBeenCalledWith("tool:lookup_weather");
		expect(screen.getAllByText("40 calls").length).toBeGreaterThan(0);
		expect(screen.getByText("12 calls")).toBeInTheDocument();
	});

	// SHIELD: workspace isolation — an agent's page is Security's: the span opens in Security's own trace explorer.
	it("links each recent span to the trace in Security's trace explorer", async () => {
		mockGetData.mockResolvedValue({ data: detail });
		renderPanel();
		await screen.findByText("gpt-4o");

		const link = screen.getByRole("link", { name: "Open trace for span span-1" });
		expect(link).toHaveAttribute("href", "/security/traces?selected=span-1");
		const rows = screen.getByText("Recent spans").parentElement as HTMLElement;
		expect(within(rows).getByText("Error")).toBeInTheDocument();
		expect(within(rows).getByText("2.10s")).toBeInTheDocument();
	});

	it("builds the Monitoring link for the node's spans", async () => {
		mockGetData.mockResolvedValue({ data: detail });
		const { onClose } = renderPanel();
		await screen.findByText("gpt-4o");

		const link = screen.getByRole("link", { name: /View these spans/ });
		const href = new URL(link.getAttribute("href") as string, "http://localhost");
		expect(href.pathname).toBe("/agents/0123456789abcdef");
		expect(href.searchParams.get("tab")).toBe("monitoring");
		expect(href.searchParams.get("spanNames")).toBe("chat gpt-4o");
		expect(href.searchParams.get("tr")).toBe("24H");
		expect(href.searchParams.get("versionHash")).toBe("v1");
		expect(href.searchParams.has("selected")).toBe(false);
		// jsdom cannot navigate; stop the browser default, keep React's handler.
		link.addEventListener("click", (event) => event.preventDefault());
		fireEvent.click(link);
		expect(onClose).toHaveBeenCalled();
	});

	it("shows tool nodes' slowest calls", async () => {
		mockGetData.mockResolvedValue({
			data: {
				...detail,
				name: "lookup_weather",
				kind: "tool",
				models: [],
				slowest: [detail.examples[1]],
			},
		});
		renderPanel("tool:lookup_weather");
		expect(await screen.findByText("Slowest calls")).toBeInTheDocument();
		expect(screen.getByText("Invocations")).toBeInTheDocument();
		expect(screen.getByText("Failure rate")).toBeInTheDocument();
		const url = new URL(mockGetData.mock.calls[0][0].url, "http://localhost");
		expect(url.searchParams.get("name")).toBe("lookup_weather");
		expect(url.searchParams.get("kind")).toBe("tool");
	});

	it("shows an empty state", async () => {
		mockGetData.mockResolvedValue({
			data: { ...detail, summary: { ...detail.summary, calls: 0 }, models: [], examples: [] },
		});
		renderPanel();
		expect(
			await screen.findByText("No spans for this node in the selected time range.")
		).toBeInTheDocument();
	});

	it("shows an error state", async () => {
		mockGetData.mockResolvedValue({ err: "Choose a time range of 92 days or less to open a node." });
		renderPanel();
		expect(await screen.findByRole("alert")).toHaveTextContent("92 days");
	});

	it("closes on Escape", async () => {
		mockGetData.mockResolvedValue({ data: detail });
		const { onClose } = renderPanel();
		await screen.findByText("gpt-4o");
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		await waitFor(() => expect(onClose).toHaveBeenCalled());
	});
});

describe("node detail links", () => {
	it("filters tool nodes on the tool attribute and keeps custom windows", () => {
		const href = buildMonitoringHref({
			pathname: "/agents/k",
			search: "models=gpt-4o&tab=overview",
			node: { name: "lookup_weather", kind: "tool" },
			timeLimit: {
				type: "CUSTOM",
				start: new Date("2026-09-01T00:00:00Z"),
				end: new Date("2026-09-02T00:00:00Z"),
			},
		});
		const params = new URL(href, "http://localhost").searchParams;
		expect(params.get("tab")).toBe("monitoring");
		expect(params.has("models")).toBe(false);
		expect(params.has("spanNames")).toBe(false);
		expect(params.getAll("cf")).toEqual(["SpanAttributes|gen_ai.tool.name|lookup_weather"]);
		expect(params.get("ts")).toBe("2026-09-01T00:00:00.000Z");
		expect(params.get("te")).toBe("2026-09-02T00:00:00.000Z");
	});

	it("uses an exact SpanName filter for names containing commas", () => {
		const href = buildMonitoringHref({
			pathname: "/agents/k",
			search: "",
			node: { name: "a,b", kind: "span" },
			timeLimit: { type: "7D" },
		});
		const params = new URL(href, "http://localhost").searchParams;
		expect(params.has("spanNames")).toBe(false);
		expect(params.getAll("cf")).toEqual(["Field|SpanName|a,b"]);
	});

	it("reads the node filter back from the URL", () => {
		expect(linkedMonitoringFilter(new URLSearchParams("tab=monitoring"))).toBeNull();
		expect(
			linkedMonitoringFilter(
				new URLSearchParams("spanNames=chat&cf=SpanAttributes%7Cgen_ai.tool.name%7Cx%7Cy")
			)
		).toEqual({
			spanNames: ["chat"],
			customFilters: [{ attributeType: "SpanAttributes", key: "gen_ai.tool.name", value: "x|y" }],
		});
	});
});
