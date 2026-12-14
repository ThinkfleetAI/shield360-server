/** @jest-environment jsdom */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import EventReplay, { REPLAY_STEP_MS, type PlayerStep } from "@/components/(playground)/detections/event-replay";
import SecurityEvent from "@/components/(playground)/detections/security-event";
import getMessage from "@/constants/messages";
import type { SecurityEventReplay } from "@/lib/security/event-replay/shared";
import { toWafRow } from "@/lib/security/runtime-events/shared";

// SHIELD: security event replay — the event's page and its player.

jest.mock("next/link", () => ({
	__esModule: true,
	default: ({ href, children }: { href: string; children: React.ReactNode }) => <a href={href}>{children}</a>,
}));
jest.mock("next/navigation", () => ({ useRouter: () => ({ push: jest.fn(), replace: jest.fn() }), usePathname: () => "/detections/event/x", useSearchParams: () => new URLSearchParams() }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
jest.mock("@/utils/hooks/useFetchWrapper", () => ({ __esModule: true, default: () => ({ fireRequest: jest.fn(), isLoading: false }) }));
jest.mock("@/components/(playground)/alerts/parts", () => ({ useScopeKey: () => "p1|production" }));
// SHIELD: security event page — the embedded investigation has its own tests (investigation-screen); here it is a stand-in.
jest.mock("@/components/(playground)/security/investigation/investigation-screen", () => ({ InvestigationBody: ({ query }: { query: string | null }) => <div data-testid="investigation-body">{query}</div> }));
jest.mock("@/components/rbac/feature-access", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
const mockState = { project: { current: { id: "p1", name: "Shop" }, currentEnvironment: "production" } };
jest.mock("@/store", () => ({ useRootStore: (selector: (s: unknown) => unknown) => selector(mockState) }));

const m = getMessage();
const ID = "0123456789abcdef0123456789abcdef";

const steps: PlayerStep[] = ["one", "two", "three"].map((title, i) => ({ id: title, at: `2026-11-07T10:00:00.${i}00Z`, label: "Edge", title, tone: "neutral" }));

const REPLAY: SecurityEventReplay = {
	event: {
		source: "rasp",
		eventId: ID,
		traceId: "",
		app: "shop",
		occurredAt: "2026-11-07T10:00:00.500Z",
		rasp: { attack: "deception", rule: "deception.path", decision: "blocked", mode: "block", sink: "http.request", source: "request", inputKey: "path", route: "/.git/config", method: "GET", framework: "", cve: "", configVersion: "", language: "", target: "", count: 1, snippet: null },
		ai: null,
	},
	request: {
		link: "best_effort",
		traceId: "t1",
		steps: [
			{ id: "edge-in-e1", at: "2026-11-07T10:00:00.400Z", layer: "edge", kind: "edge_request", name: "GET shop", method: "GET", path: "/.git", traceId: "t1", spanId: "e1" },
			{ id: `check-${ID}`, at: "2026-11-07T10:00:00.500Z", layer: "runtime", kind: "check", name: "deception", rule: "deception.path", current: true },
			{ id: `outcome-${ID}`, at: "2026-11-07T10:00:00.501Z", layer: "outcome", kind: "outcome", name: "blocked", decision: "blocked" },
		],
	},
	session: {
		client: "203.0.113.0/24",
		by: "network",
		kind: "scanner",
		start: "2026-11-07T09:30:00.500Z",
		end: "2026-11-07T10:30:00.500Z",
		requests: [
			{ at: "2026-11-07T09:59:30.000Z", traceId: "t0", method: "GET", route: "shop", path: "/.env", host: "", status: 404, durationMs: 2, answered: true, rules: ["deception.hit"], decisions: ["blocked"], current: false },
			{ at: "2026-11-07T10:00:00.400Z", traceId: "t1", method: "GET", route: "shop", path: "/.git", host: "", status: 403, durationMs: 200, answered: false, rules: [], decisions: [], current: true },
		],
		truncated: false,
	},
	hidden: [],
	clientIps: false,
	storesContent: false,
	partial: false,
};

const respond = (status: number, body: unknown) => {
	global.fetch = jest.fn(async () => ({ ok: status < 300, status, json: async () => body })) as unknown as typeof fetch;
};

describe("the replay player", () => {
	afterEach(() => jest.useRealTimers());

	it("plays step by step, pauses, steps and scrubs", () => {
		jest.useFakeTimers();
		render(<EventReplay steps={steps} origin={steps[0].at} />);
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_POSITION(1, 3))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.SECURITY_EVENT_REPLAY_PLAY }));
		act(() => {
			jest.advanceTimersByTime(REPLAY_STEP_MS);
		});
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_POSITION(2, 3))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.SECURITY_EVENT_REPLAY_PAUSE }));
		act(() => {
			jest.advanceTimersByTime(REPLAY_STEP_MS * 3);
		});
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_POSITION(2, 3))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: m.SECURITY_EVENT_REPLAY_BACK }));
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_POSITION(1, 3))).toBeInTheDocument();
		fireEvent.change(screen.getByRole("slider", { name: m.SECURITY_EVENT_REPLAY_SCRUBBER }), { target: { value: "2" } });
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_POSITION(3, 3))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: m.SECURITY_EVENT_REPLAY_FORWARD })).toBeDisabled();
	});

	it("plays faster at a higher speed", () => {
		jest.useFakeTimers();
		render(<EventReplay steps={steps} origin={steps[0].at} />);
		fireEvent.change(screen.getByRole("combobox"), { target: { value: "4" } });
		fireEvent.click(screen.getByRole("button", { name: m.SECURITY_EVENT_REPLAY_PLAY }));
		act(() => {
			jest.advanceTimersByTime(REPLAY_STEP_MS / 4);
		});
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_POSITION(2, 3))).toBeInTheDocument();
	});

	it("says when there is nothing to replay", () => {
		render(<EventReplay steps={[]} origin="" />);
		expect(screen.getByText(m.SECURITY_EVENT_REPLAY_EMPTY)).toBeInTheDocument();
	});
});

describe("the event's page", () => {
	it("shows what happened, where in the code, what is not captured and the actions", async () => {
		respond(200, { data: REPLAY });
		render(<SecurityEvent id={ID} search="source=rasp&app=shop" />);
		expect(await screen.findByText(m.SECURITY_EVENT_SUMMARY_RASP("Deception (decoy paths)", "blocked", "shop", "GET /.git/config"))).toBeInTheDocument();
		expect((global.fetch as jest.Mock).mock.calls[0][0]).toBe(`/api/app-security/events/${ID}?source=rasp&app=shop`);
		expect(screen.getByText(m.SECURITY_EVENT_ATTACK_MEANING.deception)).toBeInTheDocument();
		expect(screen.getByText(m.SECURITY_EVENT_SNIPPET_NOT_CAPTURED)).toBeInTheDocument();
		expect(screen.getByRole("link", { name: m.SECURITY_EVENT_DATA_RETENTION })).toHaveAttribute("href", "/settings/data-retention");
		expect(screen.getByRole("link", { name: m.SECURITY_EVENT_OPEN_APP })).toHaveAttribute("href", "/application-security/shop");
		expect(screen.getByRole("link", { name: m.SECURITY_EVENT_CHANGE_MODE }).getAttribute("href")).toContain("/security/rules?tab=settings&section=rasp&app=shop");
		expect(screen.getByRole("link", { name: m.SECURITY_EVENT_OPEN_TRACE }).getAttribute("href")).toContain("traceId=t1");
		expect(screen.getByRole("button", { name: m.EDGE_BLOCK_NETWORK })).toBeInTheDocument();
		expect(screen.getByText(m.SECURITY_EVENT_LINK_BEST_EFFORT)).toBeInTheDocument();

		// SHIELD: security drill-down — every step of the request opens its raw record.
		expect(within(screen.getByTestId("replay-step-records")).getByRole("link", { name: m.SECURITY_EVENT_OPEN_SPAN }).getAttribute("href")).toContain("traceId=t1");

		fireEvent.click(screen.getByRole("tab", { name: m.SECURITY_EVENT_REPLAY_TABS.session }));
		expect(screen.getByText(m.SECURITY_EVENT_SESSION_BY_NETWORK)).toBeInTheDocument();
		expect(screen.getByText(m.SECURITY_EVENT_SESSION_CURRENT)).toBeInTheDocument();
		// SHIELD: security drill-down — the client opens the investigation, and each of its requests its trace's logs.
		expect(screen.getByRole("link", { name: m.SECURITY_EVENT_SESSION_ACTOR("203.0.113.0/24") }).getAttribute("href")).toBe("/security/investigate?network=203.0.113.0%2F24");
		const logs = within(screen.getByTestId("replay-session-records")).getAllByRole("link", { name: m.SECURITY_EVENT_OPEN_LOGS });
		expect(logs.map((a) => new URL(a.getAttribute("href")!, "http://x").searchParams.get("logTrace"))).toEqual(["t0", "t1"]);
	});

	it("says when the event is not in this environment", async () => {
		respond(404, { err: m.SECURITY_EVENT_NOT_FOUND });
		render(<SecurityEvent id={ID} search="source=rasp" />);
		expect(await screen.findByText(m.SECURITY_EVENT_NOT_FOUND)).toBeInTheDocument();
	});

	it("offers to try again when the read fails", async () => {
		respond(500, {});
		render(<SecurityEvent id={ID} search="source=rasp" />);
		expect(await screen.findByText(m.SECURITY_EVENT_LOAD_FAILED)).toBeInTheDocument();
		respond(200, { data: REPLAY });
		fireEvent.click(screen.getByRole("button", { name: m.SECURITY_EVENT_RETRY }));
		await waitFor(() => expect(screen.getByTestId("security-event-replay")).toBeInTheDocument());
	});
});

// SHIELD: security event page — an Edge event: its details, the request's
// replay and log lines, and everything the client did, on one page.
describe("an Edge event's page", () => {
	const TRACE = "4bf92f3577b34da6a3ce929d0e0e4736";
	const row = {
		...toWafRow({}),
		time: "2026-11-25 09:12:00.100",
		traceId: TRACE,
		spanId: "e1",
		decision: "monitored" as const,
		route: "base316-billing-app",
		app: "base316-billing",
		method: "GET",
		serverAddress: "billing.base316.com",
		path: "/.git",
		rule: "agent.suspected",
		category: "ai_agents" as const,
		clientIp: "34.78.135.103",
		clientNetwork: "34.78.135.0/24",
		clientKind: "ai_attack_agent",
		agentReason: "behavior",
		agentSignals: ["git_probe"],
	};
	const EDGE: SecurityEventReplay = {
		...REPLAY,
		event: { source: "waf", eventId: TRACE, traceId: TRACE, app: "base316-billing", occurredAt: "2026-11-25T09:12:00.100Z", rasp: null, ai: null, waf: { row, matches: [row] } },
		request: { link: "exact", traceId: TRACE, steps: [{ id: "edge-in-e1", at: "2026-11-25T09:12:00.090Z", layer: "edge", kind: "edge_request", name: "GET", method: "GET", path: "/.git", traceId: TRACE, spanId: "e1" }] },
		session: null,
		clientIps: true,
		logs: { state: "ok", truncated: false, lines: [{ at: "2026-11-25T09:12:00.150Z", service: "base316-billing", severity: "WARN", body: "GET /.git 404", spanId: "a1" }] },
	};

	it("shows the Edge details, the request's logs and the client's activity across layers", async () => {
		respond(200, { data: EDGE });
		render(<SecurityEvent id={TRACE} search={`source=waf&at=2026-11-25T09%3A12%3A00.100Z`} />);
		const what = m.EDGE_REPORT_RULE_LABELS["agent.suspected"];
		expect(await screen.findByText(m.SECURITY_EVENT_SUMMARY_WAF(what, "monitored", "base316-billing", "GET billing.base316.com /.git"))).toBeInTheDocument();
		// The Edge panel's facts, on the page.
		expect(within(screen.getByTestId("security-event-edge")).getByText(m.EDGE_AGENT_REASON_LABELS.behavior)).toBeInTheDocument();
		expect(within(screen.getByTestId("security-event-edge")).getAllByText("34.78.135.103").length).toBeGreaterThan(0);
		// The request's own log lines.
		expect(within(screen.getByTestId("security-event-logs")).getByText("GET /.git 404")).toBeInTheDocument();
		// Everything from this client: the investigation for its address, 30 minutes either side.
		const body = within(screen.getByTestId("security-event-client")).getByTestId("investigation-body").textContent ?? "";
		const q = new URLSearchParams(body);
		expect(q.get("ip")).toBe("34.78.135.103");
		expect(q.get("from")).toBe("2026-11-25T08:42:00.100Z");
		expect(screen.getByRole("link", { name: m.SECURITY_EVENT_CLIENT_OPEN }).getAttribute("href")).toContain("/security/investigate?ip=34.78.135.103");
	});

	it("follows the network when the viewer may not see full addresses, and says when logs are hidden", async () => {
		const masked = { ...row, clientIp: "" };
		respond(200, { data: { ...EDGE, clientIps: false, event: { ...EDGE.event, waf: { row: masked, matches: [masked] } }, logs: { state: "hidden", lines: [], truncated: false } } });
		render(<SecurityEvent id={TRACE} search="source=waf" />);
		expect(await screen.findByText(m.SECURITY_EVENT_LOGS_HIDDEN)).toBeInTheDocument();
		const q = new URLSearchParams(within(screen.getByTestId("security-event-client")).getByTestId("investigation-body").textContent ?? "");
		expect(q.get("network")).toBe("34.78.135.0/24");
		expect(q.get("ip")).toBeNull();
	});
});
