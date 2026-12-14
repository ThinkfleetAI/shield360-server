/**
 * @jest-environment jsdom
 *
 * SHIELD: map zoom on the live views — the live connection graph (live map,
 * actor view) and the live traffic map. The person's zoom and pan survive a
 * data refresh; only "fit" changes them. A drag is never a click. Buttons,
 * keys, Ctrl + wheel and a two-finger pinch zoom.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as en from "@/constants/messages/en";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/store", () => ({ useRootStore: () => ({ id: "p1", name: "Prod" }) }));
jest.mock("@/selectors/project", () => ({ getCurrentProject: "project" }));
jest.mock("@/selectors/database-config", () => ({ getDatabaseConfigList: "configs" }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), useSearchParams: () => new URLSearchParams(), usePathname: () => "/security/live" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import ConnectionGraph from "@/components/(playground)/security/live/connection-graph";
import LiveConnectionMap from "@/components/(playground)/security/live/live-connection-map";
import TrafficCanvas, { type TrafficCanvasEdge, type TrafficCanvasNode } from "@/components/(playground)/traffic/traffic-canvas";
import { nodeLabel, edgeLabel } from "@/components/(playground)/security/live/labels";
import { composeLiveMap, ZERO_COUNTS, type LiveMapRaw, type LiveMapView } from "@/lib/security/live/shared";
import type { Point } from "@/lib/platform/traffic/layout";

// jsdom has no PointerEvent: a MouseEvent carries the same coordinates.
if (typeof window.PointerEvent === "undefined") {
	class PointerEventPolyfill extends MouseEvent {
		pointerId: number;
		constructor(type: string, init: PointerEventInit = {}) {
			super(type, init);
			this.pointerId = init.pointerId ?? 0;
		}
	}
	(window as any).PointerEvent = PointerEventPolyfill;
}

const AT = new Date().toISOString();
const ALL = { agents: true, contain: true, act: true, cases: true, clientIps: false };
const edgeRow = (network: string) => ({ network, country: "NL", kind: "scanner", instance: "edge-1", app: "payments-api", route: "/pay", counts: { ...ZERO_COUNTS, requests: 120, attacks: 3 } });
const raw = (networks: string[]): LiveMapRaw => ({
	at: AT,
	windowMs: 300_000,
	edge: networks.map(edgeRow),
	rasp: [{ app: "payments-api", route: "/pay", attack: "sql_injection", dest: "", blocked: 312, monitored: 0 }],
	agents: [],
	active: [],
	killed: [],
	setup: { edge: true, rasp: true, gateway: false },
});
const view = (networks: string[] = ["203.0.113.0/24"]): LiveMapView =>
	composeLiveMap({ raw: raw(networks), filters: { group: "network", app: null, actor: null, threatsOnly: false }, access: ALL, cachedSeconds: 8 });

const zoomText = () => screen.getByRole("button", { name: en.MAP_ZOOM_RESET }).textContent;

beforeEach(() => {
	global.requestAnimationFrame = ((cb: FrameRequestCallback) => {
		cb(0);
		return 0;
	}) as typeof requestAnimationFrame;
});

describe("connection graph zoom", () => {
	const graph = (v: LiveMapView, onSelect = jest.fn()) => (
		<ConnectionGraph nodes={v.nodes} edges={v.edges} selected={null} onSelect={onSelect} labelOf={(n) => nodeLabel(n, 300)} edgeLabel={(e, a, b) => edgeLabel(e, a, b)} ariaLabel="graph" />
	);

	it("keeps the zoom and scroll across a data update, and only fit changes them", () => {
		const { rerender } = render(graph(view()));
		const frame = screen.getByTestId("connection-graph-frame");
		const svg = screen.getByRole("group", { name: "graph" });
		const width = Number(svg.getAttribute("width"));
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_IN }));
		expect(zoomText()).toBe("125%");
		frame.scrollLeft = 40;
		rerender(graph(view(["203.0.113.0/24", "198.51.100.0/24", "192.0.2.0/24"])));
		expect(screen.getByTestId("connection-graph-frame")).toBe(frame);
		expect(zoomText()).toBe("125%");
		expect(Number(screen.getByRole("group", { name: "graph" }).getAttribute("width"))).toBe(Math.round(width * 1.25));
		expect(frame.scrollLeft).toBe(40);
		// The frame has no size in jsdom, so fit falls back to 100%.
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_FIT }));
		expect(zoomText()).toBe("100%");
	});

	it("zooms with the buttons, the keys and Ctrl + wheel; a plain wheel does not zoom", async () => {
		render(graph(view()));
		const frame = screen.getByTestId("connection-graph-frame");
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_OUT }));
		expect(zoomText()).toBe("80%");
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_RESET }));
		expect(zoomText()).toBe("100%");
		fireEvent.keyDown(frame, { key: "+" });
		expect(zoomText()).toBe("125%");
		fireEvent.keyDown(frame, { key: "-" });
		expect(zoomText()).toBe("100%");
		fireEvent.keyDown(frame, { key: "=" });
		fireEvent.keyDown(frame, { key: "0" });
		expect(zoomText()).toBe("100%");
		await act(async () => {
			frame.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
		});
		expect(zoomText()).toBe("100%");
		await act(async () => {
			frame.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
		});
		expect(zoomText()).not.toBe("100%");
	});

	it("leaves a node's own keys alone: + on a node does not zoom", () => {
		const v = view();
		render(graph(v));
		const client = v.nodes.find((n) => n.kind === "client")!;
		fireEvent.keyDown(screen.getByRole("button", { name: nodeLabel(client, 300).aria }), { key: "+" });
		expect(zoomText()).toBe("100%");
	});

	it("tells a click on a node from a drag that starts on it", () => {
		const v = view();
		const onSelect = jest.fn();
		render(graph(v, onSelect));
		const client = v.nodes.find((n) => n.kind === "client")!;
		const node = screen.getByRole("button", { name: nodeLabel(client, 300).aria });
		const frame = screen.getByTestId("connection-graph-frame");
		fireEvent.pointerDown(node, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
		fireEvent.pointerMove(frame, { clientX: 160, clientY: 130, pointerId: 1 });
		fireEvent.pointerUp(frame, { pointerId: 1 });
		fireEvent.click(node);
		expect(onSelect).not.toHaveBeenCalled();
		// A press that does not move is a click.
		fireEvent.pointerDown(node, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
		fireEvent.pointerMove(frame, { clientX: 101, clientY: 101, pointerId: 1 });
		fireEvent.pointerUp(frame, { pointerId: 1 });
		fireEvent.click(node);
		expect(onSelect).toHaveBeenCalledWith({ type: "node", id: client.id });
	});

	it("zooms with a two-finger pinch on touch, and the lift is not a click", () => {
		const onSelect = jest.fn();
		render(graph(view(), onSelect));
		const frame = screen.getByTestId("connection-graph-frame");
		fireEvent.pointerDown(frame, { button: 0, clientX: 100, clientY: 100, pointerId: 1, pointerType: "touch" });
		fireEvent.pointerDown(frame, { button: 0, clientX: 200, clientY: 100, pointerId: 2, pointerType: "touch" });
		fireEvent.pointerMove(frame, { clientX: 300, clientY: 100, pointerId: 2, pointerType: "touch" });
		expect(zoomText()).toBe("200%");
		fireEvent.pointerUp(frame, { pointerId: 2 });
		fireEvent.pointerUp(frame, { pointerId: 1 });
		fireEvent.click(screen.getByRole("group", { name: "graph" }));
		expect(onSelect).not.toHaveBeenCalled();
	});
});

describe("live connection map zoom", () => {
	it("keeps the person's zoom when the map refreshes with new nodes", async () => {
		let answer = view();
		global.fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: answer }) }) as Response) as unknown as typeof fetch;
		render(<LiveConnectionMap />);
		await waitFor(() => expect(screen.getByTestId("connection-graph-frame")).toBeTruthy());
		const frame = screen.getByTestId("connection-graph-frame");
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_IN }));
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_IN }));
		expect(zoomText()).toBe("156%");
		answer = view(["203.0.113.0/24", "198.51.100.0/24"]);
		const calls = (global.fetch as jest.Mock).mock.calls.length;
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: en.SLV_REFRESH }));
		});
		await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.length).toBeGreaterThan(calls));
		await waitFor(() => expect(screen.getAllByRole("button", { name: /198\.51\.100/ }).length).toBeGreaterThan(0));
		expect(screen.getByTestId("connection-graph-frame")).toBe(frame);
		expect(zoomText()).toBe("156%");
	});
});

describe("traffic map zoom", () => {
	const nodes: TrafficCanvasNode[] = [
		{ id: "computer:mac", kind: "agent", label: "mac", title: "mac", calls: 54, errors: 0 },
		{ id: "tool:Bash", kind: "tool", label: "Bash", title: "Bash", calls: 42, errors: 0 },
	];
	const edges: TrafficCanvasEdge[] = [{ id: "computer:mac->tool:Bash", from: "computer:mac", to: "tool:Bash", kind: "tool", calls: 42, errors: 0, title: "mac → Bash" }];
	const at = (extra = 0) =>
		new Map<string, Point>([
			["computer:mac", { x: 0, y: 0, angle: 0 }],
			["tool:Bash", { x: 120 + extra, y: 0, angle: 0 }],
		]);
	const canvas = (positions: Map<string, Point>, props: Partial<Parameters<typeof TrafficCanvas>[0]> = {}) => (
		<TrafficCanvas nodes={nodes} edges={edges} positions={positions} {...props} />
	);
	const group = () => screen.getByRole("img").querySelector("g")!;

	it("holds the view through a refresh once zoomed, and fit follows the layout again", () => {
		const { rerender } = render(canvas(at()));
		const svg = screen.getByRole("img");
		const box = svg.getAttribute("viewBox");
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_IN }));
		expect(zoomText()).toBe("125%");
		const transform = group().getAttribute("transform");
		rerender(canvas(at(400)));
		expect(svg.getAttribute("viewBox")).toBe(box);
		expect(group().getAttribute("transform")).toBe(transform);
		expect(zoomText()).toBe("125%");
		fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_FIT }));
		expect(svg.getAttribute("viewBox")).not.toBe(box);
		expect(group().getAttribute("transform")).toBe("translate(0 0) scale(1)");
	});

	it("follows the layout while nobody has zoomed", () => {
		const { rerender } = render(canvas(at()));
		const box = screen.getByRole("img").getAttribute("viewBox");
		rerender(canvas(at(400)));
		expect(screen.getByRole("img").getAttribute("viewBox")).not.toBe(box);
	});

	it("zooms and pans with the keys on the focused map, and Ctrl + wheel zooms", async () => {
		render(canvas(at()));
		const frame = screen.getByTestId("traffic-canvas-frame");
		fireEvent.keyDown(frame, { key: "+" });
		expect(zoomText()).toBe("125%");
		fireEvent.keyDown(frame, { key: "0" });
		expect(zoomText()).toBe("100%");
		const before = group().getAttribute("transform");
		fireEvent.keyDown(frame, { key: "ArrowRight" });
		expect(group().getAttribute("transform")).not.toBe(before);
		const svg = screen.getByRole("img");
		await act(async () => {
			svg.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
		});
		expect(zoomText()).toBe("100%");
		await act(async () => {
			svg.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
		});
		expect(zoomText()).not.toBe("100%");
	});

	it("a pan that ends on empty space does not clear the highlight; a click does", () => {
		const onClearSelection = jest.fn();
		render(canvas(at(), { selectedId: "tool:Bash", onClearSelection }));
		const svg = screen.getByRole("img");
		fireEvent.pointerDown(svg, { button: 0, clientX: 10, clientY: 10, pointerId: 1 });
		fireEvent.pointerMove(svg, { clientX: 80, clientY: 40, pointerId: 1 });
		fireEvent.pointerUp(svg, { pointerId: 1 });
		fireEvent.click(svg);
		expect(onClearSelection).not.toHaveBeenCalled();
		fireEvent.click(svg);
		expect(onClearSelection).toHaveBeenCalledTimes(1);
	});
});
