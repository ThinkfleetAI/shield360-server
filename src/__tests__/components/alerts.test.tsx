/**
 * @jest-environment jsdom
 *
 * The Alerts screens' states: loading, forbidden, failed (with retry), empty,
 * and a list — and that a role without alerts.manage gets no controls.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(),
	usePathname: () => "/alerts",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
// SHIELD: the AI analyst's findings render markdown; the ESM package is not needed here.
jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import AlertsInbox from "@/components/(playground)/alerts/inbox";
import AlertChannels from "@/components/(playground)/alerts/channels";
import AlertRules from "@/components/(playground)/alerts/rules";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();

type Reply = { status: number; body: unknown };
let routes: Record<string, Reply | (() => Reply)> = {};

const META = (canManage: boolean, emailAvailable = true, slackApp = false, teamsBot = false) => ({
	status: 200,
	body: {
		data: {
			canManage,
			email: { available: emailAvailable, transport: emailAvailable ? "ses" : null, reason: emailAvailable ? null : "no_transport" },
			slackApp,
			teamsBot,
			ruleTypes: [{ type: "spend_over", kind: "spend.threshold", defaultSeverity: "warning", defaults: { amount: 1000, windowHours: 24 } }],
			kinds: [],
		},
	},
});

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = { "/api/alerting/meta": META(true), "/api/alerting/connections": { status: 200, body: { data: [] } } };
	global.fetch = jest.fn(async (url: string) => {
		const path = String(url).split("?")[0];
		const entry = routes[path];
		const reply = typeof entry === "function" ? entry() : entry || { status: 404, body: {} };
		return { ok: reply.status < 400, status: reply.status, json: async () => reply.body } as Response;
	}) as unknown as typeof fetch;
});

const ALERT = {
	id: "evt_1",
	kind: "spend.threshold",
	severity: "critical",
	status: "firing",
	title: "AI spend is over $100",
	body: null,
	link: "/costs",
	ruleId: "r1",
	projectId: "proj_a",
	occurrences: 1,
	value: 150,
	attributes: {},
	firedAt: "2026-09-27T12:00:00Z",
	lastSeenAt: "2026-09-27T12:00:00Z",
	resolvedAt: null,
	acknowledgedAt: null,
	acknowledgedByEmail: null,
	deliveries: { sent: 1, pending: 0, failed: 0 },
};

describe("inbox", () => {
	it("says so when the role does not include alerts", async () => {
		routes["/api/alerting/events"] = { status: 403, body: { err: "Your role does not allow this: view alerts. Ask an administrator." } };
		render(<AlertsInbox />);
		expect(await screen.findByText(/view alerts/)).toBeInTheDocument();
	});

	it("shows a failure with a retry that reads again", async () => {
		let calls = 0;
		routes["/api/alerting/events"] = () => (++calls === 1 ? { status: 500, body: { err: m.ALERT_REQUEST_FAILED } } : { status: 200, body: { data: { items: [], nextCursor: null, counts: { open: 0, acknowledged: 0 } } } });
		render(<AlertsInbox />);
		fireEvent.click(await screen.findByRole("button", { name: m.ALERTS_RETRY }));
		expect(await screen.findByText(m.ALERTS_EMPTY_OPEN)).toBeInTheDocument();
	});

	it("lists alerts with a link to the source and an acknowledge button for managers", async () => {
		routes["/api/alerting/events"] = { status: 200, body: { data: { items: [ALERT], nextCursor: null, counts: { open: 1, acknowledged: 0 } } } };
		render(<AlertsInbox />);
		expect(await screen.findByText(ALERT.title)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.ALERTS_OPEN_SOURCE })).toHaveAttribute("href", "/costs");
		await waitFor(() => expect(screen.getByRole("button", { name: m.ALERTS_ACKNOWLEDGE })).toBeInTheDocument());
	});

	it("gives a read-only role no acknowledge button, and says why", async () => {
		routes["/api/alerting/meta"] = META(false);
		routes["/api/alerting/events"] = { status: 200, body: { data: { items: [ALERT], nextCursor: null, counts: { open: 1, acknowledged: 0 } } } };
		render(<AlertsInbox />);
		expect(await screen.findByText(ALERT.title)).toBeInTheDocument();
		expect(await screen.findByText(m.ALERTS_READ_ONLY)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.ALERTS_ACKNOWLEDGE })).not.toBeInTheDocument();
	});
});

// SHIELD: the AI analyst's investigation under each alert.
describe("inbox investigations", () => {
	const events = { status: 200, body: { data: { items: [ALERT], nextCursor: null, counts: { open: 1, acknowledged: 0 } } } };

	it("shows each alert's investigation, asked for in one request", async () => {
		routes["/api/alerting/events"] = events;
		routes["/api/analyst/investigations"] = {
			status: 200,
			body: { data: { canManage: true, items: [{ alertId: "evt_1", status: "pending", reason: null, trigger: "auto", queuedAt: "2026-09-27T12:00:00Z", finishedAt: null, finding: null }] } },
		};
		render(<AlertsInbox />);
		expect(await screen.findByText(m.ANALYST_INVESTIGATION_PENDING)).toBeInTheDocument();
		const asked = (global.fetch as jest.Mock).mock.calls.map(([u]) => String(u)).filter((u) => u.startsWith("/api/analyst/investigations"));
		expect(asked).toEqual(["/api/analyst/investigations?alertIds=evt_1"]);
	});

	it("shows no panel to a role that may not read findings", async () => {
		routes["/api/alerting/events"] = events;
		routes["/api/analyst/investigations"] = { status: 403, body: { err: "Your role does not allow this." } };
		render(<AlertsInbox />);
		expect(await screen.findByText(ALERT.title)).toBeInTheDocument();
		await waitFor(() => expect((global.fetch as jest.Mock).mock.calls.some(([u]) => String(u).startsWith("/api/analyst/investigations"))).toBe(true));
		expect(screen.queryByText(m.ANALYST_INVESTIGATION)).not.toBeInTheDocument();
	});
});

describe("rules and channels", () => {
	it("show how to start when there are none", async () => {
		routes["/api/alerting/rules"] = { status: 200, body: { data: [] } };
		routes["/api/alerting/channels"] = { status: 200, body: { data: [] } };
		const { unmount } = render(<AlertRules />);
		expect(await screen.findByText(m.ALERTS_RULES_EMPTY)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.ALERTS_RULES_ADD })).toBeInTheDocument();
		unmount();
		render(<AlertChannels />);
		expect(await screen.findByText(m.ALERTS_CHANNELS_EMPTY)).toBeInTheDocument();
	});

	it("say when email is not set up, and show channels by their masked hint only", async () => {
		routes["/api/alerting/meta"] = META(true, false);
		routes["/api/alerting/channels"] = {
			status: 200,
			body: {
				data: [
					{ id: "c1", name: "Ops", type: "slack", enabled: true, secretHint: "hooks.slack.com/…/uvwx", hasSecret: true, lastTestedAt: null, lastTestOk: null, lastTestError: null, createdAt: "", updatedAt: "" },
					{ id: "c2", name: "Team", type: "email", enabled: true, recipients: ["a@example.com"], secretHint: null, hasSecret: false, lastTestedAt: null, lastTestOk: null, lastTestError: null, createdAt: "", updatedAt: "" },
				],
			},
		};
		render(<AlertChannels />);
		expect(await screen.findByText(m.ALERTS_EMAIL_UNAVAILABLE)).toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_EMAIL_UNAVAILABLE_BADGE)).toBeInTheDocument();
		expect(screen.getByText(/hooks\.slack\.com\/…\/uvwx/)).toBeInTheDocument();
		expect(screen.getAllByRole("button", { name: m.ALERTS_TEST })).toHaveLength(2);
	});

	it("offer Add to Slack when the server has a Slack app, and show where an app channel posts", async () => {
		routes["/api/alerting/meta"] = META(true, true, true);
		routes["/api/alerting/connections"] = {
			status: 200,
			body: { data: [{ id: "acc_1", provider: "slack", name: "Acme", externalId: "T0TEAM", createdAt: "", channels: 1 }] },
		};
		routes["/api/alerting/channels"] = {
			status: 200,
			body: {
				data: [
					{
						id: "c1",
						name: "Ops",
						type: "slack",
						enabled: true,
						app: { connectionId: "acc_1", channelId: "C0ALERTS", channelName: "alerts" },
						secretHint: null,
						hasSecret: false,
						lastTestedAt: null,
						lastTestOk: null,
						lastTestError: null,
						createdAt: "",
						updatedAt: "",
					},
				],
			},
		};
		render(<AlertChannels />);
		expect(await screen.findByText(m.ALERT_SLACK_WORKSPACES)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.ALERT_SLACK_ADD })).toHaveAttribute("href", "/api/alerting/slack/install");
		expect(screen.getByText(/#alerts in Acme/)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.ALERT_SLACK_DISCONNECT })).toBeInTheDocument();
	});

	it("offer the Teams app and a code to link a team, and show where a bot channel posts", async () => {
		routes["/api/alerting/meta"] = META(true, true, false, true);
		routes["/api/alerting/connections"] = {
			status: 200,
			body: { data: [{ id: "acc_t", provider: "teams", name: "Platform", externalId: "19:t@thread.tacv2", createdAt: "", channels: 1 }] },
		};
		routes["/api/alerting/channels"] = {
			status: 200,
			body: {
				data: [
					{
						id: "c1",
						name: "Ops",
						type: "teams",
						enabled: true,
						app: { connectionId: "acc_t", channelId: "19:alerts@thread.tacv2", channelName: "Alerts" },
						secretHint: null,
						hasSecret: false,
						lastTestedAt: null,
						lastTestOk: null,
						lastTestError: null,
						createdAt: "",
						updatedAt: "",
					},
				],
			},
		};
		routes["/api/alerting/teams/code"] = { status: 201, body: { data: { code: "ABCD-EFGH", expiresAt: "2026-09-28T12:15:00Z" } } };
		render(<AlertChannels />);
		expect(await screen.findByText(m.ALERT_TEAMS_TEAMS)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.ALERT_TEAMS_DOWNLOAD })).toHaveAttribute("href", "/api/alerting/teams/package");
		expect(screen.getByText(/Alerts in Platform/)).toBeInTheDocument();
		expect(screen.queryByText(m.ALERT_SLACK_WORKSPACES)).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.ALERT_TEAMS_LINK }));
		expect(await screen.findByText(m.ALERT_TEAMS_LINK_COMMAND("ABCD-EFGH"))).toBeInTheDocument();
	});

	it("hide the Slack app when the server has none", async () => {
		routes["/api/alerting/channels"] = { status: 200, body: { data: [] } };
		render(<AlertChannels />);
		expect(await screen.findByText(m.ALERTS_CHANNELS_EMPTY)).toBeInTheDocument();
		expect(screen.queryByText(m.ALERT_SLACK_WORKSPACES)).not.toBeInTheDocument();
	});

	it("give a read-only role no controls", async () => {
		routes["/api/alerting/meta"] = META(false);
		routes["/api/alerting/rules"] = { status: 200, body: { data: [] } };
		routes["/api/alerting/channels"] = { status: 200, body: { data: [] } };
		render(<AlertRules />);
		expect(await screen.findByText(m.ALERTS_RULES_EMPTY)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: m.ALERTS_RULES_ADD })).not.toBeInTheDocument();
		expect(screen.getByText(m.ALERTS_READ_ONLY)).toBeInTheDocument();
	});
});
