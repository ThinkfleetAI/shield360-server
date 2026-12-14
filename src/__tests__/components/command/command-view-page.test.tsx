/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { EnterpriseFeatureAccessProvider } from "@/components/enterprise-feature-access-provider";
import CommandViewPage from "@/components/(playground)/command/command-view-page";
import type { CommandLive, CommandLogs, CommandOverview, CommandSecurity } from "@/lib/command/shared";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import { COMMAND_POLL_MS } from "@/lib/command/view";
import { openInProjectEnvironment } from "@/helpers/client/project";

// SHIELD: Command — the command view page: it reads both summaries for the
// current organization, polls, filters by project (server), app and severity
// (here), and shows loading, empty, error, refused and plan-locked states.
// The security request is never sent where the plan lacks Security.

const mockPush = jest.fn();
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: mockPush }), usePathname: () => "/command" }));
jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("recharts", () => {
	const actual = jest.requireActual("recharts");
	return { ...actual, ResponsiveContainer: ({ children }: { children: React.ReactNode }) => <div style={{ width: 400, height: 200 }}>{children}</div> };
});
jest.mock("@/helpers/client/project", () => ({ openInProjectEnvironment: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const mockState = { organisation: { current: { id: "org-1" } as { id: string } | null }, project: { current: { id: "p1" } } };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockState) }));

const overview = (over: Partial<CommandOverview> = {}): CommandOverview => ({
	window: "24h",
	generatedAt: "2026-10-30T00:00:00.000Z",
	totals: {
		projects: 2,
		unavailableProjects: 0,
		apps: 2,
		openIncidents: 1,
		firingAlerts: 3,
		organisationAlerts: 1,
		appsDown: 1,
		monitorsDown: 1,
		openIssues: 4,
		newIssues: 2,
		strainedApps: 0,
	},
	apps: [
		{ projectId: "p1", projectName: "Alpha", app: "checkout", openIncidents: 1, firingAlerts: 2, uptime: "down", monitors: { up: 0, down: 1, unknown: 0 }, openIssues: 3, newIssues: 1, infrastructure: "ok", agent: { agentKey: "abc123", databaseConfigId: "d1", environment: "production" } },
		{ projectId: "p2", projectName: "Beta", app: "search", openIncidents: 0, firingAlerts: 0, uptime: "up", monitors: null, openIssues: 1, newIssues: 0, infrastructure: null, agent: null },
	],
	appsTruncated: false,
	alertsTruncated: false,
	projects: [
		{ projectId: "p1", projectName: "Alpha", environments: 1, status: "ok", partial: false, restricted: [] },
		{ projectId: "p2", projectName: "Beta", environments: 1, status: "ok", partial: false, restricted: [] },
	],
	...over,
});

const security = (over: Partial<CommandSecurity> = {}): CommandSecurity => ({
	window: "24h",
	generatedAt: "2026-10-30T00:00:00.000Z",
	rasp: {
		events: 5,
		blocked: 4,
		monitored: 1,
		byAttack: [{ attack: "sqli", label: "SQL injection", events: 5, blocked: 4, monitored: 1 }],
		topApps: [{ projectId: "p1", projectName: "Alpha", app: "checkout", events: 5, blocked: 4, monitored: 1 }],
		topRoutes: [{ projectId: "p1", projectName: "Alpha", app: "checkout", route: "/pay", method: "POST", events: 5, blocked: 4 }],
	},
	aiSecurity: null,
	guard: { events: 2, byOutcome: { blocked: 2, redacted: 0, warned: 0, warnedSent: 0, allowed: 0 }, topApps: [] },
	analyst: { open: 1, bySeverity: { critical: 0, warning: 1, info: 0 } },
	feed: [
		{ id: "f1", type: "rasp", app: "checkout", projectId: "p1", projectName: "Alpha", databaseConfigId: "d1", environment: "production", at: "2026-10-30T00:00:00.000Z", severity: "critical", title: "SQL injection blocked", link: "/rasp?id=1" },
		{ id: "f2", type: "guard", app: "search", projectId: "p2", projectName: "Beta", databaseConfigId: "d2", environment: "staging", at: "2026-10-29T23:00:00.000Z", severity: "info", title: "Sensitive data allowed", link: "/compliance/data-protection" },
	],
	byApp: [
		{ projectId: "p1", projectName: "Alpha", app: "checkout", rasp: { events: 5, blocked: 4, monitored: 1 }, guard: { events: 0, blocked: 0, redacted: 0, warned: 0 }, aiSecurity: null },
		{ projectId: "p2", projectName: "Beta", app: "search", rasp: { events: 0, blocked: 0, monitored: 0 }, guard: { events: 2, blocked: 2, redacted: 0, warned: 0 }, aiSecurity: null },
	],
	byAppTruncated: false,
	byAppIncomplete: [],
	// SHIELD: Command center — checkout blocks; search reports neither way (not protected).
	protection: [
		{ projectId: "p1", projectName: "Alpha", app: "checkout", runtime: "blocking", runtimeLastSeen: "2026-10-30T00:00:00.000Z", guard: "enforcing", guardLastSeen: "2026-10-30T00:00:00.000Z" },
	],
	protectionProjects: ["p1", "p2"],
	projects: [],
	...over,
});

const live = (over: Partial<CommandLive> = {}): CommandLive => ({
	window: "15m",
	generatedAt: "2026-10-30T00:00:00.000Z",
	totals: { agents: 2, targets: 2, connections: 2, calls: 42, errors: 1 },
	connections: [
		{ id: "c1", projectId: "p1", projectName: "Alpha", app: "checkout", databaseConfigId: "d1", environment: "production", agentKey: "k-checkout", kind: "model", target: "gpt-4o", calls: 40, errors: 1, lastSeenAt: "2026-10-30T00:00:00.000Z" },
		{ id: "c2", projectId: "p2", projectName: "Beta", app: "search", databaseConfigId: "d2", environment: "staging", agentKey: "k-search", kind: "database", target: "postgres", calls: 2, errors: 0, lastSeenAt: "2026-10-30T00:00:00.000Z" },
	],
	connectionsTruncated: false,
	totalsCapped: false,
	visible: true,
	projects: [],
	...over,
});

const logs = (over: Partial<CommandLogs> = {}): CommandLogs => ({
	window: "24h",
	generatedAt: "2026-10-30T00:00:00.000Z",
	severity: "all",
	items: [
		{ id: "d2/77", projectId: "p2", projectName: "Beta", databaseConfigId: "d2", environment: "staging", app: "search", at: "2026-10-30T00:00:00.000Z", severity: "critical", level: "ERROR", message: "index unavailable", link: "/telemetry/logs/77?from=%2Fcommand" },
	],
	truncated: false,
	visible: true,
	projects: [],
	...over,
});

type Reply = { status: number; body: unknown };
const routes: { access: () => Reply; overview: () => Reply; security: () => Reply; live: () => Reply; logs: () => Reply } = {
	access: () => ({ status: 200, body: { data: { allowed: true } } }),
	overview: () => ({ status: 200, body: { data: overview() } }),
	security: () => ({ status: 200, body: { data: security() } }),
	live: () => ({ status: 200, body: { data: live() } }),
	logs: () => ({ status: 200, body: { data: logs() } }),
};
const fetchMock = jest.fn(async (url: string) => {
	const reply = url.startsWith("/api/command/access")
		? routes.access()
		: url.startsWith("/api/command/security")
		? routes.security()
		: url.startsWith("/api/command/live")
			? routes.live()
			: url.startsWith("/api/command/logs")
				? routes.logs()
				: routes.overview();
	return { status: reply.status, ok: reply.status >= 200 && reply.status < 300, json: async () => reply.body };
});

const securityLocked: ModuleAccessSnapshot = {
	enforced: true,
	granted: ["developer", "observability"],
	channel: "hosted",
	auditor: false,
	grants: [],
	discover: [],
	seatWarnings: [],
};

const renderPage = (modules?: ModuleAccessSnapshot) =>
	render(
		<EnterpriseFeatureAccessProvider snapshot={{ accounts: [], selectedAccountId: "", accessByAccountId: {}, ...(modules ? { modules } : {}) }}>
			<CommandViewPage />
		</EnterpriseFeatureAccessProvider>
	);

const calls = (part: string) => fetchMock.mock.calls.map(([url]) => url as string).filter((url) => url.startsWith(`/api/command/${part}`));

beforeEach(() => {
	jest.clearAllMocks();
	mockState.organisation.current = { id: "org-1" };
	routes.overview = () => ({ status: 200, body: { data: overview() } });
	routes.security = () => ({ status: 200, body: { data: security() } });
	routes.live = () => ({ status: 200, body: { data: live() } });
	routes.logs = () => ({ status: 200, body: { data: logs() } });
	routes.access = () => ({ status: 200, body: { data: { allowed: true } } });
	(global as unknown as { fetch: typeof fetchMock }).fetch = fetchMock;
});

afterEach(() => {
	jest.useRealTimers();
});

describe("the command view page", () => {
	it("shows health and security for every app of the organization", async () => {
		renderPage();
		expect(await screen.findAllByTestId("command-app-row")).toHaveLength(2);
		expect(await screen.findAllByTestId("command-feed-row")).toHaveLength(2);
		expect(calls("overview")[0]).toBe("/api/command/overview?window=24h");
		expect(calls("security")[0]).toBe("/api/command/security?window=24h");
		expect(screen.getByText("Most attacked routes")).toBeTruthy();
		expect(screen.getByText("POST /pay")).toBeTruthy();
	});

	it("filters apps and events by severity and by app", async () => {
		renderPage();
		await screen.findAllByTestId("command-feed-row");
		fireEvent.change(screen.getByLabelText("Severity"), { target: { value: "critical" } });
		expect(screen.getAllByTestId("command-app-row")).toHaveLength(1);
		expect(screen.getAllByTestId("command-feed-row")).toHaveLength(1);
		fireEvent.change(screen.getByLabelText("Severity"), { target: { value: "all" } });
		const appSelect = screen.getByLabelText("App or agent") as HTMLSelectElement;
		const beta = Array.from(appSelect.options).find((o) => o.textContent === "search · Beta");
		fireEvent.change(appSelect, { target: { value: beta?.value } });
		expect(screen.getAllByTestId("command-app-row")).toHaveLength(1);
		expect(screen.getAllByTestId("command-feed-row")).toHaveLength(1);
		expect(screen.getByText("Sensitive data allowed")).toBeTruthy();
	});

	it("asks the server for one project when a project is chosen", async () => {
		renderPage();
		await screen.findAllByTestId("command-app-row");
		fireEvent.change(screen.getByLabelText("Project"), { target: { value: "p2" } });
		await waitFor(() => expect(calls("overview")).toContain("/api/command/overview?window=24h&project=p2"));
		await waitFor(() => expect(calls("security")).toContain("/api/command/security?window=24h&project=p2"));
	});

	it("polls again while the tab is visible", async () => {
		jest.useFakeTimers();
		renderPage();
		await act(async () => {
			await Promise.resolve();
		});
		const before = calls("overview").length;
		await act(async () => {
			jest.advanceTimersByTime(COMMAND_POLL_MS + 10);
			await Promise.resolve();
		});
		expect(calls("overview").length).toBeGreaterThan(before);
	});

	// SHIELD: workspace isolation — the command view shows only the workspaces the person holds:
	// no Security section (not even a teaser) and no links into Security's pages without it.
	it("never sends the security request where the plan lacks Security, and leaves Security out", async () => {
		renderPage(securityLocked);
		await screen.findAllByTestId("command-app-row");
		expect(screen.queryByTestId("module-teaser")).toBeNull();
		expect(screen.queryByText("Security")).toBeNull();
		expect(calls("security")).toEqual([]);
		const hrefs = Array.from(screen.getByTestId("command-health-tiles").querySelectorAll("a")).map((a) => a.getAttribute("href"));
		expect(hrefs).not.toContain("/agents");
		expect(hrefs).toContain("/alerts");
	});

	it("leaves Security out for a role not given it, though the plan holds it", async () => {
		renderPage({ ...securityLocked, granted: ["developer", "observability", "security"], workspaces: ["engineering"] } as ModuleAccessSnapshot);
		await screen.findAllByTestId("command-app-row");
		expect(calls("security")).toEqual([]);
		expect(screen.queryByTestId("module-teaser")).toBeNull();
		expect(screen.queryAllByTestId("command-feed-row")).toEqual([]);
	});

	it("shows Security, and links to its pages, for someone who holds it", async () => {
		renderPage({ ...securityLocked, granted: ["developer", "observability", "security"], workspaces: ["engineering", "security"] } as ModuleAccessSnapshot);
		expect(await screen.findAllByTestId("command-feed-row")).toHaveLength(2);
		expect(calls("security").length).toBeGreaterThan(0);
		const hrefs = Array.from(screen.getByTestId("command-health-tiles").querySelectorAll("a")).map((a) => a.getAttribute("href"));
		expect(hrefs).toContain("/agents");
	});

	it("shows the teaser when the server answers 402, and stops asking", async () => {
		routes.security = () => ({ status: 402, body: { err: "Security is not in your plan", code: "module_required", module: "security", upgrade: true } });
		renderPage();
		expect(await screen.findByTestId("module-teaser")).toBeTruthy();
		expect(screen.queryAllByTestId("command-feed-row")).toHaveLength(0);
	});

	it("shows the refusal when the role may not open the command view", async () => {
		routes.overview = () => ({ status: 403, body: { err: "Not allowed" } });
		routes.security = () => ({ status: 403, body: { err: "Not allowed" } });
		routes.live = () => ({ status: 403, body: { err: "Not allowed" } });
		routes.logs = () => ({ status: 403, body: { err: "Not allowed" } });
		renderPage();
		expect(await screen.findByText("You cannot open the command center")).toBeTruthy();
		expect(screen.getByText("Not allowed")).toBeTruthy();
	});

	it("shows an error with a retry, and recovers", async () => {
		let fail = true;
		routes.overview = () => (fail ? { status: 500, body: { err: "The command view could not be loaded. Try again in a moment." } } : { status: 200, body: { data: overview() } });
		renderPage();
		expect(await screen.findByText("The command center did not load")).toBeTruthy();
		expect(screen.getAllByText("The command center did not load")).toHaveLength(1);
		fail = false;
		fireEvent.click(screen.getAllByText("Try again")[0]);
		expect(await screen.findAllByTestId("command-app-row")).toHaveLength(2);
	});

	it("shows the empty states", async () => {
		routes.overview = () => ({ status: 200, body: { data: overview({ apps: [] }) } });
		// SHIELD: Command center — the grid lists apps from either summary, so the security one names none either.
		routes.security = () => ({ status: 200, body: { data: security({ feed: [], byApp: [], protection: [], rasp: { events: 0, blocked: 0, monitored: 0, byAttack: [], topApps: [], topRoutes: [] } }) } });
		renderPage();
		expect(await screen.findByText("No apps reported in this window.")).toBeTruthy();
		expect(await screen.findByText("No security events in this window.")).toBeTruthy();
		expect(screen.getByText("No runtime attacks in this window.")).toBeTruthy();
	});

	it("says so when there are no projects to read", async () => {
		routes.overview = () => ({ status: 200, body: { data: overview({ apps: [], projects: [] }) } });
		renderPage();
		expect(await screen.findByText("There are no projects you can see in this organization yet.")).toBeTruthy();
	});

	it("sends nothing until an organization is selected", () => {
		mockState.organisation.current = null;
		renderPage();
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("opens an event's side panel, then the event in its own project and environment", async () => {
		renderPage();
		await screen.findAllByTestId("command-feed-row");
		// SHIELD: Command center — a feed row opens its side panel first; nothing is opened yet.
		fireEvent.click(screen.getByText("Sensitive data allowed"));
		const panel = await screen.findByTestId("command-event-panel");
		expect(openInProjectEnvironment).not.toHaveBeenCalled();
		expect(within(panel).getByText("search · Beta · staging")).toBeTruthy();
		fireEvent.click(within(panel).getByText("Open the event"));
		expect(openInProjectEnvironment).toHaveBeenCalledWith({ projectId: "p2", environment: "staging", databaseConfigId: "d2" }, expect.any(Function));
		const open = (openInProjectEnvironment as jest.Mock).mock.calls[0][1] as () => void;
		open();
		expect(mockPush).toHaveBeenCalledWith("/compliance/data-protection");
	});

	it("offers the decision queue from a runtime protection event, in its own environment", async () => {
		renderPage();
		await screen.findAllByTestId("command-feed-row");
		fireEvent.click(screen.getByText("SQL injection blocked"));
		const panel = await screen.findByTestId("command-event-panel");
		fireEvent.click(within(panel).getByText("Review in the decision queue"));
		expect(openInProjectEnvironment).toHaveBeenLastCalledWith({ projectId: "p1", environment: "production", databaseConfigId: "d1" }, expect.any(Function));
		((openInProjectEnvironment as jest.Mock).mock.calls.at(-1)[1] as () => void)();
		expect(mockPush).toHaveBeenLastCalledWith("/compliance/rasp-decisions");
	});

	it("keeps every project in the project filter after one is chosen", async () => {
		renderPage();
		await screen.findAllByTestId("command-app-row");
		routes.overview = () => ({
			status: 200,
			body: { data: overview({ apps: [overview().apps[1]], projects: [overview().projects[1]] }) },
		});
		fireEvent.change(screen.getByLabelText("Project"), { target: { value: "p2" } });
		await waitFor(() => expect(calls("overview")).toContain("/api/command/overview?window=24h&project=p2"));
		await waitFor(() => expect(screen.getAllByTestId("command-app-row")).toHaveLength(1));
		const options = Array.from((screen.getByLabelText("Project") as HTMLSelectElement).options).map((o) => o.value);
		expect(options).toEqual(["", "p1", "p2"]);
	});
	it("shows live connections across projects and opens one in its own project and environment", async () => {
		renderPage();
		expect(await screen.findAllByTestId("command-live-row")).toHaveLength(2);
		expect(calls("live")[0]).toBe("/api/command/live");
		expect(screen.getByText("2 agents reached 2 targets: 42 calls, 1 errors.")).toBeTruthy();
		expect(screen.getByText("Open the map").closest("a")?.getAttribute("href")).toBe("/security/live?view=outbound");
		fireEvent.click(screen.getByLabelText("Open search in Beta"));
		expect(openInProjectEnvironment).toHaveBeenLastCalledWith({ projectId: "p2", environment: "staging", databaseConfigId: "d2" }, expect.any(Function));
		((openInProjectEnvironment as jest.Mock).mock.calls.at(-1)[1] as () => void)();
		expect(mockPush).toHaveBeenLastCalledWith("/agents/k-search");
	});

	it("narrows live connections and logs to the chosen app, and asks for one project on the server", async () => {
		renderPage();
		await screen.findAllByTestId("command-live-row");
		const appSelect = screen.getByLabelText("App or agent") as HTMLSelectElement;
		const alpha = Array.from(appSelect.options).find((o) => o.textContent === "checkout · Alpha");
		fireEvent.change(appSelect, { target: { value: alpha?.value } });
		expect(screen.getAllByTestId("command-live-row")).toHaveLength(1);
		expect(screen.queryAllByTestId("command-log-row")).toHaveLength(0);
		fireEvent.change(screen.getByLabelText("Project"), { target: { value: "p2" } });
		await waitFor(() => expect(calls("live")).toContain("/api/command/live?project=p2"));
		await waitFor(() => expect(calls("logs")).toContain("/api/command/logs?window=24h&severity=all&project=p2"));
	});

	// SHIELD: investigation charts — the flow names its measure, window and scope; a band filters the list, a chip clears it, a row opens the app.
	it("filters live connections from the flow and opens the app from the filtered list", async () => {
		renderPage();
		await screen.findAllByTestId("command-live-row");
		expect(screen.getByText("Calls · last 15 minutes · All projects")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: "Table" }));
		expect(screen.getAllByTestId("flow-table-row")).toHaveLength(4);
		fireEvent.click(screen.getByLabelText("Filter to Database to postgres"));
		expect(screen.getAllByTestId("command-live-row")).toHaveLength(1);
		const chip = screen.getByTestId("chart-filter-chip");
		expect(chip.textContent).toContain("Database → postgres");
		expect(screen.getByText("Showing 1 of 2 connections.")).toBeTruthy();
		fireEvent.click(within(screen.getByTestId("command-live-row")).getByLabelText("Open search in Beta"));
		((openInProjectEnvironment as jest.Mock).mock.calls.at(-1)[1] as () => void)();
		expect(mockPush).toHaveBeenLastCalledWith("/agents/k-search");
		fireEvent.click(screen.getByLabelText("Clear filter: Database → postgres"));
		expect(screen.getAllByTestId("command-live-row")).toHaveLength(2);
		expect(screen.queryByTestId("chart-filter-chip")).toBeNull();
	});

	it("shows recent logs, asks the server for the chosen severity, and opens a record in its project", async () => {
		renderPage();
		expect(await screen.findAllByTestId("command-log-row")).toHaveLength(1);
		expect(calls("logs")[0]).toBe("/api/command/logs?window=24h&severity=all");
		fireEvent.change(screen.getByLabelText("Severity"), { target: { value: "critical" } });
		await waitFor(() => expect(calls("logs")).toContain("/api/command/logs?window=24h&severity=critical"));
		fireEvent.click(await screen.findByText("index unavailable"));
		expect(openInProjectEnvironment).toHaveBeenLastCalledWith({ projectId: "p2", environment: "staging", databaseConfigId: "d2" }, expect.any(Function));
		((openInProjectEnvironment as jest.Mock).mock.calls.at(-1)[1] as () => void)();
		expect(mockPush).toHaveBeenLastCalledWith("/telemetry/logs/77?from=%2Fcommand");
	});

	it("shows the live and logs empty, hidden and truncated states", async () => {
		routes.live = () => ({ status: 200, body: { data: live({ connections: [], totals: { agents: 0, targets: 0, connections: 0, calls: 0, errors: 0 } }) } });
		routes.logs = () => ({ status: 200, body: { data: logs({ items: [] }) } });
		const first = renderPage();
		expect(await screen.findByText("No live connections in the last 15 minutes.")).toBeTruthy();
		expect(await screen.findByText("No log records at this severity in this window.")).toBeTruthy();
		first.unmount();
		routes.live = () => ({ status: 200, body: { data: live({ visible: false, connections: [] }) } });
		routes.logs = () => ({ status: 200, body: { data: logs({ visible: false, items: [], truncated: false }) } });
		const second = renderPage();
		await waitFor(() => expect(screen.getAllByText("Your role cannot see this in any project.").length).toBeGreaterThanOrEqual(2));
		second.unmount();
		routes.live = () => ({ status: 200, body: { data: live({ connectionsTruncated: true }) } });
		routes.logs = () => ({ status: 200, body: { data: logs({ truncated: true }) } });
		renderPage();
		expect(await screen.findByText("Showing the busiest connections; the totals count them all.")).toBeTruthy();
		expect(await screen.findByText("Showing the latest records only.")).toBeTruthy();
	});

	it("says the live totals are a floor when an environment hit its read limit", async () => {
		routes.live = () => ({ status: 200, body: { data: live({ connectionsTruncated: true, totalsCapped: true }) } });
		renderPage();
		expect(await screen.findByText("Some environments had more connections than are read, so the totals are a floor.")).toBeTruthy();
	});

	it("shows an error for live connections without taking the page down", async () => {
		routes.live = () => ({ status: 500, body: { err: "Live failed" } });
		renderPage();
		expect(await screen.findByText("Live failed")).toBeTruthy();
		expect(await screen.findAllByTestId("command-app-row")).toHaveLength(2);
	});

	it("opens an app's side panel, and from it the agent page in the environment it was seen in", async () => {
		renderPage();
		await screen.findAllByTestId("command-feed-row");
		// SHIELD: Command center — every app opens its panel; only one the server named an agent for offers its page.
		fireEvent.click(screen.getByRole("button", { name: "Show details for checkout" }));
		const panel = await screen.findByTestId("command-app-panel");
		expect(within(panel).getByText("Blocking")).toBeTruthy();
		expect(within(panel).getByText("POST /pay")).toBeTruthy();
		fireEvent.click(within(panel).getByText("Open the app"));
		expect(openInProjectEnvironment).toHaveBeenLastCalledWith({ projectId: "p1", environment: "production", databaseConfigId: "d1" }, expect.any(Function));
		((openInProjectEnvironment as jest.Mock).mock.calls.at(-1)[1] as () => void)();
		expect(mockPush).toHaveBeenLastCalledWith("/agents/abc123");
	});

	it("shows each app's protection, counts the apps that are not protected, and filters to them", async () => {
		renderPage();
		await screen.findAllByTestId("command-feed-row");
		// The protection columns come from the security answer, which may land after the feed.
		await screen.findAllByText("Not reporting");
		const rows = screen.getAllByTestId("command-app-row");
		const search = rows.find((row) => row.textContent?.includes("search"))!;
		// search reported neither runtime protection nor the AI guard.
		expect(within(search).getAllByText("Not reporting")).toHaveLength(2);
		const tile = screen.getByRole("button", { name: "Open Not protected" });
		expect(tile.textContent).toContain("1");
		fireEvent.click(tile);
		expect(screen.getByRole("button", { name: /Not protected/, pressed: true })).toBeTruthy();
		expect(screen.getAllByTestId("command-app-row").map((row) => row.textContent?.includes("search"))).toEqual([true]);
		// search has no agent page: its panel says how to turn protection on instead.
		fireEvent.click(screen.getByRole("button", { name: "Show details for search" }));
		const panel = await screen.findByTestId("command-app-panel");
		expect(within(panel).queryByText("Open the app")).toBeNull();
		expect(within(panel).getByText("How to turn on runtime protection")).toBeTruthy();
	});

	it("maps what was seen to OWASP categories, each opening where it is worked", async () => {
		routes.security = () => ({
			status: 200,
			body: {
				data: security({
					rasp: { events: 3, blocked: 3, monitored: 0, byAttack: [{ attack: "sql_injection", label: "SQL injection", events: 3, blocked: 3, monitored: 0 }], topApps: [], topRoutes: [] },
				}),
			},
		});
		renderPage();
		const map = await screen.findByTestId("command-threat-map");
		expect(within(map).getByRole("link", { name: /^A03 Injection:? 3$/ })).toHaveAttribute("href", "/compliance/rasp-decisions");
		expect(within(map).getByRole("link", { name: /^LLM02 Sensitive information disclosure:? 2$/ })).toHaveAttribute("href", "/compliance/data-protection");
		// AI security is not visible in this fixture: its categories show no number.
		expect(within(map).getByRole("link", { name: /^LLM01 Prompt injection:? —$/ })).toBeTruthy();
	});

	it("makes the tiles follow the app filter, and no longer says they do not", async () => {
		renderPage();
		await screen.findAllByTestId("command-feed-row");
		expect(screen.queryByText(/Totals cover the whole window/)).toBeNull();
		const security = () => screen.getByTestId("command-security-tiles");
		const health = () => screen.getByTestId("command-health-tiles");
		expect(security().textContent).toContain("Runtime attacks5");
		expect(health().textContent).toContain("Apps and agents2");
		const appSelect = screen.getByLabelText("App or agent") as HTMLSelectElement;
		const beta = Array.from(appSelect.options).find((o) => o.textContent === "search · Beta");
		fireEvent.change(appSelect, { target: { value: beta?.value } });
		expect(security().textContent).toContain("Runtime attacks0");
		expect(security().textContent).toContain("Guard blocks2");
		expect(security().textContent).toContain("Not tied to one app");
		expect(health().textContent).toContain("Apps and agents1");
		expect(health().textContent).toContain("Open incidents0");
		expect(health().textContent).not.toContain("organization-wide");
	});

	it("names restricted parts by their labels, not their keys", async () => {
		routes.overview = () => ({
			status: 200,
			body: { data: overview({ projects: [{ projectId: "p1", projectName: "Alpha", environments: 1, status: "ok", partial: false, restricted: ["issues", "infrastructure"] }] }) },
		});
		routes.security = () => ({
			status: 200,
			body: { data: security({ projects: [{ projectId: "p1", projectName: "Alpha", environments: 1, status: "ok", partial: false, restricted: ["ai_security"] }] }) },
		});
		renderPage();
		expect(await screen.findByText("Alpha: your role cannot see error issues, infrastructure.")).toBeTruthy();
		expect(await screen.findByText("Alpha: your role cannot see AI app security.")).toBeTruthy();
		expect(screen.queryByText(/ai_security/)).toBeNull();
	});
	it("checks the command view gate with the server first, and sends no summary request when refused", async () => {
		routes.access = () => ({ status: 403, body: { err: "Your role cannot open the command view." } });
		renderPage();
		expect(await screen.findByText("You cannot open the command center")).toBeTruthy();
		expect(screen.getByText("Your role cannot open the command view.")).toBeTruthy();
		expect(calls("access")).toEqual(["/api/command/access"]);
		for (const part of ["overview", "security", "live", "logs"]) expect(calls(part)).toEqual([]);
		expect(screen.queryByLabelText("Command center filters")).toBeNull();
	});

	it("shows a loading state while the gate is checked", async () => {
		let release: () => void = () => {};
		routes.access = () => ({ status: 200, body: { data: { allowed: true } } });
		const gate = new Promise<void>((r) => (release = r));
		fetchMock.mockImplementationOnce(async () => {
			await gate;
			return { status: 200, ok: true, json: async () => ({ data: { allowed: true } }) };
		});
		renderPage();
		expect(screen.getByRole("status")).toBeTruthy();
		expect(calls("overview")).toEqual([]);
		await act(async () => release());
		expect(await screen.findAllByTestId("command-app-row")).toHaveLength(2);
	});
});
