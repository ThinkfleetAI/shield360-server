/** @jest-environment jsdom */
import { act, fireEvent, render, screen } from "@testing-library/react";
import ServiceMap from "@/components/(playground)/apm/service-map";
import { clampZoom, fitZoom, scrollAfterZoom, ZOOM_MAX, ZOOM_MIN } from "@/components/common/map-zoom";
import * as en from "@/constants/messages/en";

// SHIELD: APM — service map zoom and pan.

const map = {
	range: "1h",
	nodes: [
		{ id: "service:web", kind: "service", label: "web", agentKey: "aaaaaaaaaaaaaaaa", perSecond: 2, errorRate: 0, p95: 120 },
		{ id: "service:checkout", kind: "service", label: "checkout", agentKey: "bbbbbbbbbbbbbbbb", perSecond: 1, errorRate: 0.08, p95: 300 },
	],
	edges: [{ source: "service:web", target: "service:checkout", perSecond: 1, errorRate: 0.08, p95: 300 }],
};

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

beforeEach(() => {
	global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ data: map }) })) as unknown as typeof fetch;
	global.requestAnimationFrame = ((cb: FrameRequestCallback) => {
		cb(0);
		return 0;
	}) as typeof requestAnimationFrame;
});

describe("zoom maths", () => {
	it("keeps the zoom within bounds", () => {
		expect(clampZoom(0.01)).toBe(ZOOM_MIN);
		expect(clampZoom(99)).toBe(ZOOM_MAX);
		expect(clampZoom(1.234)).toBe(1.23);
	});

	it("fits a large map in the frame but never enlarges a small one", () => {
		expect(fitZoom(2000, 500, 1000, 500)).toBe(0.5);
		expect(fitZoom(400, 200, 1000, 500)).toBe(1);
		expect(fitZoom(0, 0, 1000, 500)).toBe(1);
	});

	it("keeps the point under the pointer still while zooming", () => {
		// The drawing point under the pointer is (scroll + pointer) / zoom, before and after.
		const { left, top } = scrollAfterZoom(100, 50, 200, 100, 1, 2);
		expect((left + 200) / 2).toBe((100 + 200) / 1);
		expect((top + 100) / 2).toBe((50 + 100) / 1);
	});
});

it("zooms the map with its buttons and resets to 100%", async () => {
	await act(async () => {
		render(<ServiceMap />);
	});
	const svg = screen.getByRole("group", { name: en.APM_MAP_TITLE });
	const width = Number(svg.getAttribute("width"));
	fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_IN }));
	expect(Number(svg.getAttribute("width"))).toBeGreaterThan(width);
	expect(screen.getByRole("button", { name: en.MAP_ZOOM_RESET }).textContent).toBe("125%");
	fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_RESET }));
	expect(Number(svg.getAttribute("width"))).toBe(width);
	fireEvent.click(screen.getByRole("button", { name: en.MAP_ZOOM_OUT }));
	expect(Number(svg.getAttribute("width"))).toBeLessThan(width);
});

it("zooms with the keyboard and Ctrl + wheel, and a plain wheel does not zoom", async () => {
	await act(async () => {
		render(<ServiceMap />);
	});
	const frame = screen.getByTestId("service-map-frame");
	const reset = () => screen.getByRole("button", { name: en.MAP_ZOOM_RESET }).textContent;
	fireEvent.keyDown(frame, { key: "+" });
	expect(reset()).toBe("125%");
	fireEvent.keyDown(frame, { key: "0" });
	expect(reset()).toBe("100%");
	await act(async () => {
		frame.dispatchEvent(new WheelEvent("wheel", { deltaY: 100, bubbles: true, cancelable: true }));
	});
	expect(reset()).toBe("100%");
	await act(async () => {
		frame.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, ctrlKey: true, bubbles: true, cancelable: true }));
	});
	expect(reset()).not.toBe("100%");
});

it("keeps the selection when a drag pans the map, and shows the key", async () => {
	await act(async () => {
		render(<ServiceMap />);
	});
	const checkout = screen.getByRole("button", { name: /^checkout,/ });
	fireEvent.click(checkout);
	expect(checkout.getAttribute("aria-pressed")).toBe("true");
	const frame = screen.getByTestId("service-map-frame");
	const svg = screen.getByRole("group", { name: en.APM_MAP_TITLE });
	fireEvent.pointerDown(frame, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
	fireEvent.pointerMove(frame, { clientX: 160, clientY: 120, pointerId: 1 });
	fireEvent.pointerUp(frame, { pointerId: 1 });
	fireEvent.click(svg);
	expect(checkout.getAttribute("aria-pressed")).toBe("true");
	fireEvent.click(svg);
	expect(checkout.getAttribute("aria-pressed")).toBe("false");
	expect(screen.getByTestId("service-map-legend").textContent).toContain(en.APM_MAP_LEGEND.bad);
});
