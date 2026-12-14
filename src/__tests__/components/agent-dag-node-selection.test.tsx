/**
 * @jest-environment jsdom
 */
jest.mock("@/utils/api", () => ({ getData: jest.fn() }));
jest.mock("@/components/(playground)/agents/node-detail-panel", () => ({
	__esModule: true,
	default: ({ node, onClose }: { node: { spanName: string } | null; onClose: () => void }) =>
		node ? (
			<div role="dialog" aria-label="node details">
				{node.spanName}
				<button onClick={onClose}>close</button>
			</div>
		) : null,
}));
const mockSearch = { value: "" };
jest.mock("next/navigation", () => ({
	useSearchParams: () => new URLSearchParams(mockSearch.value),
}));
jest.mock("@/components/(playground)/observability/signal-list", () => {
	// Stands in for the list: like the real one, it resets filters on mount.
	const { useEffect } = jest.requireActual("react");
	const { useRootStore } = jest.requireActual("@/store");
	return {
		__esModule: true,
		default: function SignalListStub() {
			useEffect(() => {
				useRootStore
					.getState()
					.filter.updateFilter("selectedConfig", { serviceNames: ["svc"] }, { clearFilter: true });
			}, []);
			return <div>list</div>;
		},
	};
});

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AgentDag from "@/components/(playground)/agents/agent-dag";
import AgentMonitoringTab from "@/components/(playground)/agents/agent-monitoring-tab";
import { getData } from "@/utils/api";
import { useRootStore } from "@/store";

const graph = {
	nodes: [
		{ id: "agent run", spanName: "agent run", spanCount: 5, p50Ms: 10, errorRate: 0, depth: 0, kind: "span" },
		{ id: "chat", spanName: "chat", spanCount: 5, p50Ms: 10, errorRate: 0, depth: 1, kind: "span" },
	],
	edges: [{ from: "agent run", to: "chat", count: 5, p50Ms: 10, errorRate: 0 }],
	traceCount: 5,
	spanCount: 10,
};

beforeAll(() => {
	(global as unknown as { ResizeObserver: unknown }).ResizeObserver = class {
		observe() {}
		disconnect() {}
	};
});

describe("AgentDag node selection", () => {
	beforeEach(() => {
		jest.mocked(getData).mockResolvedValue({ data: { graph } });
	});

	it("opens a node on click and marks it selected", async () => {
		render(<AgentDag agentKey="k" versionHash={null} />);
		const node = await screen.findByRole("button", { name: "chat" });
		expect(node).toHaveAttribute("tabindex", "0");
		expect(node).toHaveAttribute("aria-pressed", "false");

		fireEvent.click(node);
		expect(await screen.findByRole("dialog")).toHaveTextContent("chat");
		expect(screen.getByRole("button", { name: "chat" })).toHaveAttribute("aria-pressed", "true");

		fireEvent.click(screen.getByText("close"));
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
		expect(screen.getByRole("button", { name: "chat" })).toHaveAttribute("aria-pressed", "false");
	});

	it("opens a node from the keyboard", async () => {
		render(<AgentDag agentKey="k" versionHash={null} />);
		const node = await screen.findByRole("button", { name: "agent run" });
		fireEvent.keyDown(node, { key: "Enter" });
		expect(await screen.findByRole("dialog")).toHaveTextContent("agent run");
	});

	it("opens a node with Space", async () => {
		render(<AgentDag agentKey="k" versionHash={null} />);
		const node = await screen.findByRole("button", { name: "chat" });
		fireEvent.keyDown(node, { key: " " });
		expect(await screen.findByRole("dialog")).toHaveTextContent("chat");
	});
});

describe("AgentMonitoringTab linked filter", () => {
	beforeEach(() => {
		useRootStore.getState().filter.updateFilter("selectedConfig", {}, { clearFilter: true });
	});

	it("re-applies a node's span filter after the list resets filters", () => {
		mockSearch.value = "tab=monitoring&spanNames=chat";
		render(<AgentMonitoringTab />);
		const config = useRootStore.getState().filter.details.selectedConfig;
		expect(config.spanNames).toEqual(["chat"]);
		expect(config.serviceNames).toEqual(["svc"]);
	});

	it("leaves filters alone without a linked filter", () => {
		mockSearch.value = "tab=monitoring";
		render(<AgentMonitoringTab />);
		expect(useRootStore.getState().filter.details.selectedConfig.spanNames).toBeUndefined();
	});
});
