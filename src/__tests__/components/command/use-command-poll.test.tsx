/** @jest-environment jsdom */
import { act, renderHook, waitFor } from "@testing-library/react";
import { useCommandPoll } from "@/components/(playground)/command/use-command-poll";
import { COMMAND_POLL_MS } from "@/lib/command/view";

// SHIELD: Command — the poll behind each part of the command view: one loop
// only (returning to the tab mid-request starts no second one), and data
// never outlives the scope (project, window) it was asked for.

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

type Reply = { status: number; body: unknown };
const reply = (r: Reply) => ({ status: r.status, ok: r.status >= 200 && r.status < 300, json: async () => r.body });

let pending: ((r: Reply) => void)[] = [];
const fetchMock = jest.fn(() => new Promise((resolve) => pending.push((r: Reply) => resolve(reply(r)))));

const setVisibility = (state: "visible" | "hidden") => {
	Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
	document.dispatchEvent(new Event("visibilitychange"));
};

const flush = async () => {
	await act(async () => {
		for (let i = 0; i < 5; i++) await Promise.resolve();
	});
};

beforeEach(() => {
	jest.clearAllMocks();
	pending = [];
	(global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
	Object.defineProperty(document, "visibilityState", { configurable: true, get: () => "visible" });
});

afterEach(() => jest.useRealTimers());

describe("useCommandPoll", () => {
	it("starts no second request when the tab comes back while one is in flight", async () => {
		jest.useFakeTimers();
		renderHook(() => useCommandPoll<{ n: number }>("/api/command/overview?window=24h", "org-1"));
		expect(fetchMock).toHaveBeenCalledTimes(1);
		act(() => {
			setVisibility("hidden");
			setVisibility("visible");
		});
		expect(fetchMock).toHaveBeenCalledTimes(1);
		await act(async () => pending[0]({ status: 200, body: { data: { n: 1 } } }));
		await flush();
		// One loop: one more request per poll interval, not two.
		await act(async () => {
			jest.advanceTimersByTime(COMMAND_POLL_MS + 10);
		});
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await act(async () => pending[1]({ status: 200, body: { data: { n: 2 } } }));
		await flush();
		await act(async () => {
			jest.advanceTimersByTime(COMMAND_POLL_MS + 10);
		});
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("restarts the wait when the tab comes back between polls, keeping one timer", async () => {
		jest.useFakeTimers();
		renderHook(() => useCommandPoll<{ n: number }>("/api/command/overview?window=24h", "org-1"));
		await act(async () => pending[0]({ status: 200, body: { data: { n: 1 } } }));
		await flush();
		act(() => setVisibility("visible"));
		expect(fetchMock).toHaveBeenCalledTimes(2);
		await act(async () => pending[1]({ status: 200, body: { data: { n: 2 } } }));
		await flush();
		await act(async () => {
			jest.advanceTimersByTime(COMMAND_POLL_MS + 10);
		});
		expect(fetchMock).toHaveBeenCalledTimes(3);
	});

	it("drops the previous scope's data when the scope changes, so a failure shows no old rows", async () => {
		const { result, rerender } = renderHook(({ url }) => useCommandPoll<{ n: number }>(url, "org-1"), {
			initialProps: { url: "/api/command/overview?window=24h" },
		});
		await act(async () => pending[0]({ status: 200, body: { data: { n: 1 } } }));
		await waitFor(() => expect(result.current.status).toBe("ready"));
		expect(result.current.data).toEqual({ n: 1 });

		rerender({ url: "/api/command/overview?window=24h&project=p2" });
		expect(result.current.data).toBeNull();
		expect(result.current.status).toBe("loading");
		await act(async () => pending[1]({ status: 500, body: { err: "failed" } }));
		await waitFor(() => expect(result.current.status).toBe("error"));
		expect(result.current.data).toBeNull();
	});

	it("ignores a response for an earlier scope that arrives after the new one", async () => {
		const { result, rerender } = renderHook(({ url }) => useCommandPoll<{ n: number }>(url, "org-1"), {
			initialProps: { url: "/api/command/overview?window=24h" },
		});
		rerender({ url: "/api/command/overview?window=1h" });
		await act(async () => pending[1]({ status: 200, body: { data: { n: 2 } } }));
		await act(async () => pending[0]({ status: 200, body: { data: { n: 1 } } }));
		await waitFor(() => expect(result.current.status).toBe("ready"));
		expect(result.current.data).toEqual({ n: 2 });
	});
});
