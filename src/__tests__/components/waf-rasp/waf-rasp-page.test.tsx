/**
 * @jest-environment jsdom
 *
 * SHIELD: WAF & RASP — tiles filter the list, each layer says where its value
 * comes from and whether it is in force, one app has one path to block,
 * blocking uses the existing route, and the app page links here.
 */
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import RuntimeProtection from "@/components/(playground)/agents/runtime-protection";
import { alertsApi } from "@/components/(playground)/alerts/parts";
import EdgeStatus from "@/components/(playground)/waf-rasp/edge-status";
import AppsTab, { LayerGuide, ProtectionTiles } from "@/components/(playground)/waf-rasp/protection-overview";
import RaspTab from "@/components/(playground)/waf-rasp/rasp-tab";
import type { EdgeOverview } from "@/components/(playground)/waf-rasp/use-edge-overview";
import WafStatus from "@/components/(playground)/waf-rasp/waf-status";
import getMessage from "@/constants/messages";
import type { EdgeInstanceRow } from "@/lib/platform/edge/store";
import { emptyEdgeWaf, emptyRouteSettings } from "@/lib/platform/edge/waf-settings";
import { protectionTotals, type ProtectionApp, type ProtectionOverview } from "@/lib/security/protection/shared";

const mockFetch = { data: undefined as unknown, error: undefined as unknown, isLoading: false, isFetched: true, fireRequest: jest.fn() };
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => mockFetch }));
jest.mock("@/store", () => ({ useRootStore: (selector: string) => (selector === "filter" ? { timeLimit: {} } : "success") }));
jest.mock("@/selectors/database-config", () => ({ getPingStatus: "ping" }));
jest.mock("@/selectors/filter", () => ({ getFilterDetails: "filter" }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/components/(playground)/alerts/parts", () => ({ alertsApi: jest.fn() }));
jest.mock("@/components/(playground)/agents/rasp-custom-rules", () => ({ __esModule: true, default: () => <div data-testid="custom-rules" /> }));

const m = getMessage();
const instance = (over: Partial<EdgeInstanceRow> = {}) => ({ id: "i", name: "edge", status: "active", routes: [{ name: "web", ai: false }], ...over }) as EdgeInstanceRow;
const edge = (over: Partial<EdgeOverview> = {}): EdgeOverview => ({
	settings: { budget: null, waf: { ...emptyEdgeWaf(), defaults: { ...emptyRouteSettings(), enabled: true, mode: "monitor" } } },
	instances: [instance()],
	loading: false,
	failed: false,
	reload: jest.fn(),
	...over,
});

const protectedApp: ProtectionApp = {
	app: "shop",
	overall: "monitor",
	waf: { effective: "monitor", source: "environment", apply: "applied", lastReported: "2026-11-07T10:00:00.000Z", routes: [{ route: "shop", mode: "monitor", source: "environment", apply: "applied", lastReported: null }] },
	rasp: { status: "monitoring", effective: "monitor", source: "app", apply: "unconfirmed", lastReported: null },
	blocked24h: 2,
	wouldBlock24h: 5,
};
const silentApp: ProtectionApp = { ...protectedApp, app: "old", overall: "not_reporting", blocked24h: 0, wouldBlock24h: 0, waf: { effective: "none", source: null, apply: null, lastReported: null, routes: [] }, rasp: { status: "not_reporting", effective: "block", source: "app", apply: "not_reachable", lastReported: null } };
const bareApp: ProtectionApp = { ...silentApp, app: "new", overall: "unprotected", rasp: { status: "not_reporting", effective: "none", source: null, apply: null, lastReported: null } };

const overview = (apps: ProtectionApp[] = [protectedApp, silentApp, bareApp], over: Partial<ProtectionOverview> = {}): ProtectionOverview => ({
	apps,
	totals: protectionTotals(apps),
	unenrolled: [],
	restricted: [],
	unavailable: [],
	activityRead: true,
	generatedAt: "",
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	mockFetch.data = undefined;
	mockFetch.error = undefined;
	mockFetch.isLoading = false;
});

describe("status at the top", () => {
	it("shows the five numbers, and a tile filters the list", () => {
		const onView = jest.fn();
		render(<ProtectionTiles overview={overview()} view="all" onView={onView} />);
		expect(within(screen.getByRole("button", { name: m.TILE_OPEN(m.WAF_RASP_TILE_PROTECTED) })).getByText("1")).toBeTruthy();
		expect(within(screen.getByRole("button", { name: m.TILE_OPEN(m.WAF_RASP_TILE_BLOCKS) })).getByText("2")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.TILE_OPEN(m.WAF_RASP_TILE_NOT_REPORTING) }));
		expect(onView).toHaveBeenCalledWith("not_reporting");
	});

	it("says unknown, not zero, when the counts could not be read", () => {
		render(<ProtectionTiles overview={overview(undefined, { activityRead: false })} view="all" onView={jest.fn()} />);
		expect(within(screen.getByRole("button", { name: m.TILE_OPEN(m.WAF_RASP_TILE_BLOCKS) })).getByText(m.WAF_RASP_UNKNOWN)).toBeTruthy();
	});

	it("says which layer protects what", () => {
		render(<LayerGuide />);
		expect(screen.getByText(m.WAF_RASP_LAYER_WAF_HINT)).toBeTruthy();
		expect(screen.getByText(m.WAF_RASP_LAYER_RASP_HINT)).toBeTruthy();
	});
});

describe("the apps list", () => {
	const tab = (over: Partial<Parameters<typeof AppsTab>[0]> = {}) => render(<AppsTab overview={overview()} view="all" app="" onSelectApp={jest.fn()} onChanged={jest.fn()} {...over} />);

	it("shows each layer's value, source and state", () => {
		tab();
		const row = screen.getAllByTestId("waf-rasp-app")[0];
		expect(within(row).getByText(m.WAF_RASP_WAF_SOURCES.environment)).toBeTruthy();
		expect(within(row).getByText(m.WAF_RASP_RASP_SOURCES.app)).toBeTruthy();
		expect(within(row).getByText(m.WAF_RASP_APPLY.applied)).toBeTruthy();
		expect(within(row).getByText(m.WAF_RASP_APPLY.unconfirmed)).toBeTruthy();
		expect(within(row).getByText(m.WAF_RASP_WOULD_BLOCK_SHORT(5))).toBeTruthy();
	});

	it("never shows a silent app as protected", () => {
		tab();
		const row = screen.getAllByTestId("waf-rasp-app")[1];
		expect(within(row).getByText(m.WAF_RASP_OVERALL.not_reporting)).toBeTruthy();
		expect(within(row).getByText(m.WAF_RASP_APPLY.not_reachable)).toBeTruthy();
	});

	it("narrows to a tile's filter, and says when nothing matches", () => {
		const { rerender } = tab({ view: "not_reporting" });
		expect(screen.getAllByTestId("waf-rasp-app")).toHaveLength(1);
		rerender(<AppsTab overview={overview([protectedApp])} view="block" app="" onSelectApp={jest.fn()} onChanged={jest.fn()} />);
		expect(screen.getByText(m.WAF_RASP_VIEW_EMPTY)).toBeTruthy();
	});

	it("calls out Edge that is not enrolled, with the fix", () => {
		tab({ overview: overview(undefined, { unenrolled: [{ name: "edge-prod", routes: ["shop"], lastSeen: "" }] }) });
		expect(screen.getByRole("alert").textContent).toContain("edge-prod");
		expect(screen.getByText(m.WAF_RASP_UNENROLLED_FIX)).toBeTruthy();
	});

	it("opens an app", () => {
		const onSelectApp = jest.fn();
		tab({ onSelectApp });
		fireEvent.click(screen.getByRole("button", { name: m.WAF_RASP_OPEN_APP_LABEL("new") }));
		expect(onSelectApp).toHaveBeenCalledWith("new");
	});
});

describe("one path to block", () => {
	const path = (app: string, onChanged = jest.fn()) => render(<AppsTab overview={overview()} view="all" app={app} onSelectApp={jest.fn()} onChanged={onChanged} />);

	it("starts an unprotected app at Edge and the SDK, in monitor, and says the SDK step is outside the console", () => {
		path("new");
		expect(screen.getByText(m.WAF_RASP_STEP_EDGE_HINT)).toBeTruthy();
		expect(screen.getByText(m.WAF_RASP_STEP_RASP_HINT)).toBeTruthy();
		expect(screen.getByRole("link", { name: m.WAF_RASP_STEP_EDGE_LINK }).getAttribute("href")).toBe("/security/waf/edge");
	});

	it("shows what monitor would have blocked before the switch", () => {
		path("shop");
		expect(screen.getByText(m.WAF_RASP_WOULD_BLOCK(5))).toBeTruthy();
		expect(screen.getByRole("link", { name: m.WAF_RASP_REVIEW_DECISIONS }).getAttribute("href")).toBe("/compliance/rasp-decisions?app=shop");
	});

	it("blocks a route through the existing route, after asking", async () => {
		(alertsApi as jest.Mock).mockResolvedValue({ route: "shop", mode: "block", before: null, changed: true });
		const onChanged = jest.fn();
		path("shop", onChanged);
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_ROUTE_BLOCK("shop") }));
		expect(alertsApi).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_RULE_CONFIRM }));
		await waitFor(() => expect(onChanged).toHaveBeenCalled());
		expect(alertsApi).toHaveBeenCalledWith("/api/edge/route-mode", { method: "POST", body: JSON.stringify({ route: "shop", mode: "block" }) });
	});
});

describe("WAF status", () => {
	it("says what the firewall does for which routes", () => {
		render(<WafStatus overview={edge()} onChanged={jest.fn()} />);
		expect(screen.getByText("Firewall: monitoring on web.")).toBeTruthy();
	});

	it("says when nothing is enrolled, and offers no block", () => {
		render(<WafStatus overview={edge({ instances: [] })} onChanged={jest.fn()} />);
		expect(screen.getByText(m.WAF_RASP_WAF_NO_INSTANCES)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.EDGE_ROUTE_BLOCK("web") })).toBeNull();
	});

	it("warns when enrolled instances are not reporting", () => {
		render(<WafStatus overview={edge({ instances: [instance({ status: "stale" })] })} onChanged={jest.fn()} />);
		expect(screen.getByText(m.WAF_RASP_WAF_NOT_REPORTING)).toBeTruthy();
	});

	it("shows loading, then a retry when it cannot be read", () => {
		const { rerender } = render(<WafStatus overview={edge({ settings: null, instances: null, loading: true })} onChanged={jest.fn()} />);
		expect(screen.getByLabelText(m.WAF_RASP_STATUS_LOADING)).toBeTruthy();
		const reload = jest.fn();
		rerender(<WafStatus overview={edge({ settings: null, instances: null, failed: true, reload })} onChanged={jest.fn()} />);
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_RETRY }));
		expect(reload).toHaveBeenCalled();
	});

	it("offers no block on a route already blocking or switched off", () => {
		const waf = { ...emptyEdgeWaf(), routes: { api: { ...emptyRouteSettings(), mode: "block" as const }, old: { ...emptyRouteSettings(), enabled: false } } };
		render(<WafStatus overview={edge({ settings: { budget: null, waf }, instances: [instance({ routes: [] })] })} onChanged={jest.fn()} />);
		expect(screen.getByText("Firewall: blocking on api; off on old.")).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.EDGE_ROUTE_BLOCK("api") })).toBeNull();
		expect(screen.queryByRole("button", { name: m.EDGE_ROUTE_BLOCK("old") })).toBeNull();
	});

	// SHIELD: Edge WAF sub-tabs — many routes: counts by mode and a searchable, filterable list grouped by app.
	const manyRoutes = () => {
		const routes = Object.fromEntries([
			["shop-web", { ...emptyRouteSettings(), mode: "block" as const }],
			["shop-api", { ...emptyRouteSettings(), mode: "block" as const }],
			["shop-admin", { ...emptyRouteSettings(), enabled: false }],
			["docs_site", { ...emptyRouteSettings(), mode: "monitor" as const }],
		]);
		const names = ["shop-web", "shop-api", "shop-admin", "docs_site", "blog-1", "blog-2", "blog-3", "blog-4", "blog-5"];
		return edge({ settings: { budget: null, waf: { ...emptyEdgeWaf(), routes } }, instances: [instance({ routes: names.map((name) => ({ name, ai: false })) })] });
	};

	it("counts routes by mode and groups them by app instead of one long sentence", () => {
		render(<WafStatus overview={manyRoutes()} onChanged={jest.fn()} />);
		expect(screen.queryByText(/^Firewall:/)).toBeNull();
		const tiles = screen.getAllByRole("button").filter((b) => b.hasAttribute("aria-pressed")).map((b) => b.textContent);
		expect(tiles).toEqual([`2${m.WAF_ROUTES_MODE_COUNTS.block}`, `1${m.WAF_ROUTES_MODE_COUNTS.monitor}`, `1${m.WAF_ROUTES_MODE_COUNTS.off}`, `5${m.WAF_ROUTES_MODE_COUNTS.file}`]);
		expect(screen.getByText(m.WAF_ROUTES_GROUP("shop", 3))).toBeTruthy();
		expect(screen.getByText(m.WAF_ROUTES_GROUP("blog", 5))).toBeTruthy();
		expect(screen.getByText(m.WAF_ROUTES_GROUP("docs", 1))).toBeTruthy();
	});

	it("filters by search and by mode, and says when nothing matches", () => {
		render(<WafStatus overview={manyRoutes()} onChanged={jest.fn()} />);
		fireEvent.change(screen.getByLabelText(m.WAF_ROUTES_SEARCH), { target: { value: "api" } });
		expect(screen.getByText("shop-api")).toBeTruthy();
		expect(screen.queryByText("blog-1")).toBeNull();
		fireEvent.change(screen.getByLabelText(m.WAF_ROUTES_SEARCH), { target: { value: "" } });
		fireEvent.click(screen.getByRole("button", { name: /1\s*Monitoring/ }));
		expect(screen.getByText("docs_site")).toBeTruthy();
		expect(screen.queryByText("shop-web")).toBeNull();
		fireEvent.change(screen.getByLabelText(m.WAF_ROUTES_SEARCH), { target: { value: "zzz" } });
		expect(screen.getByText(m.WAF_ROUTES_NO_MATCH)).toBeTruthy();
	});

	it("holds back Block while the settings form has unsaved changes", () => {
		const { rerender } = render(<WafStatus overview={edge()} onChanged={jest.fn()} />);
		expect(screen.getByRole("button", { name: m.EDGE_ROUTE_BLOCK("web") })).toBeTruthy();
		rerender(<WafStatus overview={edge()} onChanged={jest.fn()} blockLocked />);
		expect(screen.queryByRole("button", { name: m.EDGE_ROUTE_BLOCK("web") })).toBeNull();
		expect(screen.getByText(m.EDGE_WAF_BLOCK_LOCKED)).toBeTruthy();
	});
});

describe("Edge status", () => {
	it("counts instances, names what they serve, and states the budget", () => {
		render(
			<EdgeStatus
				overview={edge({
					settings: { budget: { limitUsd: 50, period: "day", key: "user" }, waf: emptyEdgeWaf() },
					instances: [instance(), instance({ status: "stale", lastSeenAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(), routes: [{ name: "api", ai: false }] }), instance({ status: "stale", lastSeenAt: new Date(Date.now() - 5 * 60 * 60 * 1000).toISOString(), routes: [{ name: "dead", ai: false }] }), instance({ status: "revoked", routes: [{ name: "gone", ai: false }] })],
				})}
			/>
		);
		// SHIELD: Edge instances page — a pod silent for hours is old: not counted as stale, its routes not served.
		expect(screen.getByText("1 instance running, 1 stale. Serving api, web.")).toBeTruthy();
		expect(screen.getByText("AI budget: $50 per key per day.")).toBeTruthy();
	});

	it("says when none is enrolled", () => {
		render(<EdgeStatus overview={edge({ instances: [] })} />);
		expect(screen.getByText(m.WAF_RASP_EDGE_NONE)).toBeTruthy();
		expect(screen.getByText(m.WAF_RASP_EDGE_NO_BUDGET)).toBeTruthy();
	});
});

describe("RASP tab", () => {
	const tab = (over: Partial<Parameters<typeof RaspTab>[0]> = {}) => render(<RaspTab overview={overview()} loading={false} failed={false} retry={jest.fn()} app="" onSelectApp={jest.fn()} onChanged={jest.fn()} {...over} />);

	it("says what runs where, and keeps the environment's rules on the tab", () => {
		tab({ overview: overview([protectedApp, silentApp]) });
		expect(screen.getByText("Runtime protection: monitoring on shop; not reporting on old.")).toBeTruthy();
		expect(screen.getByText(m.WAF_RASP_CHOOSE_APP)).toBeTruthy();
		expect(screen.getByTestId("custom-rules")).toBeTruthy();
	});

	it("says when no app has it, and still opens one by name", () => {
		const onSelectApp = jest.fn();
		tab({ overview: overview([bareApp]), onSelectApp });
		expect(screen.getByText(m.WAF_RASP_RASP_NONE)).toBeTruthy();
		const open = screen.getByRole("button", { name: m.WAF_RASP_OPEN_APP });
		expect((open as HTMLButtonElement).disabled).toBe(true);
		fireEvent.change(screen.getByLabelText(m.WAF_RASP_OPEN_APP_INPUT), { target: { value: " new-app " } });
		fireEvent.click(open);
		expect(onSelectApp).toHaveBeenCalledWith("new-app");
	});

	it("opens an app from the list", () => {
		const onSelectApp = jest.fn();
		tab({ onSelectApp });
		fireEvent.change(screen.getByLabelText(m.WAF_RASP_COL_APP), { target: { value: "shop" } });
		expect(onSelectApp).toHaveBeenCalledWith("shop");
	});

	it("offers a retry when the status cannot be read", () => {
		const retry = jest.fn();
		tab({ overview: null, failed: true, retry });
		fireEvent.click(screen.getByRole("button", { name: m.EDGE_RETRY }));
		expect(retry).toHaveBeenCalled();
	});
});

describe("an app's Security tab", () => {
	it("links to the app's settings instead of a second copy", () => {
		render(<RuntimeProtection serviceName="orders-api" />);
		expect(screen.getByRole("link", { name: m.RASP_MANAGE_LINK }).getAttribute("href")).toBe("/security/rules?tab=settings&section=rasp&app=orders-api");
		expect(screen.queryByText(m.RASP_SETTINGS_TITLE)).toBeNull();
		expect(screen.queryByTestId("custom-rules")).toBeNull();
	});
});
