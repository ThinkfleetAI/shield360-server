/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import * as en from "@/constants/messages/en";
import type { SloDetailView, SloSnapshot, SloView } from "@/lib/slo/shared";

// SHIELD: service level objectives — the SLOs tab (loading, refused, failed,
// empty and filtered states; tiles filter, rows open the SLO), the detail
// page (tiers firing, the alerts that fired, adding burn-rate rules), the
// app page's section, and the form's suggested target.

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
	useRouter: () => ({ push: mockPush, replace: jest.fn() }),
	usePathname: () => "/telemetry/slos",
	useSearchParams: () => new URLSearchParams(),
}));
jest.mock("@/utils/hooks/useBreadcrumbs", () => ({ useDynamicBreadcrumbs: jest.fn() }));
jest.mock("recharts", () => {
	const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Box, LineChart: Box, AreaChart: Box, CartesianGrid: () => null, Line: () => null, Area: () => null, XAxis: () => null, YAxis: () => null, Tooltip: () => null, ReferenceLine: () => null };
});
let mockLoads: Record<string, unknown> = {};
const mockApi = jest.fn();
jest.mock("@/components/(playground)/alerts/parts", () => ({
	...jest.requireActual("@/components/(playground)/alerts/parts"),
	useAlertsData: (url: string | null) => [(url && Object.entries(mockLoads).find(([k]) => url.startsWith(k))?.[1]) || { state: "loading" }, jest.fn(), jest.fn()],
	alertsApi: (...args: unknown[]) => mockApi(...args),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import SlosPage from "@/components/(playground)/slos/slos-page";
import SloDetail from "@/components/(playground)/slos/slo-detail";
import AppSlos from "@/components/(playground)/slos/app-slos";
import SloFormDialog from "@/components/(playground)/slos/slo-form";

const tiers = (firing: boolean): SloSnapshot["tiers"] => [
	{ id: "page_fast", alert: "page", factor: 14.4, longMinutes: 60, shortMinutes: 5, longBurn: firing ? 20 : 0.5, shortBurn: firing ? 30 : 0.5, firing },
	{ id: "page_slow", alert: "page", factor: 6, longMinutes: 360, shortMinutes: 30, longBurn: 0.5, shortBurn: 0.5, firing: false },
	{ id: "ticket", alert: "ticket", factor: 1, longMinutes: 4320, shortMinutes: 360, longBurn: 0.5, shortBurn: 0.5, firing: false },
];
const snap = (status: SloSnapshot["status"], over: Partial<SloSnapshot> = {}): SloSnapshot => ({ status, sli: 0.9995, budgetRemaining: 0.5, burnRate: 0.5, good: 9995, total: 10_000, tiers: tiers(status === "at_risk"), complete: true, at: "2026-11-09T12:00:00Z", ...over });
const slo = (id: string, name: string, s: SloSnapshot | null): SloView => ({
	id,
	name,
	description: "",
	service: "checkout",
	indicator: "availability",
	latencyThresholdMs: null,
	uptimeMonitorId: null,
	target: 99.9,
	windowDays: 28,
	snapshot: s,
	lastError: null,
	refreshedAt: null,
	createdAt: "2026-11-01T00:00:00Z",
});

beforeEach(() => {
	mockLoads = {};
	mockPush.mockReset();
	mockApi.mockReset();
});

describe("SLOs tab", () => {
	it("shows loading, refused and failed states", () => {
		const { unmount } = render(<SlosPage />);
		expect(screen.getByText(en.ALERTS_LOADING)).toBeTruthy();
		unmount();
		mockLoads = { "/api/telemetry/slos": { state: "forbidden", message: "No telemetry for you" } };
		const second = render(<SlosPage />);
		expect(screen.getByText("No telemetry for you")).toBeTruthy();
		second.unmount();
		mockLoads = { "/api/telemetry/slos": { state: "error", message: "Boom" } };
		render(<SlosPage />);
		expect(screen.getByRole("alert").textContent).toContain("Boom");
	});

	it("says what to do when there are none, and offers to add one", () => {
		mockLoads = { "/api/telemetry/slos": { state: "ready", data: { items: [], canManage: true } } };
		render(<SlosPage />);
		expect(screen.getByText(en.SLO_EMPTY)).toBeTruthy();
		expect(screen.getAllByRole("button", { name: en.SLO_NEW }).length).toBeGreaterThan(0);
	});

	it("filters by a status tile and opens a row", () => {
		mockLoads = { "/api/telemetry/slos": { state: "ready", data: { items: [slo("a", "Healthy one", snap("healthy")), slo("b", "Risky one", snap("at_risk")), slo("c", "Spent", snap("breached", { budgetRemaining: -0.2 }))], canManage: false } } };
		render(<SlosPage />);
		expect(screen.getByText(en.ALERTS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByRole("button", { name: en.SLO_NEW })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: en.TILE_OPEN(en.SLO_STATUS_LABELS.at_risk) }));
		expect(screen.queryByText("Healthy one")).toBeNull();
		fireEvent.click(screen.getByText("Risky one"));
		expect(mockPush).toHaveBeenCalledWith("/telemetry/slos/b");
		fireEvent.click(screen.getByRole("button", { name: en.TILE_OPEN(en.SLO_STATUS_LABELS.no_data) }));
		expect(screen.getByText(en.SLO_EMPTY_FILTERED)).toBeTruthy();
	});
});

describe("SLO detail", () => {
	const detail = (over: Partial<SloDetailView> = {}): SloDetailView => ({
		...slo("a", "Checkout availability", snap("at_risk")),
		points: [{ at: "2026-11-08T00:00:00Z", sli: 0.999, budgetRemaining: 0.6, good: 999, total: 1000 }],
		alerts: [{ id: "evt_1", title: "Checkout is burning", severity: "critical", status: "firing", firedAt: "2026-11-09T11:00:00Z", resolvedAt: null, ruleId: "r1" }],
		rules: [],
		canManage: true,
		...over,
	});

	it("shows the firing tier, the alerts that fired, and adds burn-rate rules", async () => {
		mockLoads = { "/api/telemetry/slos/a": { state: "ready", data: detail() } };
		mockApi.mockResolvedValue({ rules: [] });
		render(<SloDetail id="a" />);
		expect(screen.getByText(en.SLO_FIRING)).toBeTruthy();
		expect(screen.getByText("Checkout is burning")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: en.SLO_ADD_RULES }));
		await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/telemetry/slos/a/alert-rules", expect.objectContaining({ method: "POST" })));
	});

	it("says when the window is still being read, the last read failed, or nothing fired", () => {
		mockLoads = { "/api/telemetry/slos/a": { state: "ready", data: detail({ alerts: [], lastError: "timeout", snapshot: snap("healthy", { complete: false }), canManage: false }) } };
		render(<SloDetail id="a" />);
		expect(screen.getByText(en.SLO_CATCHING_UP)).toBeTruthy();
		expect(screen.getByText(en.SLO_READ_FAILED("timeout"))).toBeTruthy();
		expect(screen.getByText(en.SLO_NO_ALERTS)).toBeTruthy();
		expect(screen.queryByRole("button", { name: en.SLO_ADD_RULES })).toBeNull();
	});

	it("shows a failed load with a retry", () => {
		mockLoads = { "/api/telemetry/slos/a": { state: "error", message: "Gone wrong" } };
		render(<SloDetail id="a" />);
		expect(screen.getByRole("button", { name: en.ALERTS_RETRY })).toBeTruthy();
	});
});

describe("app page section and form", () => {
	it("lists the app's SLOs, or says there are none, or stays quiet without access", () => {
		mockLoads = { "/api/telemetry/slos?service=checkout": { state: "ready", data: { items: [slo("a", "Checkout availability", snap("healthy"))], canManage: true } } };
		const first = render(<AppSlos app="checkout" />);
		expect(screen.getByText("Checkout availability")).toBeTruthy();
		first.unmount();
		mockLoads = { "/api/telemetry/slos?service=checkout": { state: "ready", data: { items: [], canManage: true } } };
		const second = render(<AppSlos app="checkout" />);
		expect(screen.getByText(en.SLO_APP_EMPTY)).toBeTruthy();
		second.unmount();
		mockLoads = { "/api/telemetry/slos?service=checkout": { state: "forbidden", message: "x" } };
		render(<AppSlos app="checkout" />);
		expect(screen.getByText(en.SLO_APP_FORBIDDEN)).toBeTruthy();
	});

	it("suggests a target from the app's last 28 days and uses it", async () => {
		mockApi.mockResolvedValue({ observed: 0.99962, suggestedTarget: 99.95, total: 120_000, basis: "rollup_28d", days: 28 });
		render(<SloFormDialog initial={null} service="checkout" onClose={jest.fn()} onSaved={jest.fn()} />);
		fireEvent.click(screen.getByRole("button", { name: en.SLO_SUGGEST }));
		await waitFor(() => expect(mockApi).toHaveBeenCalledWith(expect.stringContaining("/api/telemetry/slos/suggest?indicator=availability&service=checkout")));
		fireEvent.click(await screen.findByRole("button", { name: en.SLO_SUGGEST_USE(99.95) }));
		expect((screen.getByLabelText(en.SLO_FIELD_TARGET, { exact: false }) as HTMLInputElement).value).toBe("99.95");
	});
});
