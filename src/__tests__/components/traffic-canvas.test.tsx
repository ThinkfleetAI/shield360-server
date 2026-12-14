/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import TrafficCanvas, { type TrafficCanvasEdge, type TrafficCanvasNode } from "@/components/(playground)/traffic/traffic-canvas";
import type { Point } from "@/lib/platform/traffic/layout";

// SHIELD: clear the highlight — a selected node or connection is cleared by a
// click on empty space or Esc; clicks on the map's own nodes and connections
// select, and the second click of a double-click does not.

const nodes: TrafficCanvasNode[] = [
	{ id: "computer:mac", kind: "agent", label: "Ryans-MacBook-Pro", title: "Ryans-MacBook-Pro", calls: 54, errors: 0 },
	{ id: "tool:Bash", kind: "tool", label: "Bash", title: "Bash", calls: 42, errors: 0 },
];
const edges: TrafficCanvasEdge[] = [{ id: "computer:mac->tool:Bash", from: "computer:mac", to: "tool:Bash", kind: "tool", calls: 42, errors: 0, title: "Ryans-MacBook-Pro → Bash" }];
const positions = new Map<string, Point>([
	["computer:mac", { x: 0, y: 0, angle: 0 }],
	["tool:Bash", { x: 120, y: 0, angle: 0 }],
]);

function setup(selectedId: string | null) {
	const onSelectNode = jest.fn();
	const onSelectEdge = jest.fn();
	const onClearSelection = jest.fn();
	const onOpenNode = jest.fn();
	render(
		<TrafficCanvas
			nodes={nodes}
			edges={edges}
			positions={positions}
			selectedId={selectedId}
			onSelectNode={onSelectNode}
			onSelectEdge={onSelectEdge}
			onClearSelection={onClearSelection}
			onOpenNode={onOpenNode}
		/>
	);
	return { onSelectNode, onSelectEdge, onClearSelection, onOpenNode };
}

describe("TrafficCanvas highlight", () => {
	it("clears on a click on empty space", () => {
		const { onClearSelection } = setup("tool:Bash");
		fireEvent.click(screen.getByRole("img"));
		expect(onClearSelection).toHaveBeenCalledTimes(1);
	});

	it("does not clear when a node or connection is clicked", () => {
		const { onClearSelection, onSelectNode, onSelectEdge } = setup("tool:Bash");
		fireEvent.click(screen.getByRole("button", { name: "Bash" }));
		fireEvent.click(screen.getByRole("button", { name: "Ryans-MacBook-Pro → Bash" }));
		expect(onSelectNode).toHaveBeenCalledWith("tool:Bash");
		expect(onSelectEdge).toHaveBeenCalledWith("computer:mac->tool:Bash");
		expect(onClearSelection).not.toHaveBeenCalled();
	});

	it("does nothing on empty space when nothing is highlighted", () => {
		const { onClearSelection } = setup(null);
		fireEvent.click(screen.getByRole("img"));
		expect(onClearSelection).not.toHaveBeenCalled();
	});

	it("clears on Esc", () => {
		const { onClearSelection } = setup("tool:Bash");
		fireEvent.keyDown(screen.getByRole("button", { name: "Bash" }), { key: "Escape" });
		expect(onClearSelection).toHaveBeenCalledTimes(1);
	});

	it("opens a node on double-click without toggling it again", () => {
		const { onSelectNode, onOpenNode } = setup(null);
		const node = screen.getByRole("button", { name: "Bash" });
		fireEvent.click(node, { detail: 1 });
		fireEvent.click(node, { detail: 2 });
		fireEvent.doubleClick(node);
		expect(onSelectNode).toHaveBeenCalledTimes(1);
		expect(onOpenNode).toHaveBeenCalledWith("tool:Bash");
	});
});
