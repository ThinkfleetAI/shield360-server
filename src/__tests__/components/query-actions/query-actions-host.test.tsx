/** @jest-environment jsdom */
// SHIELD: query actions — "Create alert rule" and "Add to dashboard" show in
// the filter bar and the detail panel's action slot, are disabled with the
// reason when the role does not allow them, open the rules form prefilled
// from the query, and add a panel built from the clauses.
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import FilterBar from "@/components/(playground)/filter-bar/filter-bar";
import { FilterBarProvider, useFilterBar } from "@/components/(playground)/filter-bar/filter-bar-context";
import DetailSidePanel from "@/components/(playground)/detail-panel/detail-side-panel";
import QueryActionsHost from "@/components/(playground)/query-actions/query-actions-host";
import { useRootStore } from "@/store";
import * as en from "@/constants/messages/en";
import { queryFromPrefillParams } from "@/lib/platform/query-actions/alert-draft";
import { queryRuleDraftFromLocation } from "@/components/(playground)/alerts/query-rule-prefill";
import type { FilterClause } from "@/lib/platform/filter-query/model";

const push = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push, replace: jest.fn() }), usePathname: () => "/logs" }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const BOARD = "0b9a4d6c-4c1e-4c4a-9d8e-0f3a1c2b3d4e";
const service: FilterClause = { scope: "field", key: "service", op: "is", values: ["checkout"] };
let access: Record<string, boolean>;
const fetchMock = jest.fn(async (url: string, init?: RequestInit) => {
	if (url === "/api/telemetry/query-actions") return { ok: true, json: async () => access };
	if (url === "/api/manage-dashboard/board") return { ok: true, json: async () => ({ data: [{ id: BOARD, title: "Checkout" }] }) };
	if (url === "/api/telemetry/query-actions/dashboard-panel") return { ok: true, json: async () => ({ data: { boardId: BOARD, boardTitle: "Checkout", widgetId: "w" }, body: init?.body }) };
	return { ok: true, json: async () => ({}) };
});

beforeEach(() => {
	push.mockReset();
	fetchMock.mockClear();
	global.fetch = fetchMock as unknown as typeof fetch;
	access = { createAlertRule: true, createDashboard: true, updateDashboard: true };
	act(() => {
		useRootStore.getState().filter.updateFilter("selectedConfig", {}, { clearFilter: true });
		useRootStore.getState().filter.updateFilter("selectedConfig", { filterClauses: [service] });
		useRootStore.getState().filter.updateFilter("timeLimit.type", "24H");
	});
});

function Panel() {
	const bar = useFilterBar();
	return <DetailSidePanel open title="line" tabs={[{ id: "body", label: "Body", content: <p>b</p> }]} onClose={() => undefined} query={bar?.query} record={{ Body: "b" }} />;
}

async function renderList(signal: "logs" | "traces" | "metrics" = "logs") {
	await act(async () => {
		render(
			<FilterBarProvider signal={signal}>
				<FilterBar />
				<QueryActionsHost />
				<Panel />
			</FilterBarProvider>
		);
	});
}

it("shows both actions in the bar and in the detail panel", async () => {
	await renderList();
	expect(screen.getAllByRole("button", { name: en.QUERY_ACTION_CREATE_ALERT })).toHaveLength(2);
	expect(screen.getAllByRole("button", { name: en.QUERY_ACTION_ADD_TO_DASHBOARD })).toHaveLength(2);
});

it("offers neither on metrics", async () => {
	await renderList("metrics");
	expect(screen.queryByRole("button", { name: en.QUERY_ACTION_CREATE_ALERT })).toBeNull();
});

it("opens the rules form prefilled from the query", async () => {
	await renderList();
	fireEvent.click(screen.getAllByRole("button", { name: en.QUERY_ACTION_CREATE_ALERT })[0]);
	expect(push).toHaveBeenCalledTimes(1);
	const href = String(push.mock.calls[0][0]);
	expect(href.startsWith("/alerts/rules?")).toBe(true);
	expect(queryFromPrefillParams(new URLSearchParams(href.split("?")[1]))).toEqual({ signal: "logs", state: { clauses: [service], time: { type: "24H" } } });

	// The rules page reads it once and takes it off the address.
	window.history.pushState({}, "", href);
	const draft = queryRuleDraftFromLocation();
	expect(draft).toEqual(expect.objectContaining({ type: "log_health", params: expect.objectContaining({ clauses: [service] }) }));
	expect(window.location.search).toBe("");
	expect(queryRuleDraftFromLocation()).toBeNull();
});

describe("permission gating", () => {
	it("disables both with the reason when the role allows neither, and does nothing on click", async () => {
		access = { createAlertRule: false, createDashboard: false, updateDashboard: false };
		await renderList();
		const [alert] = screen.getAllByRole("button", { name: en.QUERY_ACTION_CREATE_ALERT });
		const [dashboard] = screen.getAllByRole("button", { name: en.QUERY_ACTION_ADD_TO_DASHBOARD });
		expect(alert.getAttribute("aria-disabled")).toBe("true");
		expect(alert.getAttribute("title")).toBe(en.QUERY_ACTION_ALERT_DENIED);
		expect(dashboard.getAttribute("title")).toBe(en.QUERY_ACTION_DASHBOARD_UPDATE_DENIED);
		fireEvent.click(alert);
		fireEvent.click(dashboard);
		expect(push).not.toHaveBeenCalled();
		expect(screen.queryByRole("dialog", { name: en.QUERY_ACTION_PANEL_TITLE })).toBeNull();
	});

	it("disables them while the role is being checked, and when the check fails", async () => {
		fetchMock.mockImplementationOnce(async () => ({ ok: false, json: async () => ({}) }) as never);
		await renderList();
		await waitFor(() => expect(screen.getAllByRole("button", { name: en.QUERY_ACTION_CREATE_ALERT })[0].getAttribute("title")).toBe(en.QUERY_ACTION_ALERT_DENIED));
	});

	it("lets a role that may change but not create dashboards add only to an existing one", async () => {
		access = { createAlertRule: true, createDashboard: false, updateDashboard: true };
		await renderList();
		await act(async () => {
			fireEvent.click(screen.getAllByRole("button", { name: en.QUERY_ACTION_ADD_TO_DASHBOARD })[0]);
		});
		expect((screen.getByRole("radio", { name: en.QUERY_ACTION_PANEL_NEW }) as HTMLInputElement).disabled).toBe(true);
		expect((screen.getByRole("radio", { name: en.QUERY_ACTION_PANEL_EXISTING }) as HTMLInputElement).disabled).toBe(false);
		expect(screen.getByText(en.QUERY_ACTION_DASHBOARD_CREATE_DENIED)).toBeTruthy();
	});
});

it("adds a panel from the clauses to an existing dashboard", async () => {
	await renderList();
	await act(async () => {
		fireEvent.click(screen.getAllByRole("button", { name: en.QUERY_ACTION_ADD_TO_DASHBOARD })[0]);
	});
	expect(screen.getAllByText("Service is checkout").some((el) => el.tagName === "LI")).toBe(true);
	await waitFor(() => expect((screen.getByRole("combobox", { name: en.QUERY_ACTION_PANEL_EXISTING }) as HTMLSelectElement).value).toBe(BOARD));
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.QUERY_ACTION_PANEL_ADD }));
	});
	const call = fetchMock.mock.calls.find((c) => c[0] === "/api/telemetry/query-actions/dashboard-panel")!;
	expect(JSON.parse(String(call[1]!.body))).toEqual({ signal: "logs", clauses: [service], title: "Log lines: Service is checkout", board: { kind: "existing", id: BOARD } });
	expect(await screen.findByRole("link", { name: en.QUERY_ACTION_PANEL_OPEN })).toHaveProperty("href", expect.stringContaining(`/d/${BOARD}`));
});

it("says why a panel could not be added", async () => {
	await renderList();
	fetchMock.mockImplementation(async (url: string) => {
		if (url === "/api/manage-dashboard/board") return { ok: true, json: async () => ({ data: [] }) } as never;
		if (url === "/api/telemetry/query-actions/dashboard-panel") return { ok: false, json: async () => ({ err: en.QUERY_ACTION_PANEL_UNSAFE_VALUE }) } as never;
		return { ok: true, json: async () => access } as never;
	});
	await act(async () => {
		fireEvent.click(screen.getAllByRole("button", { name: en.QUERY_ACTION_ADD_TO_DASHBOARD })[0]);
	});
	// With no dashboards yet, a new one is the destination.
	await waitFor(() => expect((screen.getByRole("radio", { name: en.QUERY_ACTION_PANEL_NEW }) as HTMLInputElement).checked).toBe(true));
	fireEvent.change(screen.getByRole("textbox", { name: en.QUERY_ACTION_PANEL_NEW_NAME }), { target: { value: "Triage" } });
	await act(async () => {
		fireEvent.click(screen.getByRole("button", { name: en.QUERY_ACTION_PANEL_ADD }));
	});
	expect((await screen.findByRole("alert")).textContent).toBe(en.QUERY_ACTION_PANEL_UNSAFE_VALUE);
});
