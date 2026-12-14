/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import RuntimeEvents from "@/components/(playground)/detections/runtime-events";
import { mergeLive } from "@/components/(playground)/detections/edge-live";
import { toEdgeLiveRow } from "@/lib/security/edge-instances/shared";

// SHIELD: Shield360 Edge → Instances and Live.

const mockReplace = jest.fn();
let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({ useRouter: () => ({ replace: mockReplace, push: jest.fn() }), usePathname: () => "/detections/runtime", useSearchParams: () => mockSearch }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a> }));
jest.mock("recharts", () => {
	const Pass = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Pass, BarChart: Pass, Bar: () => null, CartesianGrid: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null };
});
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector({ project: { current: { id: "p1" } } }) }));

const now = new Date().toISOString().replace("T", " ").replace("Z", "");
const INSTANCES = [
	{ name: "edge-prod", version: "1.0.4", pod: "shield360-edge-abc", namespace: "shield360-edge", environment: "prod", firstSeen: now, lastSeen: now, requests: 900, answered: 12, errors5xx: 2, p95Ms: 120, routes: ["shop", "web"], enrolled: null },
];
const live = (id: string) => ({ ...toEdgeLiveRow({}), time: now, traceId: `t${id}`, spanId: id, instance: "edge-prod", method: "GET", host: "app.shop.ai", path: "/api", status: 200, durationMs: 12, upstreamMs: 10, route: "shop", findings: id === "b" ? ["waf.matched"] : [] });

let liveReplies: unknown[][] = [];
const urls: string[] = [];
beforeEach(() => {
	urls.length = 0;
	mockReplace.mockReset();
	mockSearch = new URLSearchParams({ source: "waf", view: "instances" });
	liveReplies = [[live("a")], [live("b"), live("a")], []];
	global.fetch = jest.fn(async (url: string) => {
		urls.push(url);
		const data = url.includes("edge-instances") ? INSTANCES : url.includes("edge-live") ? liveReplies.shift() ?? [] : null;
		return { ok: Boolean(data), status: data ? 200 : 500, json: async () => ({ data }) } as Response;
	}) as unknown as typeof fetch;
});
afterEach(() => jest.useRealTimers());

describe("Edge instances", () => {
	it("lists instances with their state, and opens one to its live requests, events, traffic and logs", async () => {
		render(<RuntimeEvents />);
		expect(await screen.findAllByTestId("edge-instance-row")).toHaveLength(1);
		expect(urls.every((u) => u.startsWith("/api/app-security/edge-instances?"))).toBe(true);
		const row = screen.getByTestId("edge-instance-row");
		expect(within(row).getByText("Live")).toBeTruthy();
		expect(within(row).getByText("Not enrolled")).toBeTruthy();
		fireEvent.click(within(row).getByRole("button", { name: "edge-prod" }));
		const panel = await screen.findByTestId("edge-instance-panel");
		expect(within(panel).getByText("shield360-edge-abc")).toBeTruthy();
		expect(within(panel).getByRole("link", { name: "Its logs" }).getAttribute("href")).toBe("/security/logs?services=shield360-edge&q=edge-prod");
		expect(within(panel).getByRole("link", { name: "Enroll an instance" }).getAttribute("href")).toBe("/security/waf/edge");
		fireEvent.click(within(panel).getByRole("button", { name: "Watch live requests" }));
		expect(await screen.findByTestId("edge-live")).toBeTruthy();
		expect(mockReplace).toHaveBeenLastCalledWith("/detections/runtime?source=waf&view=live&instance=edge-prod");
		await waitFor(() => expect(urls.some((u) => u.includes("edge-live") && u.includes("instance=edge-prod"))).toBe(true));
	});
});

describe("Edge live requests", () => {
	it("polls, adds new requests on top without repeats, and pauses", async () => {
		jest.useFakeTimers();
		mockSearch = new URLSearchParams({ source: "waf", view: "live" });
		render(<RuntimeEvents />);
		await act(async () => {
			await Promise.resolve();
		});
		expect(await screen.findAllByTestId("edge-live-row")).toHaveLength(1);
		expect(urls.filter((u) => u.includes("edge-live"))[0]).not.toContain("since=");
		await act(async () => {
			jest.advanceTimersByTime(5000);
		});
		await waitFor(() => expect(screen.getAllByTestId("edge-live-row")).toHaveLength(2));
		expect(urls.filter((u) => u.includes("edge-live"))[1]).toContain("since=");
		expect(screen.getByText("WAF match")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Pause" }));
		const before = urls.length;
		await act(async () => {
			jest.advanceTimersByTime(15000);
		});
		expect(urls.length).toBe(before);
		expect(screen.getByText("Paused")).toBeTruthy();
	});

	it("keeps the newest first without repeats", () => {
		const merged = mergeLive([live("c"), live("b")], [live("b"), live("a")]);
		expect(merged.map((r) => r.spanId)).toEqual(["c", "b", "a"]);
	});
});
