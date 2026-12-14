/**
 * @jest-environment jsdom
 *
 * SHIELD: Edge firewall card (WAF & RASP → Edge instances) — its own states:
 * loading, a load error with retry, empty (no instances, nothing reported, no
 * console listeners), what instances report, and saving (a refused draft is
 * explained before anything is sent; a saved one is sent once, confirmed and
 * reloaded; a refused save says why).
 */

type FetchState = { data: unknown; error: unknown; isLoading: boolean };
const mockLoad = jest.fn();
const mockSave = jest.fn();
let mockLoadState: FetchState = { data: undefined, error: undefined, isLoading: false };
let mockSaving = false;
let mockHookCall = 0;
jest.mock("@/utils/hooks/useFetchWrapper", () => ({
	__esModule: true,
	// The card calls the hook twice per render: first the load, then the save.
	default: () => (mockHookCall++ % 2 === 0 ? { ...mockLoadState, fireRequest: mockLoad } : { data: undefined, error: undefined, isLoading: mockSaving, fireRequest: mockSave }),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { fireEvent, render, screen, within } from "@testing-library/react";
import { toast } from "sonner";
import EdgeFirewallSettings from "@/components/(playground)/collector/edge-firewall-settings";
import * as m from "@/constants/messages/en";
import type { FirewallListener, ReportedFirewall } from "@/lib/platform/edge/firewall";

const listener = (over: Partial<FirewallListener> = {}): FirewallListener => ({ name: "ssh", protocol: "tcp", port: 2222, bind: "", upstream: "10.0.1.20:22", failure: "closed", allowFrom: ["203.0.113.0/24"], idleMinutes: null, maxHours: null, ...over });
const reported = (over: Partial<ReportedFirewall> = {}): ReportedFirewall => ({
	version: "1",
	issues: [],
	listeners: [{ name: "ssh", protocol: "tcp", port: 2222, origin: "console", state: "listening", failure: "closed", rules: 1, consoleRules: true, networkRules: [], identity: false, binding: "", tls: false, active: 2, accepted: 10, refused: 3, unchecked: 0, issue: "" }],
	...over,
});
const view = (over: Record<string, unknown> = {}) => ({ settings: { listeners: [] as FirewallListener[] }, instances: [] as unknown[], ...over });

function renderCard(state: Partial<FetchState>) {
	mockLoadState = { data: undefined, error: undefined, isLoading: false, ...state };
	return render(<EdgeFirewallSettings reloadKey="db_1" />);
}

beforeEach(() => {
	mockLoad.mockReset();
	mockSave.mockReset();
	(toast.success as jest.Mock).mockReset();
	mockSaving = false;
	mockHookCall = 0;
});

describe("EdgeFirewallSettings", () => {
	// SHIELD: Edge firewall rules — on the Edge screen the card is read only, reads the old route and leads to Rules.
	it("read only: reads the old route, offers no change, and links to Protection settings", () => {
		mockLoadState = { data: view({ settings: { listeners: [listener()] } }), error: undefined, isLoading: false };
		render(<EdgeFirewallSettings reloadKey="db_1" readOnly />);
		expect(mockLoad).toHaveBeenCalledWith({ requestType: "GET", url: "/api/edge/firewall" });
		expect(screen.getByText(m.SR_MOVED_BANNER_LISTENERS)).toBeTruthy();
		expect(screen.getByText(m.SR_MOVED_OPEN_SETTINGS).closest("a")?.getAttribute("href")).toBe("/security/rules?tab=settings&section=edge_firewall");
		expect(screen.queryByText(m.EFW_SAVE)).toBeNull();
		expect(screen.queryByText(m.EFW_ADD)).toBeNull();
		expect(screen.queryByText(m.EFW_SIGN_IN_CA_ROTATE)).toBeNull();
		expect((screen.getByLabelText(m.EFW_NAME) as HTMLInputElement).disabled).toBe(true);
	});

	it("loading: asks for the environment's firewall and shows a placeholder, no form", () => {
		const { container } = renderCard({ isLoading: true });
		expect(mockLoad).toHaveBeenCalledWith({ requestType: "GET", url: "/api/security/rules/edge-listeners" });
		expect(screen.getByText(m.EFW_TITLE)).toBeTruthy();
		expect(container.querySelector(".animate-pulse")).toBeTruthy();
		expect(screen.queryByText(m.EFW_SAVE)).toBeNull();
		expect(screen.queryByText(m.EFW_LOAD_FAILED)).toBeNull();
	});

	it("error: says it could not load and retries on request", () => {
		renderCard({ error: "boom" });
		expect(screen.getByText(m.EFW_LOAD_FAILED)).toBeTruthy();
		expect(screen.queryByText(m.EFW_SAVE)).toBeNull();
		mockLoad.mockClear();
		fireEvent.click(screen.getByText(m.EDGE_RETRY));
		expect(mockLoad).toHaveBeenCalledWith({ requestType: "GET", url: "/api/security/rules/edge-listeners" });
	});

	it("empty: no Edge instances, and no console listeners yet", () => {
		renderCard({ data: view() });
		expect(screen.getByText(m.EFW_NO_INSTANCES)).toBeTruthy();
		expect(screen.getByText(m.EFW_CONSOLE_EMPTY)).toBeTruthy();
		expect(screen.queryAllByRole("group")).toHaveLength(0);
	});

	it("empty: instances that report no firewall say so", () => {
		renderCard({ data: view({ instances: [{ id: "e1", name: "edge-1", status: "active", version: "1.2.0", firewall: null }] }) });
		expect(screen.getByText(m.EFW_NONE_REPORTED)).toBeTruthy();
	});

	it("reported: each instance's listeners, state and issues, stale instances marked", () => {
		renderCard({
			data: view({
				instances: [
					{ id: "e1", name: "edge-1", status: "active", version: "1.2.0", firewall: reported({ issues: ["Port 2222 is already in use."] }) },
					{ id: "e2", name: "edge-2", status: "stale", version: "1.2.0", firewall: reported({ listeners: [] }) },
				],
			}),
		});
		const section = screen.getByRole("region", { name: m.EFW_REPORTED_TITLE });
		expect(within(section).getByText("edge-1")).toBeTruthy();
		expect(within(section).getByText(m.EFW_STATE.listening)).toBeTruthy();
		expect(within(section).getByRole("alert").textContent).toBe("Port 2222 is already in use.");
		expect(within(section).getByText(m.EFW_STALE)).toBeTruthy();
		expect(within(section).getByText(m.EFW_NO_LISTENERS)).toBeTruthy();
	});

	it("saved: sends the listeners once, confirms and reloads", () => {
		renderCard({ data: view({ settings: { listeners: [listener()] } }) });
		expect(screen.getAllByRole("group")).toHaveLength(1);
		mockSave.mockImplementation(({ successCb }: { successCb: (r: unknown) => void }) => successCb({ settings: { listeners: [listener()] } }));
		mockLoad.mockClear();
		fireEvent.click(screen.getByText(m.EFW_SAVE));
		expect(mockSave).toHaveBeenCalledTimes(1);
		const call = mockSave.mock.calls[0][0];
		expect(call).toMatchObject({ requestType: "PUT", url: "/api/security/rules/edge-listeners" });
		expect(JSON.parse(call.body)).toEqual({ listeners: [listener()] });
		expect((toast.success as jest.Mock)).toHaveBeenCalledWith(m.EFW_SAVED);
		expect(mockLoad).toHaveBeenCalled();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("an invalid draft is explained and never sent", () => {
		renderCard({ data: view() });
		fireEvent.click(screen.getByText(m.EFW_ADD));
		expect(screen.getAllByRole("group")).toHaveLength(1);
		// A new listener has no name or upstream yet.
		fireEvent.click(screen.getByText(m.EFW_SAVE));
		expect(mockSave).not.toHaveBeenCalled();
		expect(screen.getByRole("alert").textContent).toMatch(/\S/);
	});

	it("a refused save says why; removing a listener takes it out of the form", () => {
		renderCard({ data: view({ settings: { listeners: [listener(), listener({ name: "dns", protocol: "udp", port: 53, upstream: "10.0.1.53:53" })] } }) });
		mockSave.mockImplementation(({ failureCb }: { failureCb: (e?: string) => void }) => failureCb("You may not change the Edge firewall."));
		fireEvent.click(screen.getByText(m.EFW_SAVE));
		expect(screen.getByRole("alert").textContent).toBe("You may not change the Edge firewall.");
		expect((toast.success as jest.Mock)).not.toHaveBeenCalled();
		fireEvent.click(screen.getByLabelText(m.EFW_REMOVE_LABEL("dns")));
		expect(screen.getAllByRole("group")).toHaveLength(1);
	});

	it("while saving, the form is disabled", () => {
		mockSaving = true;
		renderCard({ data: view({ settings: { listeners: [listener()] } }) });
		expect((screen.getByText(m.EFW_SAVE).closest("button") as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByText(m.EFW_ADD).closest("button") as HTMLButtonElement).disabled).toBe(true);
		expect((screen.getByLabelText(m.EFW_NAME) as HTMLInputElement).disabled).toBe(true);
	});
});
