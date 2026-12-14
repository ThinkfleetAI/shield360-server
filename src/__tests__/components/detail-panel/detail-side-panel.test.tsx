/** @jest-environment jsdom */
// SHIELD: detail side panel — open and close, Esc, Up/Down between rows,
// the full-page link, and the reader's scroll position and focus put back.
import { useRef, useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react";
import DetailSidePanel from "@/components/(playground)/detail-panel/detail-side-panel";
import { logPanelTabs } from "@/components/(playground)/detail-panel/record-panels";
import * as en from "@/constants/messages/en";

const tabs = [
	{ id: "body", label: en.DETAIL_PANEL_TAB_BODY, content: <p>body text</p> },
	{ id: "attributes", label: en.DETAIL_PANEL_TAB_ATTRIBUTES, content: <p>attrs</p> },
];

function Harness({ rows = ["a", "b", "c"] }: { rows?: string[] }) {
	const [open, setOpen] = useState<number | null>(null);
	const listRef = useRef<HTMLDivElement>(null);
	return (
		<>
			<div ref={listRef} data-testid="list" style={{ overflow: "auto" }}>
				{rows.map((r, i) => (
					<button key={r} type="button" onClick={() => setOpen(i)}>
						row {r}
					</button>
				))}
			</div>
			<DetailSidePanel
				open={open !== null}
				title={open !== null ? `row ${rows[open]}` : ""}
				tabs={tabs}
				fullPageHref="/logs/1"
				onClose={() => setOpen(null)}
				onPrevious={open ? () => setOpen(open - 1) : null}
				onNext={open !== null && open < rows.length - 1 ? () => setOpen(open + 1) : null}
				position={open !== null ? { index: open, total: rows.length } : null}
				scrollContainerRef={listRef}
			/>
		</>
	);
}

beforeEach(() => {
	window.scrollTo = jest.fn();
	window.requestAnimationFrame = (cb: FrameRequestCallback) => {
		cb(0);
		return 1;
	};
	window.cancelAnimationFrame = jest.fn();
});

it("opens with tabs, a full-page link and its place in the list", () => {
	render(<Harness />);
	expect(screen.queryByRole("dialog")).toBeNull();
	fireEvent.click(screen.getByText("row b"));
	const panel = screen.getByRole("dialog", { name: en.DETAIL_PANEL_LABEL });
	expect(panel.getAttribute("aria-modal")).toBe("false");
	expect(screen.getByRole("tab", { name: en.DETAIL_PANEL_TAB_ATTRIBUTES })).toBeTruthy();
	expect(screen.getByRole("link", { name: new RegExp(en.DETAIL_PANEL_OPEN_FULL) }).getAttribute("href")).toBe("/logs/1");
	expect(screen.getByText(en.DETAIL_PANEL_POSITION(2, 3))).toBeTruthy();
});

it("closes on Esc and on the close button", () => {
	render(<Harness />);
	fireEvent.click(screen.getByText("row a"));
	fireEvent.keyDown(window, { key: "Escape" });
	expect(screen.queryByRole("dialog")).toBeNull();
	fireEvent.click(screen.getByText("row a"));
	fireEvent.click(screen.getByRole("button", { name: en.DETAIL_PANEL_CLOSE }));
	expect(screen.queryByRole("dialog")).toBeNull();
});

it("moves between rows with Up and Down, and stops at the ends", () => {
	render(<Harness />);
	fireEvent.click(screen.getByText("row a"));
	fireEvent.keyDown(window, { key: "ArrowDown" });
	expect(screen.getByRole("heading", { name: "row b" })).toBeTruthy();
	fireEvent.keyDown(window, { key: "ArrowDown" });
	fireEvent.keyDown(window, { key: "ArrowDown" });
	expect(screen.getByRole("heading", { name: "row c" })).toBeTruthy();
	fireEvent.keyDown(window, { key: "ArrowUp" });
	expect(screen.getByRole("heading", { name: "row b" })).toBeTruthy();
});

it("leaves keys alone while typing", () => {
	render(
		<>
			<Harness />
			<input aria-label="search" />
		</>
	);
	fireEvent.click(screen.getByText("row a"));
	fireEvent.keyDown(screen.getByLabelText("search"), { key: "Escape" });
	fireEvent.keyDown(screen.getByLabelText("search"), { key: "ArrowDown" });
	expect(screen.getByRole("heading", { name: "row a" })).toBeTruthy();
});

it("puts the scroll position and focus back on close", () => {
	render(<Harness />);
	const list = screen.getByTestId("list");
	list.scrollTop = 240;
	Object.defineProperty(window, "scrollY", { value: 900, configurable: true });
	const row = screen.getByText("row b");
	row.focus();
	fireEvent.click(row);
	// The page and list move while the panel is open.
	list.scrollTop = 0;
	screen.getByRole("button", { name: en.DETAIL_PANEL_NEXT }).focus();
	fireEvent.keyDown(window, { key: "Escape" });
	expect(list.scrollTop).toBe(240);
	expect(window.scrollTo).toHaveBeenCalledWith({ top: 900 });
	expect(document.activeElement).toBe(row);
});

it("builds the log tabs: message, attributes, trace context, resource", () => {
	const built = logPanelTabs({ Body: "boom", SeverityText: "ERROR", ServiceName: "api", LogAttributes: { "user.id": "u1" }, ResourceAttributes: { "host.name": "pod-1" } });
	expect(built.map((t) => t.label)).toEqual([en.DETAIL_PANEL_TAB_BODY, en.DETAIL_PANEL_TAB_ATTRIBUTES, en.DETAIL_PANEL_TAB_CONTEXT, en.DETAIL_PANEL_TAB_RESOURCE]);
	render(<>{built.map((t) => <div key={t.id}>{t.content}</div>)}</>);
	expect(screen.getByText("boom")).toBeTruthy();
	expect(screen.getByText("u1")).toBeTruthy();
	expect(screen.getByText("pod-1")).toBeTruthy();
	expect(screen.getByText(en.DETAIL_PANEL_NO_TRACE)).toBeTruthy();
});

// SHIELD: request correlation — a log line written during an Edge request links back to that request.
it("links a log line to the Edge request it was written in", () => {
	const rid = "3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6";
	const built = logPanelTabs({ Body: "served", Timestamp: "2026-11-20T12:00:00.000Z", ServiceName: "api", LogAttributes: { "shield360.edge.request_id": rid } }, (href) => href);
	render(<>{built.map((t) => <div key={t.id}>{t.content}</div>)}</>);
	const href = screen.getByTitle(en.LOGS_EDGE_REQUEST_OPEN).getAttribute("href") ?? "";
	expect(href.startsWith("/logs/traces?")).toBe(true);
	expect(new URLSearchParams(href.split("?")[1]).get("cf")).toBe(`SpanAttributes|shield360.edge.request_id|${rid}`);
});

it("does not link a log line whose request id is not id-shaped", () => {
	const built = logPanelTabs({ Body: "served", LogAttributes: { "shield360.edge.request_id": "<script>|x" } }, (href) => href);
	render(<>{built.map((t) => <div key={t.id}>{t.content}</div>)}</>);
	expect(screen.queryByTitle(en.LOGS_EDGE_REQUEST_OPEN)).toBeNull();
});

it("does not link a log line to a page its workspace does not own", () => {
	const built = logPanelTabs({ Body: "served", LogAttributes: { "shield360.edge.request_id": "3f2a9c0d1e4b5a6978c0d1e2f3a4b5c6" } }, () => null);
	render(<>{built.map((t) => <div key={t.id}>{t.content}</div>)}</>);
	expect(screen.queryByTitle(en.LOGS_EDGE_REQUEST_OPEN)).toBeNull();
});
