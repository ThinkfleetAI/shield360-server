/**
 * @jest-environment jsdom
 *
 * SHIELD: web analytics — the Web analytics tab: loading, forbidden, failed
 * with retry, disabled (no browser key) and empty setup states, labelled
 * figures, and the drill-down from a page to its sessions to a visitor's
 * timeline, and from an address to its Edge and RASP rows.
 */

const mockParams = { value: new URLSearchParams() };
const mockReplace = jest.fn((url: string) => {
	mockParams.value = new URLSearchParams(url.split("?")[1] || "");
});
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: mockReplace, push: jest.fn() }),
	useSearchParams: () => mockParams.value,
	usePathname: () => "/telemetry/web-analytics",
}));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre>{code}</pre> }));
jest.mock("recharts", () => {
	const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	// The trend chart's click hands back the day under the pointer, as Recharts does (activeLabel).
	const Chart = ({ children, data, onClick }: { children?: React.ReactNode; data?: { day: string }[]; onClick?: (state: { activeLabel?: string }) => void }) => (
		<div data-testid="trend-chart" onClick={() => onClick?.({ activeLabel: data?.[0]?.day })}>
			{children}
		</div>
	);
	return { ResponsiveContainer: Box, ComposedChart: Chart, Bar: () => null, Line: () => null, CartesianGrid: () => null, Tooltip: () => null, XAxis: () => null, YAxis: () => null };
});

import { fireEvent, render, screen } from "@testing-library/react";
import WebAnalyticsPage from "@/components/(playground)/web-analytics/web-analytics-page";
import getMessage from "@/constants/messages";
import type { WaOverview, WaPageDetail, WaTimeline, WaVisitors } from "@/lib/platform/web-analytics/shared";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | (() => Reply)> = {};
const VISITOR = "3f2b8c1e-9d4a-4f6b-8e2a-1c3d5e7f9a0b";

const OVERVIEW: WaOverview = {
	range: "7d",
	enabled: true,
	pageViews: 1200,
	visitors: 310,
	identifiedVisitors: 110,
	anonymousSessions: 200,
	sessions: 400,
	avgEngagedMs: 42_000,
	bounceRate: 0.25,
	liveVisitors: 4,
	days: [{ day: "2026-11-08", views: 600, visitors: 150 }],
};
const DETAIL: WaPageDetail = {
	range: "7d",
	path: "/pricing",
	views: 100,
	visitors: 80,
	avgEngagedMs: 30_000,
	avgScrollPct: 70,
	sections: [
		{ name: "hero", views: 90, share: 0.9, avgEngagedMs: 4000, avgFirstMs: 0 },
		{ name: "plans", views: 40, share: 0.4, avgEngagedMs: 9000, avgFirstMs: 5000 },
	],
	sort: "recent",
	sessions: [{ session: "a".repeat(32), subject: { kind: "visitor", value: VISITOR }, startedAt: Date.UTC(2026, 10, 8), pageViews: 3, engagedMs: 50_000, scrollPct: 80, country: "DE", device: "desktop", browser: "firefox" }],
};
const VISITORS: WaVisitors = {
	range: "7d",
	clientIps: false,
	filter: {},
	rows: [{ subject: { kind: "ip", value: "203.0.113.0/24" }, confidence: "low", sessions: 3, pageViews: 5, engagedMs: 1000, firstSeen: 1, lastSeen: Date.UTC(2026, 10, 8), country: "", device: "mobile", browser: "safari", ip: "203.0.113.0/24" }],
};
const TIMELINE: WaTimeline = {
	range: "7d",
	subject: { kind: "ip", value: "203.0.113.0/24" },
	identifiers: [{ kind: "session", value: "b".repeat(32), confidence: "low", firstSeen: 1, lastSeen: 2 }],
	views: [{ pageViewId: "c".repeat(16), session: "b".repeat(32), at: Date.UTC(2026, 10, 8), path: "/pricing", engagedMs: 12_000, scrollPct: 60, sections: [{ name: "plans", firstMs: 100, engagedMs: 3000 }], referrer: "", campaign: "", country: "", device: "mobile", browser: "safari", ip: "203.0.113.0/24" }],
	security: { edge: [{ at: Date.UTC(2026, 10, 8, 1), traceId: "d".repeat(32), method: "POST", route: "/login", status: 403, findings: ["waf.sqli"], attacks: [], kind: "scanner", country: "" }], rasp: [] },
	securityHidden: false,
	clientIps: false,
};

beforeEach(() => {
	mockParams.value = new URLSearchParams();
	mockReplace.mockClear();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {};
	global.fetch = jest.fn(async (url: string) => {
		const path = String(url).split("?")[0];
		const entry = routes[path];
		const reply = typeof entry === "function" ? entry() : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("Web analytics tab", () => {
	it("says so when the role does not include observability", async () => {
		routes["/api/telemetry/web-analytics"] = { status: 403, body: { err: "Your role does not allow this: view observability." } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText("Your role does not allow this: view observability.")).toBeTruthy();
	});

	it("offers a retry when the read fails", async () => {
		let calls = 0;
		routes["/api/telemetry/web-analytics"] = () => (++calls === 1 ? { status: 500, body: { err: "boom" } } : { status: 200, body: { data: OVERVIEW } });
		render(<WebAnalyticsPage />);
		expect(await screen.findByText("boom")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.ALERTS_RETRY }));
		expect(await screen.findByText("1,200")).toBeTruthy();
	});

	it("shows the disabled setup state when the environment has no browser key", async () => {
		routes["/api/telemetry/web-analytics"] = { status: 200, body: { data: { ...OVERVIEW, enabled: false, pageViews: 0, days: [] } } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_DISABLED)).toBeTruthy();
		expect(screen.getByText(m.WA_SETUP_CREATE_KEY)).toBeTruthy();
		expect(screen.getByText(/data-consent="required"/)).toBeTruthy();
		expect(screen.getByText(/data-s360-section="pricing"/)).toBeTruthy();
		expect(screen.getByText(m.WA_CONSENT_MODES.notice)).toBeTruthy();
	});

	it("shows the empty setup state when keys exist but nothing arrived", async () => {
		routes["/api/telemetry/web-analytics"] = { status: 200, body: { data: { ...OVERVIEW, pageViews: 0, days: [] } } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_EMPTY)).toBeTruthy();
	});

	it("labels every figure with its measure, window and scope", async () => {
		routes["/api/telemetry/web-analytics"] = { status: 200, body: { data: OVERVIEW } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText("1,200")).toBeTruthy();
		expect(screen.getByText("25%")).toBeTruthy();
		expect(screen.getByText(m.CHART_CAPTION({ measure: m.WA_MEASURE_BOUNCE, window: m.WA_RANGE_WINDOW["7d"], scope: m.WA_SCOPE }))).toBeTruthy();
		expect(screen.getByText(m.CHART_CAPTION({ measure: m.WA_MEASURE_VISITORS, window: m.WA_LIVE_WINDOW, scope: m.WA_SCOPE }))).toBeTruthy();
		expect(screen.getByText(m.CHART_CAPTION({ measure: m.WA_MEASURE_TREND, window: m.WA_RANGE_WINDOW["7d"], scope: m.WA_SCOPE }))).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.WA_RANGE_LABELS["30d"] }));
		expect(mockReplace).toHaveBeenLastCalledWith(expect.stringContaining("range=30d"), { scroll: false });
	});

	it("drills from a page to its section funnel and sessions, then to the visitor's timeline", async () => {
		mockParams.value = new URLSearchParams({ tab: "pages", path: "/pricing" });
		routes["/api/telemetry/web-analytics/page"] = { status: 200, body: { data: DETAIL } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_FUNNEL_TITLE)).toBeTruthy();
		expect(screen.getByText("hero")).toBeTruthy();
		expect(screen.getByText("90%")).toBeTruthy();
		fireEvent.click(screen.getByText(m.WA_SUBJECT_LABEL("visitor", VISITOR)));
		expect(mockReplace).toHaveBeenLastCalledWith(expect.stringContaining(`kind=visitor&value=${VISITOR}`), { scroll: false });
	});

	it("lists visitors by network for a role without full addresses and opens an address's timeline", async () => {
		mockParams.value = new URLSearchParams({ tab: "visitors" });
		routes["/api/telemetry/web-analytics/visitors"] = { status: 200, body: { data: VISITORS } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_NETWORKS_ONLY)).toBeTruthy();
		fireEvent.click(screen.getAllByText("203.0.113.0/24")[1]);
		expect(mockReplace).toHaveBeenLastCalledWith(expect.stringContaining("kind=ip"), { scroll: false });
	});

	it("shows an address's page views with sections and its Edge requests, each opening raw logs", async () => {
		mockParams.value = new URLSearchParams({ tab: "visitors", kind: "ip", value: "203.0.113.0/24" });
		routes["/api/telemetry/web-analytics/timeline"] = { status: 200, body: { data: TIMELINE } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_SECURITY_TITLE)).toBeTruthy();
		expect(screen.getByText(m.WA_SECTION_CHIP("plans", "3 s"))).toBeTruthy();
		expect(screen.getByText(m.WA_EDGE_ROW("POST", "/login", 403, ["waf.sqli"]))).toBeTruthy();
		expect(screen.getByRole("link", { name: m.WA_OPEN_RAW }).getAttribute("href")).toContain("d".repeat(32));
	});

	it("drills from the bounce tile and from a day of the trend to the visitors behind them", async () => {
		routes["/api/telemetry/web-analytics"] = { status: 200, body: { data: OVERVIEW } };
		render(<WebAnalyticsPage />);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(m.WA_TILE_BOUNCE) }));
		expect(mockReplace).toHaveBeenLastCalledWith(expect.stringMatching(/tab=visitors.*bounced=1|bounced=1.*tab=visitors/), { scroll: false });
		fireEvent.click(screen.getByTestId("trend-chart"));
		expect(new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]).get("day")).toBe("2026-11-08");
		expect(new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]).get("bounced")).toBeNull();
	});

	it("drills from a referrer, a campaign and an audience slice to the visitors filtered by it", async () => {
		mockParams.value = new URLSearchParams({ tab: "acquisition" });
		routes["/api/telemetry/web-analytics/acquisition"] = {
			status: 200,
			body: { data: { range: "7d", referrers: [{ name: "", sessions: 9, views: 12 }, { name: "https://news.example", sessions: 4, views: 5 }], campaigns: [{ source: "google", medium: "", campaign: "spring", sessions: 3, views: 3 }] } },
		};
		const { unmount } = render(<WebAnalyticsPage />);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(m.WA_REFERRER_DIRECT) }));
		let q = new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]);
		expect(q.get("tab")).toBe("visitors");
		expect(q.has("referrer") && q.get("referrer")).toBe("");
		fireEvent.click(screen.getByRole("button", { name: new RegExp(m.WA_CAMPAIGN_LABEL("google", "", "spring").replace(/[()]/g, "\\$&")) }));
		q = new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]);
		expect([q.get("utm_source"), q.get("utm_medium"), q.get("utm_campaign"), q.has("referrer")]).toEqual(["google", "", "spring", false]);
		unmount();

		mockParams.value = new URLSearchParams({ tab: "audience" });
		routes["/api/telemetry/web-analytics/audience"] = { status: 200, body: { data: { range: "7d", countries: [{ name: "DE", sessions: 5, views: 6 }], devices: [{ name: "mobile", sessions: 2, views: 2 }], browsers: [] } } };
		render(<WebAnalyticsPage />);
		fireEvent.click(await screen.findByRole("button", { name: /DE/ }));
		q = new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]);
		expect([q.get("tab"), q.get("country")]).toEqual(["visitors", "DE"]);
		fireEvent.click(screen.getByRole("button", { name: new RegExp(m.WA_DEVICE_LABELS.mobile) }));
		q = new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]);
		expect([q.get("device"), q.has("country")]).toEqual(["mobile", false]);
	});

	it("reads the visitors list with the URL's filter and shows it as removable chips", async () => {
		mockParams.value = new URLSearchParams({ tab: "visitors", referrer: "", country: "DE" });
		routes["/api/telemetry/web-analytics/visitors"] = { status: 200, body: { data: { ...VISITORS, filter: { referrer: "", country: "DE" } } } };
		render(<WebAnalyticsPage />);
		const referrerChip = m.WA_FILTER_CHIP(m.WA_FILTER_LABELS.referrer, m.WA_REFERRER_DIRECT);
		expect(await screen.findByText(referrerChip)).toBeTruthy();
		expect(screen.getByText(m.WA_FILTER_CHIP(m.WA_FILTER_LABELS.country, "DE"))).toBeTruthy();
		const url = String((global.fetch as jest.Mock).mock.calls.find((c) => String(c[0]).includes("/visitors"))![0]);
		expect(new URLSearchParams(url.split("?")[1]).get("country")).toBe("DE");
		expect(new URLSearchParams(url.split("?")[1]).has("referrer")).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: m.WA_FILTER_REMOVE(referrerChip) }));
		let q = new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]);
		expect([q.has("referrer"), q.get("country"), q.get("tab")]).toEqual([false, "DE", "visitors"]);
		fireEvent.click(screen.getByRole("button", { name: m.WA_FILTERS_CLEAR }));
		q = new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]);
		expect([q.has("referrer"), q.has("country"), q.get("tab")]).toEqual([false, false, "visitors"]);
	});

	it("says so when a filtered list is empty, and drops a malformed filter from the URL", async () => {
		mockParams.value = new URLSearchParams({ tab: "visitors", bounced: "1" });
		routes["/api/telemetry/web-analytics/visitors"] = { status: 200, body: { data: { ...VISITORS, rows: [], filter: { bounced: true } } } };
		const { unmount } = render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_VISITORS_FILTERED_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.WA_FILTER_CHIP(m.WA_FILTER_LABELS.bounced, m.WA_FILTER_BOUNCED(true)))).toBeTruthy();
		unmount();
		mockParams.value = new URLSearchParams({ tab: "visitors", country: "germany" });
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_FILTERS_INVALID)).toBeTruthy();
		const url = String((global.fetch as jest.Mock).mock.calls.at(-1)![0]);
		expect(url).not.toContain("country");
	});

	it("opens a page's sessions ordered by the tile's measure", async () => {
		mockParams.value = new URLSearchParams({ tab: "pages", path: "/pricing" });
		routes["/api/telemetry/web-analytics/page"] = { status: 200, body: { data: DETAIL } };
		const { unmount } = render(<WebAnalyticsPage />);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(m.WA_TILE_ENGAGED) }));
		expect(new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]).get("sort")).toBe("engaged");
		fireEvent.click(screen.getByRole("button", { name: new RegExp(m.WA_TILE_SCROLL) }));
		expect(new URLSearchParams(mockReplace.mock.calls.at(-1)![0].split("?")[1]).get("sort")).toBe("scroll");
		expect(screen.getByText("80%")).toBeTruthy();
		unmount();
		mockParams.value = new URLSearchParams({ tab: "pages", path: "/pricing", sort: "views" });
		render(<WebAnalyticsPage />);
		expect(await screen.findByRole("tab", { name: m.WA_SESSIONS_SORT_LABELS.views, selected: true })).toBeTruthy();
		const url = String((global.fetch as jest.Mock).mock.calls.at(-1)![0]);
		expect(new URLSearchParams(url.split("?")[1]).get("sort")).toBe("views");
	});

	it("shows empty lists as empty", async () => {
		mockParams.value = new URLSearchParams({ tab: "pages" });
		routes["/api/telemetry/web-analytics/pages"] = { status: 200, body: { data: [] } };
		render(<WebAnalyticsPage />);
		expect(await screen.findByText(m.WA_PAGES_EMPTY)).toBeTruthy();
	});
});
