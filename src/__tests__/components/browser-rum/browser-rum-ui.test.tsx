/**
 * @jest-environment jsdom
 *
 * SHIELD: browser monitoring (RUM) — the Browser tab and Settings → Browser
 * keys: loading, forbidden, failed with retry, empty, a list, tiles that open
 * filtered lists, a page's detail with trace links, and read-only keys.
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
	usePathname: () => "/telemetry/browser",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/common/code-block", () => ({ __esModule: true, default: ({ code }: { code: string }) => <pre>{code}</pre> }));

import { fireEvent, render, screen } from "@testing-library/react";
import BrowserPage from "@/components/(playground)/browser-rum/browser-page";
import BrowserKeys from "@/components/(playground)/browser-rum/browser-keys";
import getMessage from "@/constants/messages";
import type { BrowserOverview, PageDetail } from "@/lib/platform/browser-rum/shared";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | (() => Reply)> = {};

const vital = (name: string, p75: number | null, rating: string | null) => ({ name, p75, rating, samples: p75 === null ? 0 : 40, good: 30, needsImprovement: 6, poor: 4 });
const OVERVIEW: BrowserOverview = {
	range: "24h",
	services: ["shop-web", "admin-web"],
	pageViews: 1200,
	sessions: 300,
	errors: 24,
	errorRate: 0.02,
	vitals: [vital("LCP", 3100, "needs-improvement"), vital("INP", 120, "good"), vital("CLS", 0.3, "poor"), vital("FCP", 900, "good"), vital("TTFB", null, null)] as BrowserOverview["vitals"],
	pages: [
		{ host: "shop.example.com", path: "/", views: 800, loadP75: 1500, lcpP75: 2000, inpP75: 90, clsP75: 0.01, errors: 2 },
		{ host: "shop.example.com", path: "/orders/:id", views: 400, loadP75: 4200, lcpP75: 5200, inpP75: 300, clsP75: 0.4, errors: 22 },
	],
	hosts: [{ host: "shop.example.com", views: 1200, sessions: 300, pages: 2, loadP75: 2100 }],
};
const DETAIL: PageDetail = {
	range: "24h",
	path: "/orders/:id",
	views: 400,
	vitals: OVERVIEW.vitals,
	loads: [{ traceId: "a".repeat(32), spanId: "b".repeat(16), at: Date.UTC(2026, 10, 9), durationMs: 6100, navigation: "navigate" }],
	requests: [{ traceId: "c".repeat(32), spanId: "d".repeat(16), at: Date.UTC(2026, 10, 9), durationMs: 2300, method: "GET", url: "https://api.example.com/orders/:id", status: 500, error: true }],
	errors: [],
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
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const path = String(url).split("?")[0];
		const entry = routes[`${init?.method || "GET"} ${path}`] || routes[path];
		const reply = typeof entry === "function" ? entry() : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("Browser tab", () => {
	it("says so when the role does not include observability", async () => {
		routes["/api/telemetry/browser"] = { status: 403, body: { err: "Your role does not allow this: view observability." } };
		render(<BrowserPage />);
		expect(await screen.findByText(/view observability/)).toBeInTheDocument();
	});

	it("shows a failure with a retry, then the empty state with setup links", async () => {
		let attempt = 0;
		routes["/api/telemetry/browser"] = () => (attempt++ ? { status: 200, body: { data: { ...OVERVIEW, pageViews: 0, errors: 0, pages: [], services: [] } } } : { status: 500, body: { err: "Broken" } });
		render(<BrowserPage />);
		fireEvent.click(await screen.findByRole("button", { name: m.ALERTS_RETRY }));
		expect(await screen.findByText(m.BROWSER_EMPTY)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.BROWSER_EMPTY_SETUP })).toHaveAttribute("href", "/setup?tab=browser");
	});

	it("shows tiles with p75 ratings and the pages list, and a vital tile sorts by it", async () => {
		routes["/api/telemetry/browser"] = { status: 200, body: { data: OVERVIEW } };
		render(<BrowserPage />);
		expect(await screen.findByText("1,200")).toBeInTheDocument();
		expect(screen.getByText("2%")).toBeInTheDocument();
		expect(screen.getByText("3.1 s")).toBeInTheDocument();
		expect(screen.getAllByText(m.BROWSER_RATING_LABELS.poor).length).toBeGreaterThan(0);
		const rows = () => screen.getAllByRole("row").slice(1).map((r) => r.textContent || "");
		expect(rows()[0]).toContain("/");
		fireEvent.click(screen.getAllByRole("button", { name: /LCP/ })[0]);
		expect(rows()[0]).toContain("/orders/:id");
		expect(screen.getByRole("combobox", { name: m.BROWSER_APP_LABEL })).toBeInTheDocument();
	});

	it("opens the errors list from the error tile", async () => {
		routes["/api/telemetry/browser"] = { status: 200, body: { data: OVERVIEW } };
		routes["/api/telemetry/browser/errors"] = {
			status: 200,
			body: { data: [{ fingerprint: "F1", type: "TypeError", message: "x is undefined", stack: "TypeError: x\n    at f (https://shop.example.com/app.js:1:2)", count: 9, pages: 2, sessions: 5, firstSeen: 1, lastSeen: 2, example: { traceId: "a".repeat(32), spanId: "b".repeat(16), path: "/orders/:id" } }] },
		};
		const { rerender } = render(<BrowserPage />);
		fireEvent.click(await screen.findByRole("button", { name: new RegExp(m.BROWSER_TILE_ERROR_RATE) }));
		expect(mockReplace).toHaveBeenCalledWith(expect.stringContaining("tab=errors"), { scroll: false });
		rerender(<BrowserPage />);
		fireEvent.click(await screen.findByText(/x is undefined/));
		expect(screen.getByRole("link", { name: m.BROWSER_OPEN_TRACE })).toHaveAttribute("href", expect.stringContaining(`/telemetry/traces/${"b".repeat(16)}?traceId=${"a".repeat(32)}`));
	});

	it("shows a page's detail with links to its traces", async () => {
		mockParams.value = new URLSearchParams("page=/orders/:id");
		routes["/api/telemetry/browser"] = { status: 200, body: { data: OVERVIEW } };
		routes["/api/telemetry/browser/page"] = { status: 200, body: { data: DETAIL } };
		render(<BrowserPage />);
		expect(await screen.findByText(m.BROWSER_SLOW_LOADS)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.BROWSER_OPEN_TRACE })).toHaveAttribute("href", expect.stringContaining(`/telemetry/traces/${"b".repeat(16)}`));
		expect(screen.getByRole("link", { name: m.BROWSER_OPEN_BACKEND_TRACE })).toHaveAttribute("href", expect.stringContaining(`traceId=${"c".repeat(32)}`));
		expect(screen.getByText(m.BROWSER_ERRORS_EMPTY)).toBeInTheDocument();
	});

	// SHIELD: websites by domain.
	it("lists traffic per domain, and a domain narrows the page to it", async () => {
		routes["/api/telemetry/browser"] = {
			status: 200,
			body: {
				data: {
					...OVERVIEW,
					pages: [
						{ ...OVERVIEW.pages[0], host: "shop.example.com" },
						{ ...OVERVIEW.pages[0], host: "blog.example.com", views: 50 },
					],
					hosts: [
						{ host: "shop.example.com", views: 1150, sessions: 280, pages: 2, loadP75: 2100 },
						{ host: "blog.example.com", views: 50, sessions: 20, pages: 1, loadP75: 900 },
					],
				},
			},
		};
		mockParams.value = new URLSearchParams("tab=domains");
		const { rerender } = render(<BrowserPage />);
		fireEvent.click(await screen.findByText("blog.example.com", { selector: "span" }));
		expect(mockParams.value.get("host")).toBe("blog.example.com");
		expect(mockParams.value.get("tab")).toBeNull();
		rerender(<BrowserPage />);
		expect(await screen.findByText(m.BROWSER_DOMAIN_FILTERED("blog.example.com"))).toBeInTheDocument();
		const calls = (global.fetch as jest.Mock).mock.calls.map((c) => String(c[0]));
		expect(calls.some((u) => u.startsWith("/api/telemetry/browser?") && u.includes("host=blog.example.com"))).toBe(true);
	});

	it("shows a domain column when the pages span more than one domain", async () => {
		routes["/api/telemetry/browser"] = {
			status: 200,
			body: { data: { ...OVERVIEW, pages: [{ ...OVERVIEW.pages[0], host: "shop.example.com" }, { ...OVERVIEW.pages[1], host: "blog.example.com" }] } },
		};
		mockParams.value = new URLSearchParams();
		render(<BrowserPage />);
		expect(await screen.findByRole("columnheader", { name: m.BROWSER_COL_DOMAIN })).toBeInTheDocument();
		expect(screen.getByText("blog.example.com")).toBeInTheDocument();
	});
});

describe("Browser keys", () => {
	const KEY = { id: "key1", name: "Shop", publicKey: "s360_web_abcdefghijklmnopqrstuvwxyz012345", origins: ["https://shop.example.com"], queryParams: [], createdAt: "2026-11-01T00:00:00Z", revokedAt: null, lastUsedAt: null };

	it("shows the empty state with a create button for managers", async () => {
		routes["/api/browser-keys"] = { status: 200, body: { data: { keys: [], canManage: true } } };
		render(<BrowserKeys />);
		expect(await screen.findByText(m.BROWSER_KEYS_EMPTY)).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: m.BROWSER_KEY_NEW }).length).toBeGreaterThan(0);
	});

	it("lists keys read-only for a reader", async () => {
		routes["/api/browser-keys"] = { status: 200, body: { data: { keys: [KEY, { ...KEY, id: "key2", name: "Old", revokedAt: "2026-11-02T00:00:00Z" }], canManage: false } } };
		render(<BrowserKeys />);
		expect(await screen.findByText("Shop")).toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_READ_ONLY)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.BROWSER_KEY_NEW })).toBeNull();
		expect(screen.queryByRole("button", { name: m.BROWSER_KEY_REVOKE })).toBeNull();
		expect(screen.getByText(/Revoked/)).toBeInTheDocument();
	});

	it("creates a key and shows its snippet, and shows the server's validation error", async () => {
		routes["/api/browser-keys"] = { status: 200, body: { data: { keys: [], canManage: true } } };
		let attempt = 0;
		routes["POST /api/browser-keys"] = () => (attempt++ ? { status: 201, body: { data: KEY } } : { status: 400, body: { err: m.BROWSER_KEY_ORIGINS_INVALID } });
		render(<BrowserKeys />);
		fireEvent.click((await screen.findAllByRole("button", { name: m.BROWSER_KEY_NEW }))[0]);
		fireEvent.change(screen.getByLabelText(m.BROWSER_KEY_FIELD_NAME), { target: { value: "Shop" } });
		fireEvent.click(screen.getByRole("button", { name: m.BROWSER_KEY_SAVE }));
		expect(await screen.findByRole("alert")).toHaveTextContent(m.BROWSER_KEY_ORIGINS_INVALID);
		fireEvent.click(screen.getByRole("button", { name: m.BROWSER_KEY_SAVE }));
		expect(await screen.findByText(m.BROWSER_KEY_CREATED_NEXT)).toBeInTheDocument();
		expect(screen.getByText(/s360_web_abcdefghijklmnopqrstuvwxyz012345/, { selector: "pre" })).toBeInTheDocument();
	});
});
