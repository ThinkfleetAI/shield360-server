/** @jest-environment jsdom */
// SHIELD: query dashboards — each panel loads on its own: a viewer who does
// not hold a panel's source sees that panel as "Not in your plan" (402) or
// "No access" (403), the other panels still render, panels load at most two at
// a time, and a 429 is retried before it is shown as a friendly retry.

import { act, render, screen, waitFor } from "@testing-library/react";
import { PanelBody } from "@/components/(playground)/query-dashboards/panel-card";
import { usePanelData } from "@/components/(playground)/query-dashboards/use-panel-data";
import { DEFAULT_OPTIONS, type Panel } from "@/lib/query-dashboards/definition";
import { createRequestQueue, panelStateOf, retryDelayMs, type RequestQueue } from "@/lib/query-dashboards/loading";

jest.mock("recharts", () => {
	const Box = ({ children }: { children?: unknown }) => <div>{children as never}</div>;
	return new Proxy({}, { get: () => Box });
});

const panel = (id: string, expr: string): Panel => ({
	id,
	title: id,
	description: "",
	type: "query",
	viz: "stat",
	query: { queries: [{ name: "A", type: "promql", expr }], formulas: [] },
	options: { ...DEFAULT_OPTIONS, decimals: 0 },
	timeOverride: null,
	grid: { x: 0, y: 0, w: 6, h: 9 },
});

function Slot({ p, queue }: { p: Panel; queue: RequestQueue }) {
	const { state, retry } = usePanelData({ query: p.query, range: "1h", variables: [], selection: {}, options: {}, refreshKey: 0, queue });
	return (
		<section aria-label={p.title}>
			<PanelBody panel={p} state={state} retry={retry} />
		</section>
	);
}

const answer = (status: number, body: unknown, headers: Record<string, string> = {}) => ({ status, ok: status < 300, json: async () => body, headers: { get: (k: string) => headers[k] ?? null } });

describe("a dashboard with panels the viewer cannot all read", () => {
	let inFlight = 0;
	let peak = 0;

	beforeEach(() => {
		inFlight = 0;
		peak = 0;
		(global as unknown as { fetch: unknown }).fetch = jest.fn(async (_url: string, init: { body: string }) => {
			inFlight++;
			peak = Math.max(peak, inFlight);
			await new Promise((r) => setTimeout(r, 5));
			inFlight--;
			const expr = JSON.parse(init.body).queries[0].expr as string;
			if (expr.includes("ai_usage_cost_usd_total")) return answer(402, { err: "Your plan does not include Finance.", code: "source_refused" });
			if (expr.includes("spans_total")) return answer(403, { err: "Your role cannot read spans_total.", code: "source_refused" });
			return answer(200, { data: { times: [1, 2], step: 60000, results: [{ name: "A", kind: "query", expr, series: [{ labels: {}, values: [3, 42] }] }] } });
		});
	});

	it("shows the refused panels as such and renders the others", async () => {
		const queue = createRequestQueue();
		render(
			<>
				<Slot queue={queue} p={panel("waf", "sum(increase(edge_events_total[5m]))")} />
				<Slot queue={queue} p={panel("cost", "sum(increase(ai_usage_cost_usd_total[1h]))")} />
				<Slot queue={queue} p={panel("latency", "sum(rate(spans_total[5m]))")} />
				<Slot queue={queue} p={panel("rasp", "sum(increase(rasp_events_total[5m]))")} />
			</>
		);
		await waitFor(() => expect(screen.getByRole("region", { name: "rasp" }).textContent).toContain("42"));
		expect(screen.getByRole("region", { name: "waf" }).textContent).toContain("42");
		expect(screen.getByRole("region", { name: "cost" }).textContent).toContain("Not in your plan");
		expect(screen.getByRole("region", { name: "cost" }).textContent).toContain("Your plan does not include Finance.");
		expect(screen.getByRole("region", { name: "latency" }).textContent).toContain("No access");
		expect(peak).toBeLessThanOrEqual(2);
	});

	it("retries a 429, then offers a retry when it persists", async () => {
		jest.useFakeTimers();
		(global as unknown as { fetch: jest.Mock }).fetch = jest.fn(async () => answer(429, { err: "Too many queries.", code: "rate_limited" }, { "Retry-After": "1" }));
		render(<Slot queue={createRequestQueue()} p={panel("busy", "sum(increase(rasp_events_total[5m]))")} />);
		for (let i = 0; i < 5; i++) {
			await act(async () => {
				await jest.advanceTimersByTimeAsync(1500);
			});
		}
		jest.useRealTimers();
		await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Too many queries right now"));
		expect((global as unknown as { fetch: jest.Mock }).fetch).toHaveBeenCalledTimes(3);
		expect(screen.getByRole("button", { name: /try again/i })).toBeTruthy();
	});
});

describe("loading rules", () => {
	it("maps the engine's answers to panel states", () => {
		expect(panelStateOf(402, { err: "plan" }, "x")).toEqual({ status: "not_in_plan", message: "plan" });
		expect(panelStateOf(403, {}, "fallback")).toEqual({ status: "no_access", message: "fallback" });
		expect(panelStateOf(429, { err: "slow" }, "x").status).toBe("rate_limited");
		expect(panelStateOf(400, { err: "bad", ref: "B" }, "x")).toEqual({ status: "error", message: "bad", ref: "B" });
		expect(panelStateOf(200, { data: { times: [], step: 1, results: [] } }, "x").status).toBe("ready");
	});

	it("waits as Retry-After says (capped), else backs off", () => {
		expect(retryDelayMs(0, "3")).toBe(3000);
		expect(retryDelayMs(0, "999")).toBe(30_000);
		expect(retryDelayMs(0, null)).toBe(2000);
		expect(retryDelayMs(2, null)).toBe(8000);
	});

	it("runs at most two requests at a time, in order", async () => {
		const queue = createRequestQueue(2);
		const order: number[] = [];
		let running = 0;
		let peak = 0;
		await Promise.all(
			[1, 2, 3, 4, 5].map((n) =>
				queue.run(async () => {
					running++;
					peak = Math.max(peak, running);
					order.push(n);
					await new Promise((r) => setTimeout(r, 2));
					running--;
				})
			)
		);
		expect(peak).toBe(2);
		expect(order).toEqual([1, 2, 3, 4, 5]);
	});
});
