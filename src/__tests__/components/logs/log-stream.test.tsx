/** @jest-environment jsdom */
// SHIELD: log stream — the Logs list and the surrounding lines scroll as one
// stream: reaching an edge reads the next page from the line at that edge by
// cursor (fetch is mocked), the window's end is said, a failed page offers a
// retry, a record split over several rows is one entry that expands in place,
// and raw and table views both show the lines.
import { act, fireEvent, render, screen } from "@testing-library/react";
import LogStreamList, { LOG_STREAM_PAGE } from "@/components/(playground)/logs/log-stream-list";
import LogContext from "@/components/(playground)/logs/log-context";
import * as en from "@/constants/messages/en";
import { encodeLogCursor } from "@/lib/platform/logs/stream";

jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));

const ts = (sec: number) => `2026-11-08 12:${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}.000000000`;
const line = (n: number, over: Record<string, unknown> = {}) => ({
	rowId: String(n),
	Timestamp: ts(n),
	SeverityText: "INFO",
	SeverityNumber: 9,
	ServiceName: "base316-billing-api",
	Body: `line ${n}`,
	TraceId: "",
	SpanId: "",
	streamCursor: encodeLogCursor({ ts: ts(n), part: "all_1_1_0", row: n }),
	...over,
});

type Reply = { ok?: boolean; json: unknown };
function mockFetch(replies: Reply[]) {
	const fn = jest.fn(async () => {
		const next = replies.shift() ?? { json: { records: [], lines: [] } };
		return { ok: next.ok ?? true, json: async () => next.json };
	});
	global.fetch = fn as unknown as typeof fetch;
	return fn;
}

/** Gives the feed a size, as a browser would, and scrolls it. */
async function scrollFeed(scrollTop: number, { clientHeight = 400, scrollHeight = 4000 } = {}) {
	const feed = screen.getByRole("feed");
	Object.defineProperty(feed, "clientHeight", { configurable: true, value: clientHeight });
	Object.defineProperty(feed, "scrollHeight", { configurable: true, value: scrollHeight });
	feed.scrollTop = scrollTop;
	await act(async () => {
		fireEvent.scroll(feed);
	});
}

const timeLimit = { type: "CUSTOM", start: "2026-11-08T00:00:00.000Z", end: "2026-11-09T00:00:00.000Z" };

describe("the Logs list", () => {
	const filter = { timeLimit, selectedConfig: {}, filterReady: true, offset: 40, limit: 25, environment: "production" };
	const newestFirst = (from: number, count: number) => Array.from({ length: count }, (_, i) => line(from - i));

	it("reads older lines from the oldest line held when scrolled to the bottom, then says the range ended", async () => {
		const fetch = mockFetch([{ json: { records: newestFirst(500, LOG_STREAM_PAGE) } }, { json: { records: newestFirst(400, 3) } }]);
		const onOpen = jest.fn();
		await act(async () => {
			render(<LogStreamList listUrl="/api/telemetry/logs" filter={filter} onOpen={onOpen} />);
		});
		const first = JSON.parse(((fetch.mock.calls[0] as unknown[])[1] as { body: string }).body);
		// Paging and sorting are the stream's own: newest first, no offset carried over.
		expect(first).toMatchObject({ offset: 0, limit: LOG_STREAM_PAGE, sorting: { type: "Timestamp", direction: "desc" }, environment: "production" });
		expect(first).not.toHaveProperty("cursor");
		// Newest at the top.
		expect(screen.getAllByRole("article")[0].textContent).toContain("line 500");
		fireEvent.click(screen.getByText("line 500"));
		expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ rowId: "500" }));

		await scrollFeed(3600);
		expect(fetch).toHaveBeenCalledTimes(2);
		const next = JSON.parse(((fetch.mock.calls[1] as unknown[])[1] as { body: string }).body);
		expect(next).toMatchObject({ cursor: line(401).streamCursor, direction: "older", limit: LOG_STREAM_PAGE });
		expect(next).not.toHaveProperty("offset");
		expect(screen.getByText(en.LOG_STREAM_END_OLDER)).toBeTruthy();

		// Further scrolling asks for nothing more.
		await scrollFeed(3600);
		expect(fetch).toHaveBeenCalledTimes(2);
		// Only the lines near the view are rendered.
		expect(screen.queryByText("line 500")).toBeNull();
		expect(screen.getByText("line 398")).toBeTruthy();
	});

	it("offers a retry when a page fails, and keeps the lines it has", async () => {
		const fetch = mockFetch([{ json: { records: newestFirst(500, LOG_STREAM_PAGE) } }, { ok: false, json: { err: "boom" } }, { json: { records: newestFirst(400, 1) } }]);
		await act(async () => {
			render(<LogStreamList listUrl="/api/telemetry/logs" filter={filter} onOpen={jest.fn()} />);
		});
		await scrollFeed(3600);
		expect(screen.getByText(en.LOG_STREAM_OLDER_FAILED)).toBeTruthy();
		expect(screen.getByText("line 401")).toBeTruthy();
		await act(async () => {
			fireEvent.click(screen.getByText(en.LOG_STREAM_RETRY));
		});
		expect(fetch).toHaveBeenCalledTimes(3);
		expect(screen.queryByText(en.LOG_STREAM_OLDER_FAILED)).toBeNull();
	});

	it("covers loading, empty and error with retry", async () => {
		let resolve: (v: unknown) => void = () => undefined;
		global.fetch = jest.fn(() => new Promise((r) => (resolve = r))) as unknown as typeof global.fetch;
		render(<LogStreamList listUrl="/api/telemetry/logs" filter={filter} onOpen={jest.fn()} emptyText={<p>nothing here</p>} />);
		expect(screen.getByText(en.LOG_STREAM_LOADING)).toBeTruthy();
		await act(async () => resolve({ ok: true, json: async () => ({ records: [] }) }));
		expect(screen.getByText("nothing here")).toBeTruthy();

		const fetch = mockFetch([{ ok: false, json: { err: "ClickHouse is down" } }, { json: { records: [line(1)] } }]);
		const { unmount } = await act(async () => render(<LogStreamList listUrl="/api/telemetry/logs" filter={{ ...filter, selectedConfig: { search: "x" } }} onOpen={jest.fn()} />));
		expect(screen.getAllByRole("alert").some((a) => a.textContent?.includes("ClickHouse is down"))).toBe(true);
		await act(async () => {
			fireEvent.click(screen.getByText(en.LOG_STREAM_RETRY));
		});
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(screen.getByText("line 1")).toBeTruthy();
		unmount();
	});

	it("shows a record split over several rows as one entry that expands in place, in raw and table views", async () => {
		const at = "2026-11-08 12:00:00.123000000";
		// Newest first, as the list reads them.
		const split = [
			line(5, { Timestamp: at, Body: "  durationMs: 0 }" }),
			line(4, { Timestamp: at, Body: "  path: '/'," }),
			line(3, { Timestamp: at, Body: "  status: 200," }),
			line(2, { Timestamp: at, Body: "  method: 'GET'," }),
			line(1, { Timestamp: at, Body: "request { requestId: '***'," }),
		];
		mockFetch([{ json: { records: split } }]);
		await act(async () => {
			render(<LogStreamList listUrl="/api/telemetry/logs" filter={filter} onOpen={jest.fn()} />);
		});
		expect(screen.getAllByRole("article")).toHaveLength(1);
		const toggle = screen.getByRole("button", { name: en.LOG_STREAM_EXPAND(4) });
		expect(toggle.getAttribute("aria-expanded")).toBe("false");
		fireEvent.click(toggle);
		expect(screen.getByRole("button", { name: en.LOG_STREAM_COLLAPSE }).getAttribute("aria-expanded")).toBe("true");
		expect(screen.getByRole("article").textContent).toContain("request { requestId: '***',\n  method: 'GET',\n  status: 200,\n  path: '/',\n  durationMs: 0 }");

		expect(screen.getByRole("button", { name: en.LOG_STREAM_VIEW_RAW }).getAttribute("aria-pressed")).toBe("true");
		fireEvent.click(screen.getByRole("button", { name: en.LOG_STREAM_VIEW_TABLE }));
		expect(screen.getByText(en.LOG_STREAM_COL_MESSAGE)).toBeTruthy();
		expect(screen.getAllByRole("article")).toHaveLength(1);
	});
});

describe("the surrounding lines", () => {
	const record = { Timestamp: ts(100), ServiceName: "base316-billing-api", ResourceAttributes: {} };
	// Twenty lines before this one and twenty after: neither side is known to end.
	const around = Array.from({ length: 41 }, (_, i) => line(80 + i));

	it("reads older lines scrolling up and newer lines scrolling down, from the lines at each edge", async () => {
		const fetch = mockFetch([
			{ json: { lines: around } },
			{ json: { lines: [line(78), line(79)] } },
			{ json: { lines: [line(121)] } },
		]);
		await act(async () => {
			render(<LogContext rowId="100" record={record} />);
		});
		expect(screen.getByText("line 100").closest("article")?.getAttribute("aria-current")).toBe("true");

		await scrollFeed(0);
		const older = new URL(String((fetch.mock.calls[1] as unknown[])[0]), "http://x").searchParams;
		expect(older.get("dir")).toBe("older");
		expect(older.get("cur")).toBe(line(80).streamCursor);
		expect(older.get("ts")).toBe(ts(100));
		// Older lines go above, oldest first.
		const bodies = () => screen.getAllByRole("article").map((a) => a.textContent);
		expect(bodies()[0]).toContain("line 78");
		expect(screen.getByText(en.LOG_CONTEXT_END_OLDER)).toBeTruthy();

		await scrollFeed(3600);
		const newer = new URL(String((fetch.mock.calls[2] as unknown[])[0]), "http://x").searchParams;
		expect(newer.get("dir")).toBe("newer");
		expect(newer.get("cur")).toBe(line(120).streamCursor);
		expect(screen.getByText(en.LOG_CONTEXT_END_NEWER)).toBeTruthy();
	});
});
