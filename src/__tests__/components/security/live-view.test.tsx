/**
 * @jest-environment jsdom
 *
 * SHIELD: one Live view — the direction switch. Each tab shows only for a
 * person who may see that direction; the address picks the tab and the
 * outbound scope; replay links keep opening Inbound. The three views are
 * stubbed here (their own tests cover them).
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import getMessage from "@/constants/messages";

jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockReplace = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: mockReplace }), usePathname: () => "/security/live" }));
jest.mock("@/components/(playground)/security/live/live-connection-map", () => ({ __esModule: true, default: () => <div>inbound view</div> }));
jest.mock("@/components/(playground)/security/live/attack-map", () => ({ __esModule: true, default: () => <div>attack map view</div> }));
jest.mock("@/components/(playground)/security/live/live-both", () => ({ __esModule: true, default: () => <div>both view</div> }));
jest.mock("@/components/(playground)/traffic/live-traffic", () => ({
	__esModule: true,
	default: ({ scope, scopeControl }: { scope: string; scopeControl: React.ReactNode }) => (
		<div>
			<span>{`outbound view: ${scope}`}</span>
			{scopeControl}
		</div>
	),
}));

import LiveView, { LIVE_DIRECTIONS_API } from "@/components/(playground)/security/live/live-view";

const m = getMessage();
let answer: { status: number; body: unknown } | null;
let pending: Promise<void> | null = null;
let calls = 0;

beforeEach(() => {
	mockReplace.mockClear();
	calls = 0;
	pending = null;
	answer = { status: 200, body: { data: { inbound: true, outbound: true } } };
	window.history.replaceState(null, "", "/security/live");
	global.fetch = jest.fn(async (url: string) => {
		expect(url).toBe(LIVE_DIRECTIONS_API);
		calls += 1;
		if (pending) await pending;
		if (!answer) throw new Error("network down");
		const { status, body } = answer;
		return { ok: status < 400, status, json: async () => body } as Response;
	}) as unknown as typeof fetch;
});

const tabs = () => screen.queryAllByRole("tab").map((t) => t.textContent);

describe("Live direction switch", () => {
	it("says it is checking while the directions load", async () => {
		let release: () => void = () => undefined;
		pending = new Promise((r) => (release = r));
		render(<LiveView />);
		expect(screen.getByText(m.LIVE_VIEW_LOADING)).toBeTruthy();
		await act(async () => release());
		expect(await screen.findByText("inbound view")).toBeTruthy();
	});

	it("shows the error and asks again on retry", async () => {
		answer = null;
		render(<LiveView />);
		expect(await screen.findByText("network down")).toBeTruthy();
		answer = { status: 200, body: { data: { inbound: true, outbound: false } } };
		fireEvent.click(screen.getByText(m.SLV_RETRY));
		expect(await screen.findByText("inbound view")).toBeTruthy();
		expect(calls).toBe(2);
	});

	it("gives a person with both permissions every tab, Inbound first", async () => {
		render(<LiveView />);
		expect(await screen.findByText("inbound view")).toBeTruthy();
		expect(tabs()).toEqual([m.LIVE_VIEW_DIRECTIONS.inbound, m.LIVE_VIEW_DIRECTIONS.map, m.LIVE_VIEW_DIRECTIONS.outbound, m.LIVE_VIEW_DIRECTIONS.both]);
		expect(screen.getByRole("tab", { name: m.LIVE_VIEW_DIRECTIONS.inbound }).getAttribute("aria-selected")).toBe("true");
		expect(screen.queryByText(m.LIVE_VIEW_ONE_DIRECTION)).toBeNull();
	});

	it("switches direction and scope, and keeps the address in step", async () => {
		render(<LiveView />);
		await screen.findByText("inbound view");
		fireEvent.click(screen.getByRole("tab", { name: m.LIVE_VIEW_DIRECTIONS.outbound }));
		expect(await screen.findByText("outbound view: organization")).toBeTruthy();
		expect(mockReplace).toHaveBeenLastCalledWith("/security/live?view=outbound&scope=organization", { scroll: false });
		fireEvent.click(screen.getByText(m.LIVE_VIEW_SCOPES.environment));
		expect(await screen.findByText("outbound view: environment")).toBeTruthy();
		expect(mockReplace).toHaveBeenLastCalledWith("/security/live?view=outbound&scope=environment", { scroll: false });
		fireEvent.click(screen.getByRole("tab", { name: m.LIVE_VIEW_DIRECTIONS.both }));
		expect(await screen.findByText("both view")).toBeTruthy();
		expect(mockReplace).toHaveBeenLastCalledWith("/security/live?view=both", { scroll: false });
	});

	it("opens the direction and scope the address names", async () => {
		window.history.replaceState(null, "", "/security/live?view=outbound&scope=environment");
		render(<LiveView />);
		expect(await screen.findByText("outbound view: environment")).toBeTruthy();
	});

	it("opens the attack map from its link and from its tab", async () => {
		window.history.replaceState(null, "", "/security/live?view=map");
		render(<LiveView />);
		expect(await screen.findByText("attack map view")).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.LIVE_VIEW_DIRECTIONS.inbound }));
		expect(await screen.findByText("inbound view")).toBeTruthy();
		fireEvent.click(screen.getByRole("tab", { name: m.LIVE_VIEW_DIRECTIONS.map }));
		expect(await screen.findByText("attack map view")).toBeTruthy();
		expect(mockReplace).toHaveBeenLastCalledWith("/security/live?view=map", { scroll: false });
	});

	it("opens Both from its link", async () => {
		window.history.replaceState(null, "", "/security/live?view=both");
		render(<LiveView />);
		expect(await screen.findByText("both view")).toBeTruthy();
	});

	it("keeps an Inbound replay link opening Inbound", async () => {
		window.history.replaceState(null, "", "/security/live?replay=2026-12-01T00%3A00%3A00.000Z%2C2026-12-01T00%3A10%3A00.000Z&t=4");
		render(<LiveView />);
		expect(await screen.findByText("inbound view")).toBeTruthy();
		expect(mockReplace).not.toHaveBeenCalled();
	});

	it("gives a person who may see only inbound its two tabs, whatever the address asks", async () => {
		answer = { status: 200, body: { data: { inbound: true, outbound: false } } };
		window.history.replaceState(null, "", "/security/live?view=outbound");
		render(<LiveView />);
		expect(await screen.findByText("inbound view")).toBeTruthy();
		expect(tabs()).toEqual([m.LIVE_VIEW_DIRECTIONS.inbound, m.LIVE_VIEW_DIRECTIONS.map]);
		expect(screen.getByText(m.LIVE_VIEW_ONE_DIRECTION)).toBeTruthy();
	});

	it("gives a person who may see only outbound only the Outbound tab", async () => {
		answer = { status: 200, body: { data: { inbound: false, outbound: true } } };
		window.history.replaceState(null, "", "/security/live?view=both");
		render(<LiveView />);
		expect(await screen.findByText("outbound view: organization")).toBeTruthy();
		expect(tabs()).toEqual([m.LIVE_VIEW_DIRECTIONS.outbound]);
	});

	it("says so when the person may see neither direction", async () => {
		answer = { status: 200, body: { data: { inbound: false, outbound: false } } };
		render(<LiveView />);
		expect(await screen.findByText(m.LIVE_VIEW_DENIED)).toBeTruthy();
		expect(tabs()).toEqual([]);
	});

	it("treats a refused directions check as no direction", async () => {
		answer = { status: 403, body: { err: "no" } };
		render(<LiveView />);
		await waitFor(() => expect(screen.getByText(m.LIVE_VIEW_DENIED)).toBeTruthy());
	});
});
