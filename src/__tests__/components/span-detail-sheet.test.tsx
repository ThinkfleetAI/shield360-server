/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen } from "@testing-library/react";
import SpanDetailSheet from "@/components/(playground)/observability/span-detail-sheet";

// The span detail in a resizable side sheet, shared by the telemetry list and the traffic map.

const push = jest.fn();
jest.mock("next/navigation", () => ({
	useRouter: () => ({ push, replace: jest.fn() }),
	useSearchParams: () => new URLSearchParams(),
	// SHIELD: workspace isolation — on Engineering's page; Security's copy hides Full screen (traffic-node-sheet.test.tsx).
	usePathname: () => "/telemetry/services",
}));
const viewProps = jest.fn();
jest.mock("@/components/(playground)/observability/trace-detail-page", () => ({
	TraceDetailView: (props: { spanId: string; extraActions?: React.ReactNode; onActiveSpanChange?: (id: string) => void }) => {
		viewProps(props);
		return (
			<div data-testid="view">
				<button type="button" onClick={() => props.onActiveSpanChange?.("child-span")}>
					child
				</button>
				{props.extraActions}
			</div>
		);
	},
}));

beforeEach(() => {
	push.mockReset();
	viewProps.mockReset();
});

describe("SpanDetailSheet", () => {
	it("is closed without a span", () => {
		render(<SpanDetailSheet spanId={null} onClose={jest.fn()} />);
		expect(screen.queryByTestId("view")).toBeNull();
	});

	it("keeps prev/next inside the caller's own list", () => {
		render(<SpanDetailSheet spanId="a" onClose={jest.fn()} navigationRows={[{ spanId: "a" }, { spanId: "b" }]} />);
		expect(viewProps).toHaveBeenLastCalledWith(
			expect.objectContaining({ spanId: "a", variant: "sheet", navigationOffset: 0, navigationTotal: 2 })
		);
	});

	it("passes a paged list's own offset and total through unchanged", () => {
		render(<SpanDetailSheet spanId="a" onClose={jest.fn()} navigationRows={[{ spanId: "a" }]} navigationOffset={25} navigationTotal={90} />);
		expect(viewProps).toHaveBeenLastCalledWith(expect.objectContaining({ navigationOffset: 25, navigationTotal: 90 }));
	});

	it("leaves the view to page the telemetry list when there is no list", () => {
		render(<SpanDetailSheet spanId="a" onClose={jest.fn()} navigationRows={[]} />);
		expect(viewProps).toHaveBeenLastCalledWith(expect.objectContaining({ navigationOffset: undefined, navigationTotal: undefined }));
	});

	it("goes full screen on the span picked last, and closes", () => {
		const onClose = jest.fn();
		const onActive = jest.fn();
		render(<SpanDetailSheet spanId="a" onClose={onClose} onActiveSpanChange={onActive} />);
		fireEvent.click(screen.getByText("child"));
		expect(onActive).toHaveBeenCalledWith("child-span");
		fireEvent.click(screen.getByText("Full screen"));
		expect(push).toHaveBeenCalledWith("/telemetry/traces/child-span");
		fireEvent.click(screen.getByRole("button", { name: "Close" }));
		expect(onClose).toHaveBeenCalled();
	});

	it("closes on Esc", () => {
		const onClose = jest.fn();
		render(<SpanDetailSheet spanId="a" onClose={onClose} />);
		fireEvent.keyDown(screen.getByTestId("view"), { key: "Escape" });
		expect(onClose).toHaveBeenCalled();
	});
});
