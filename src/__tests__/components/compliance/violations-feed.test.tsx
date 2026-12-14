/**
 * @jest-environment jsdom
 *
 * SHIELD: unified violations — the Violations tab renders every category,
 * opens each row in the detail its own page uses, lists every source in the
 * "All sources" filter, and says which categories the caller's role hides.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const push = jest.fn();
let mockSearch = new URLSearchParams();
jest.mock("next/navigation", () => ({
	useSearchParams: () => mockSearch,
	usePathname: () => "/compliance/policies",
	useRouter: () => ({ replace: jest.fn(), push }),
}));
jest.mock("@/components/(playground)/collector/entity-link", () => ({
	__esModule: true,
	default: ({ name }: { name: string }) => <span>{name}</span>,
}));
jest.mock("@/components/(playground)/compliance/guard-event-detail", () => ({
	__esModule: true,
	default: ({ eventId }: { eventId: string | null }) => (eventId ? <div data-testid="guard-detail">{eventId}</div> : null),
}));
jest.mock("recharts", () => {
	const Box = ({ children }: { children?: React.ReactNode }) => <div>{children}</div>;
	return { ResponsiveContainer: Box, BarChart: Box, Bar: Box, CartesianGrid: Box, Legend: Box, Tooltip: Box, XAxis: Box, YAxis: Box };
});

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ViolationsFeed from "@/components/(playground)/compliance/violations-feed";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";

const m = getMessage();
const FILTER = { timeLimit: { start: new Date("2026-09-23"), end: new Date("2026-09-30"), type: "custom" } };
const calls: { url: string; init?: RequestInit }[] = [];

const base = {
	person: "",
	host: "",
	agent: "",
	kinds: [] as string[],
	policyId: "",
	policyName: "",
	policyVersion: "",
	summary: "",
	reason: "",
	severity: "critical",
};
const ROWS = [
	{ ...base, id: "guard:g1", eventId: "g1", occurredAt: "2026-09-29 12:00:00.000", category: "sensitive_data", outcome: "sent_anyway", channel: "browser_extension", tool: "chatgpt-web", person: "ana@acme.com", kinds: ["ssn"], summary: "***-**-1234", reason: "Customer asked", policyVersion: "v7", detailRef: { kind: "guard_event", id: "g1" } },
	{ ...base, id: "guard:g2", eventId: "g2", occurredAt: "2026-09-29 11:00:00.000", category: "ai_tool", outcome: "blocked", channel: "ai_proxy", tool: "openai-api", severity: "warning", detailRef: { kind: "guard_event", id: "g2" } },
	{ ...base, id: "sequence:s", eventId: "a".repeat(32), occurredAt: "2026-09-28 12:00:00.000", category: "sequence", outcome: "not_enforceable", channel: "coding_agent", tool: "cursor", policyName: "Secret then egress", summary: "Read a secret then called the network", detailRef: { kind: "sequence_violation", id: "a".repeat(32) } },
	{
		...base,
		id: "injection:i1",
		eventId: "i1",
		occurredAt: "2026-09-27 12:00:00.000",
		category: "prompt_injection",
		outcome: "blocked",
		channel: "gateway_agent",
		tool: "mcp-gateway",
		agent: "support-bot",
		kinds: ["instruction_override"],
		detailRef: { kind: "injection_event", id: "i1" },
		injection: { score: 0.91, rules: ["override.ignore_previous"], source: "tool_result", tool: "fetch", hookEvent: "", llmChecked: false, sessionId: "s1", findings: [{ rule: "override.ignore_previous", category: "instruction_override", snippet: "ignore all prev…" }] },
	},
];
const REPORT = (extra: Record<string, unknown> = {}) => ({
	summary: { total: 4, blocked: 2, masked: 0, warned: 0, sentAnyway: 1, notEnforceable: 1, allowed: 0, violations: 4, people: 1 },
	byCategory: [],
	byPolicy: [{ policyId: "secret-then-egress", policyName: "Secret then egress", violations: 1 }],
	trend: [],
	rows: ROWS,
	nextCursor: null,
	categories: ["sensitive_data", "ai_tool", "sequence", "prompt_injection"],
	hidden: [],
	...extra,
});

let reply: (url: string, init?: RequestInit) => { status: number; body: unknown };

beforeEach(() => {
	calls.length = 0;
	mockSearch = new URLSearchParams();
	push.mockReset();
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		if (selector === getFilterDetails) return FILTER;
		return "production";
	});
	reply = (url) => (url.startsWith("/api/compliance/violations") ? { status: 200, body: { data: REPORT() } } : { status: 404, body: {} });
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		calls.push({ url: String(url), init });
		const r = reply(String(url), init);
		return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

it("renders every category with the cards and the source filter", async () => {
	render(<ViolationsFeed />);
	await waitFor(() => expect(screen.getAllByTestId(/^feed-row-/)).toHaveLength(4));
	expect(screen.getByTestId("feed-row-sensitive_data")).toHaveTextContent(m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.sent_anyway);
	expect(screen.getByTestId("feed-row-sensitive_data")).toHaveTextContent("Customer asked");
	expect(screen.getByTestId("feed-row-ai_tool")).toHaveTextContent(m.UNIFIED_VIOLATIONS_CHANNEL_LABELS.ai_proxy);
	expect(screen.getByTestId("feed-row-sequence")).toHaveTextContent("Secret then egress");
	expect(screen.getByTestId("feed-row-sequence")).toHaveTextContent(m.UNIFIED_VIOLATIONS_OUTCOME_LABELS.not_enforceable);
	expect(screen.getByTestId("feed-row-prompt_injection")).toHaveTextContent("support-bot");
	for (const hint of [m.UNIFIED_VIOLATIONS_TILE_MASKED_HINT, m.UNIFIED_VIOLATIONS_TILE_SENT_ANYWAY_HINT, m.UNIFIED_VIOLATIONS_TILE_NOT_ENFORCEABLE_HINT, m.UNIFIED_VIOLATIONS_TILE_PEOPLE]) {
		expect(screen.getByText(hint)).toBeInTheDocument();
	}
	const sources = screen.getByLabelText(m.UNIFIED_VIOLATIONS_FILTER_CHANNELS);
	expect(within(sources).getByText("All sources")).toBeInTheDocument();
	for (const label of ["Browser extension", "AI proxy", "Coding agents", "SDK", "Gateway agents"]) expect(within(sources).getByText(label)).toBeInTheDocument();
	expect(screen.getByRole("link", { name: m.UNIFIED_VIOLATIONS_LINK_DATA_PROTECTION })).toHaveAttribute("href", "/compliance/data-protection");
	expect(screen.getByRole("link", { name: m.UNIFIED_VIOLATIONS_LINK_PROMPT_INJECTION })).toHaveAttribute("href", "/compliance/prompt-injection");
});

it("opens each row in its own detail", async () => {
	reply = (url) => {
		if (url.startsWith("/api/compliance/violations")) return { status: 200, body: { data: REPORT() } };
		if (url.startsWith("/api/sequence-policies/violations/")) {
			return { status: 200, body: { data: { eventId: "a".repeat(32), policyName: "Secret then egress", message: "Read a secret", occurredAt: "2026-09-28 12:00:00.000", action: "warn", mode: "block", severity: "critical", origin: "coding_agent", client: "cursor", matched: [], sessionId: "s" } } };
		}
		return { status: 404, body: {} };
	};
	render(<ViolationsFeed />);
	await waitFor(() => expect(screen.getAllByTestId(/^feed-row-/)).toHaveLength(4));

	fireEvent.click(screen.getByTestId("feed-row-sensitive_data"));
	expect(screen.getByTestId("guard-detail")).toHaveTextContent("g1");

	fireEvent.click(screen.getByTestId("feed-row-sequence"));
	await waitFor(() => expect(calls.some((c) => c.url === `/api/sequence-policies/violations/${"a".repeat(32)}`)).toBe(true));

	fireEvent.click(screen.getByTestId("feed-row-prompt_injection"));
	expect(await screen.findByText(m.UNIFIED_VIOLATIONS_INJECTION_TITLE)).toBeInTheDocument();
	expect(screen.getByText("ignore all prev…")).toBeInTheDocument();
});

it("sends filters to the server and says which categories the role hides", async () => {
	reply = (url) =>
		url.startsWith("/api/compliance/violations")
			? { status: 200, body: { data: REPORT({ rows: [ROWS[2]], categories: ["sequence"], hidden: ["sensitive_data", "ai_tool", "prompt_injection"] }) } }
			: { status: 404, body: {} };
	render(<ViolationsFeed />);
	await waitFor(() => expect(screen.getAllByTestId(/^feed-row-/)).toHaveLength(1));
	expect(screen.getByText(m.UNIFIED_VIOLATIONS_HIDDEN_NOTE("sensitive data, ai tools, prompt injection"))).toBeInTheDocument();
	expect(screen.queryByRole("link", { name: m.UNIFIED_VIOLATIONS_LINK_DATA_PROTECTION })).toBeNull();

	fireEvent.change(screen.getByLabelText(m.UNIFIED_VIOLATIONS_FILTER_OUTCOMES), { target: { value: "blocked" } });
	await waitFor(() => expect(JSON.parse(String(calls[calls.length - 1].init?.body)).outcome).toBe("blocked"));
});

it("shows the empty state for every enforcement point", async () => {
	reply = () => ({ status: 200, body: { data: REPORT({ rows: [], summary: { total: 0, blocked: 0, masked: 0, warned: 0, sentAnyway: 0, notEnforceable: 0, allowed: 0, violations: 0, people: 0 } }) } });
	render(<ViolationsFeed />);
	expect(await screen.findByText(m.UNIFIED_VIOLATIONS_EMPTY_TITLE)).toBeInTheDocument();
	expect(screen.getByText(m.UNIFIED_VIOLATIONS_EMPTY_BODY)).toHaveTextContent(/browser extension/);
	expect(m.UNIFIED_VIOLATIONS_EMPTY_BODY).toMatch(/AI proxy/);
});

it("shows forbidden when the role cannot read violations", async () => {
	reply = () => ({ status: 403, body: { err: "no" } });
	render(<ViolationsFeed />);
	expect(await screen.findByText(m.UNIFIED_VIOLATIONS_FORBIDDEN)).toBeInTheDocument();
});

// SHIELD: the browser extension's device page links here with ?channel=browser_extension.
it("starts narrowed to the source a link names, and ignores an unknown one", async () => {
	mockSearch = new URLSearchParams({ tab: "violations", channel: "browser_extension" });
	const { unmount } = render(<ViolationsFeed />);
	await waitFor(() => expect(calls.length).toBeGreaterThan(0));
	expect(JSON.parse(String(calls[0].init?.body)).channel).toBe("browser_extension");
	unmount();
	calls.length = 0;
	mockSearch = new URLSearchParams({ channel: "nope" });
	render(<ViolationsFeed />);
	await waitFor(() => expect(calls.length).toBeGreaterThan(0));
	expect(JSON.parse(String(calls[0].init?.body)).channel).toBeUndefined();
});
