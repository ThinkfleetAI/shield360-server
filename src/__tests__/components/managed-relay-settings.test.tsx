/**
 * @jest-environment jsdom
 *
 * SHIELD: managed relay — Settings: loading, error with retry, not connected
 * (the connection form), connected and off (switch, opt-ins, preview of
 * exactly what is sent), on (Stop now), the install-wide kill switch, and
 * the operator console's queue (loading, the MFA refusal, empty, rows).
 */
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams("") }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ children, href, className }: { children: React.ReactNode; href: string; className?: string }) => <a href={href} className={className}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import ManagedRelaySettings from "@/components/(playground)/managed/managed-relay-settings";
import OpsQueue from "@/components/ops/ops-queue";
import * as m from "@/constants/messages/en";

type Reply = { status: number; body: unknown };
function stubFetch(...replies: Reply[]) {
	const queue = [...replies];
	const fn: jest.Mock = jest.fn(async () => {
		const next = queue.length > 1 ? queue.shift()! : queue[0];
		return { ok: next.status < 400, status: next.status, json: async () => next.body } as Response;
	});
	(global as unknown as { fetch: typeof fn }).fetch = fn;
	return fn;
}

const status = (over: Record<string, unknown> = {}) => ({
	connected: true,
	enabled: false,
	switchedOff: false,
	consoleHost: "ops.shield360.ai",
	customerId: "cust_a",
	keyFingerprint: "abcd1234abcd1234",
	consoleKeyFingerprint: "ffff0000ffff0000",
	keyPinned: false,
	optIns: [],
	lastSentAt: null,
	lastAttemptAt: null,
	lastError: null,
	nextAttemptAt: null,
	inbound: { applied: 0, refused: 0, last: [] },
	availableOptIns: ["titles", "assetNames", "notes"],
	fields: [],
	...over,
});

describe("relay settings", () => {
	it("shows loading, then an error with retry", async () => {
		const fetchFn: jest.Mock = stubFetch({ status: 500, body: { err: "boom" } });
		render(<ManagedRelaySettings />);
		expect(screen.getByText(m.MANAGED_RELAY_LOADING)).toBeTruthy();
		await screen.findByText(m.MANAGED_RELAY_LOAD_FAILED);
		fireEvent.click(screen.getByText(m.CONTROLS_RETRY));
		await waitFor(() => expect(fetchFn).toHaveBeenCalledTimes(2));
	});

	it("offers the connection form when not connected, with Connect disabled until a string is pasted", async () => {
		const fetchFn: jest.Mock = stubFetch({ status: 200, body: { data: status({ connected: false }) } });
		render(<ManagedRelaySettings />);
		await screen.findByText(m.MANAGED_RELAY_NOT_CONNECTED);
		const connect = screen.getByText(m.MANAGED_RELAY_CONNECT).closest("button")!;
		expect(connect.disabled).toBe(true);
		fireEvent.change(screen.getByLabelText(m.MANAGED_RELAY_CONNECTION_LABEL), { target: { value: "S360C1.abc" } });
		expect(connect.disabled).toBe(false);
		fetchFn.mockClear();
		await act(async () => {
			fireEvent.click(connect);
		});
		expect(fetchFn.mock.calls[0][0]).toBe("/api/managed/relay/connect");
		expect(JSON.parse(String((fetchFn.mock.calls[0] as unknown[])[1] && ((fetchFn.mock.calls[0] as unknown[])[1] as RequestInit).body))).toEqual({ connection: "S360C1.abc" });
	});

	it("shows a connected relay switched off, its opt-ins and the preview of what is sent", async () => {
		const fetchFn: jest.Mock = stubFetch({ status: 200, body: { data: status() } });
		render(<ManagedRelaySettings />);
		await screen.findByText(m.MANAGED_RELAY_OFF);
		expect(screen.queryByText(m.MANAGED_RELAY_STOP_NOW)).toBeNull();
		expect(screen.getByText("ops.shield360.ai")).toBeTruthy();
		const save = screen.getByText(m.MANAGED_RELAY_OPT_INS_SAVE).closest("button")!;
		expect(save.disabled).toBe(true);
		fireEvent.click(screen.getByText(m.MANAGED_RELAY_OPT_IN_LABEL.titles));
		expect(save.disabled).toBe(false);
		stubFetch({ status: 200, body: { data: { batch: { summary: { alerts: [{ id: "al_1" }], funnel: { windowDays: 30 } } }, bytes: 2048, optIns: ["titles"] } } });
		await act(async () => {
			fireEvent.click(screen.getByText(m.MANAGED_RELAY_PREVIEW));
		});
		expect(String((global.fetch as jest.Mock).mock.calls[0][0])).toBe("/api/managed/relay/preview?optIns=titles");
		await screen.findByText(m.MANAGED_RELAY_SECTION_COUNT(m.MANAGED_RELAY_SECTION_NAMES.alerts, 1));
		expect(screen.getByText(m.MANAGED_RELAY_PREVIEW_SIZE(2048))).toBeTruthy();
		expect(fetchFn).toHaveBeenCalled();
	});

	it("offers Stop now when on, and sends enabled false", async () => {
		const fetchFn: jest.Mock = stubFetch({ status: 200, body: { data: status({ enabled: true, keyPinned: true, lastSentAt: "2026-12-01T12:00:00.000Z" }) } });
		render(<ManagedRelaySettings />);
		const stop = await screen.findByText(m.MANAGED_RELAY_STOP_NOW);
		fetchFn.mockClear();
		await act(async () => {
			fireEvent.click(stop);
		});
		expect(fetchFn.mock.calls[0][0]).toBe("/api/managed/relay");
		expect(((fetchFn.mock.calls[0] as unknown[])[1] as RequestInit).method).toBe("PUT");
		expect(JSON.parse(String(((fetchFn.mock.calls[0] as unknown[])[1] as RequestInit).body))).toEqual({ enabled: false });
	});

	it("says when the install-wide kill switch is set and does not offer to turn it on", async () => {
		stubFetch({ status: 200, body: { data: status({ switchedOff: true }) } });
		render(<ManagedRelaySettings />);
		await screen.findByText(m.MANAGED_RELAY_SWITCHED_OFF);
		expect((screen.getByRole("switch") as HTMLButtonElement).disabled).toBe(true);
	});
});

describe("operator queue", () => {
	const item = { id: "it_1", customerId: "cust_a", customerName: "Acme", tier: "guard", kind: "alert", ref: "al_1", severity: "critical", status: "open", detail: "firing", title: "Alert", environmentId: null, openedAt: "2026-12-01T11:00:00.000Z", dueAt: "2026-12-01T11:30:00.000Z", due: { kind: "overdue", minutes: 30 }, assigneeUserId: null, assigneeName: null };
	const data = (items: unknown[]) => ({ items, facets: { severity: { critical: items.length }, kind: { alert: items.length }, customer: { cust_a: items.length } }, viewer: { name: "Ana", admin: false } });

	it("explains the MFA refusal", async () => {
		stubFetch({ status: 403, body: { err: "x", code: "mfa_required" } });
		render(<OpsQueue customerNames={{}} />);
		await screen.findByText(m.OPS_MFA_REQUIRED);
	});

	it("shows the empty state", async () => {
		stubFetch({ status: 200, body: { data: data([]) } });
		render(<OpsQueue customerNames={{}} />);
		await screen.findByText(m.OPS_QUEUE_EMPTY);
	});

	it("lists items with the customer, the SLA clock, and Take; a facet filters the list", async () => {
		const fetchFn: jest.Mock = stubFetch({ status: 200, body: { data: data([item]) } });
		render(<OpsQueue customerNames={{ cust_a: "Acme" }} initialCustomerId="cust_a" />);
		await screen.findByText(m.OPS_DUE_OVERDUE(m.MANAGED_DURATION(30)));
		expect(String(fetchFn.mock.calls[0][0])).toBe("/api/ops/queue?customerId=cust_a");
		expect(screen.getByRole("link", { name: "Acme" }).getAttribute("href")).toBe("/ops/customers/cust_a");
		expect(screen.getByText(m.OPS_TAKE)).toBeTruthy();
		await act(async () => {
			fireEvent.click(screen.getAllByText(m.OPS_SEVERITY.critical)[0]);
		});
		await waitFor(() => expect(fetchFn.mock.calls.some((c) => String(c[0]).includes("severity=critical"))).toBe(true));
	});
});
