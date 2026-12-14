/**
 * @jest-environment jsdom
 *
 * SHIELD: the alert-silence screens' states — maintenance windows (forbidden,
 * failed with retry, empty, a list, read-only), the routing explain (an alert
 * picked in the inbox is explained at once, with each rule's reason), and the
 * inbox's silence badges and bulk bar.
 */

const mockParams = { value: new URLSearchParams() };
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => mockParams.value,
	usePathname: () => "/alerts/maintenance",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AlertMaintenance from "@/components/(playground)/alerts/maintenance";
import RoutingExplain from "@/components/(playground)/alerts/routing-explain";
import AlertsInbox from "@/components/(playground)/alerts/inbox";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | (() => Reply)> = {};
let calls: { url: string; method: string; body: unknown }[] = [];

const META = (canManage: boolean) => ({
	status: 200,
	body: {
		data: {
			canManage,
			email: { available: true, transport: "ses", reason: null },
			slackApp: false,
			teamsBot: false,
			ruleTypes: [],
			kinds: [{ kind: "budget.exceeded", source: "event", defaultSeverity: "critical", description: "Over budget" }],
		},
	},
});

const WINDOW = {
	id: "mw_1",
	name: "Patch night",
	reason: "OS patching",
	enabled: true,
	schedule: "weekly",
	startsAt: null,
	endsAt: null,
	weekdays: [6],
	startTime: "22:00",
	endTime: "06:00",
	timeZone: "Europe/London",
	scope: "project",
	ruleIds: [],
	kinds: [],
	notifyCritical: true,
	createdByEmail: "ops@a.example",
	createdAt: "2026-10-12T12:00:00Z",
	updatedAt: "2026-10-12T12:00:00Z",
	active: false,
	activeUntil: null,
	nextStart: "2026-10-17T21:00:00Z",
};

beforeEach(() => {
	mockParams.value = new URLSearchParams();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	calls = [];
	routes = { "/api/alerting/meta": META(true), "/api/alerting/rules": { status: 200, body: { data: [] } } };
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const path = String(url).split("?")[0];
		calls.push({ url: String(url), method: init?.method || "GET", body: init?.body ? JSON.parse(String(init.body)) : undefined });
		const entry = routes[`${init?.method || "GET"} ${path}`] || routes[path];
		const reply = typeof entry === "function" ? entry() : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

describe("maintenance windows", () => {
	it("says so when the role does not include alerts", async () => {
		routes["/api/alerting/maintenance"] = { status: 403, body: { err: "Your role does not allow this: view alerts." } };
		render(<AlertMaintenance />);
		expect(await screen.findByText(/view alerts/)).toBeInTheDocument();
	});

	it("shows a failure with a retry that reads again", async () => {
		let attempt = 0;
		routes["/api/alerting/maintenance"] = () => (attempt++ ? { status: 200, body: { data: [] } } : { status: 500, body: { err: "Broken" } });
		render(<AlertMaintenance />);
		fireEvent.click(await screen.findByRole("button", { name: m.ALERTS_RETRY }));
		expect(await screen.findByText(m.ALERTS_MAINTENANCE_EMPTY)).toBeInTheDocument();
	});

	it("shows the empty state with an add button for managers", async () => {
		routes["/api/alerting/maintenance"] = { status: 200, body: { data: [] } };
		render(<AlertMaintenance />);
		expect(await screen.findByText(m.ALERTS_MAINTENANCE_EMPTY)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.ALERTS_MAINTENANCE_ADD })).toBeInTheDocument();
	});

	it("lists windows with their schedule, reason and author, and no controls for a reader", async () => {
		routes["/api/alerting/meta"] = META(false);
		routes["/api/alerting/maintenance"] = { status: 200, body: { data: [WINDOW] } };
		render(<AlertMaintenance />);
		expect(await screen.findByText("Patch night")).toBeInTheDocument();
		expect(screen.getByText(/Every Sat, 22:00–06:00 \(Europe\/London\)/)).toBeInTheDocument();
		expect(screen.getByText(/OS patching — ops@a.example/)).toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_MAINTENANCE_CRITICAL_THROUGH)).toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_READ_ONLY)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.ALERTS_MAINTENANCE_ADD })).toBeNull();
		expect(screen.getByRole("switch")).toBeDisabled();
	});
});

describe("routing explain", () => {
	it("explains an alert picked in the inbox at once, with each rule's reason", async () => {
		mockParams.value = new URLSearchParams("alert=evt_1");
		routes["POST /api/alerting/explain"] = {
			status: 200,
			body: {
				data: {
					at: "2026-10-16T12:00:00Z",
					event: { alertId: "evt_1", kind: "budget.exceeded", severity: "critical", projectId: "proj_a" },
					channelIds: [],
					rules: [
						{
							ruleId: "r1",
							name: "Budgets to Slack",
							type: "event",
							enabled: true,
							matched: true,
							outcome: "held",
							deferredUntil: null,
							reasons: [{ code: "maintenance", message: 'Maintenance window "Patch night" is on.' }],
							channels: [{ id: "chn_a", name: "Ops", type: "slack", enabled: true }],
							escalation: null,
						},
					],
				},
			},
		};
		render(<RoutingExplain />);
		expect(await screen.findByText(/Patch night/)).toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_ROUTING_OUTCOME.held)).toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_ROUTING_SUMMARY_NONE("budget.exceeded"))).toBeInTheDocument();
		expect(calls.find((c) => c.method === "POST")?.body).toEqual({ alertId: "evt_1" });
		// Sending for real asks first.
		fireEvent.click(screen.getByRole("button", { name: m.ALERTS_ROUTING_SEND("Ops") }));
		expect(await screen.findByText(m.ALERTS_ROUTING_SEND_CONFIRM)).toBeInTheDocument();
		expect(calls.some((c) => c.url.includes("/explain/send"))).toBe(false);
	});

	it("shows a failure", async () => {
		routes["POST /api/alerting/explain"] = { status: 400, body: { err: "Choose a kind of alert, or enter an alert id." } };
		render(<RoutingExplain />);
		fireEvent.click(await screen.findByRole("button", { name: m.ALERTS_ROUTING_EXPLAIN }));
		expect(await screen.findByText(/Choose a kind of alert/)).toBeInTheDocument();
	});
});

describe("inbox silences", () => {
	const ALERT = {
		id: "evt_1",
		kind: "budget.exceeded",
		severity: "warning",
		status: "firing",
		title: "Over budget",
		body: null,
		link: null,
		ruleId: null,
		projectId: "proj_a",
		occurrences: 1,
		value: null,
		attributes: {},
		firedAt: "2026-10-16T12:00:00Z",
		lastSeenAt: "2026-10-16T12:00:00Z",
		resolvedAt: null,
		acknowledgedAt: null,
		acknowledgedByEmail: null,
		snoozedUntil: "2099-01-01T00:00:00Z",
		inMaintenance: true,
		flapping: false,
		escalatedAt: null,
		deliveries: { sent: 0, pending: 0, failed: 0 },
	};

	it("badges a snoozed alert in maintenance, and acts on the selected ones in bulk", async () => {
		routes["/api/alerting/events"] = { status: 200, body: { data: { items: [ALERT], nextCursor: null, counts: { open: 1, acknowledged: 0 } } } };
		routes["POST /api/alerting/events/bulk"] = { status: 200, body: { data: { items: [ALERT], missing: 0 } } };
		render(<AlertsInbox />);
		expect(await screen.findByText(m.ALERTS_IN_MAINTENANCE)).toBeInTheDocument();
		expect(screen.getByText(/Snoozed until/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("checkbox", { name: m.ALERTS_SELECT("Over budget") }));
		const bar = await screen.findByRole("region", { name: m.ALERTS_BULK_LABEL });
		fireEvent.click(bar.querySelector("button")!);
		await waitFor(() => expect(calls.find((c) => c.url.includes("/events/bulk"))?.body).toEqual({ action: "acknowledge", ids: ["evt_1"] }));
	});
});
