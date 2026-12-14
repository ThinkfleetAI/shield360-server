/** @jest-environment jsdom */
/**
 * SHIELD: AI attack story screen — the timeline with each step's MITRE
 * technique, confidence, cost and evidence; evidence opens in a side panel
 * on the same screen; "Block this" only for those who may act; and the
 * empty and failed states.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { AttackStoryView } from "@/lib/platform/analyst/case-investigation/attack-story/types";

const mockLoad = jest.fn();
const mockApi = jest.fn();

jest.mock("@/components/(playground)/alerts/parts", () => ({ useAlertsData: () => [mockLoad(), jest.fn(), jest.fn()] }));
jest.mock("@/components/(playground)/cases/parts", () => ({ casesApi: (...a: unknown[]) => mockApi(...a) }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
jest.mock("@/components/(playground)/cases/attack-story/evidence-panel", () => ({
	__esModule: true,
	default: ({ evidence }: { evidence: { label: string } | null }) => (evidence ? <div data-testid="panel">{evidence.label}</div> : null),
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

import AttackStory from "@/components/(playground)/cases/attack-story/attack-story";

const cost = { aiUsd: 0.002, aiTokens: 500, computeUsd: 0.12, serverMs: 120 };
const view = (over: Partial<AttackStoryView> = {}): AttackStoryView => ({
	status: "done",
	reason: null,
	trigger: "manual",
	windowHours: 2,
	queuedAt: "2026-11-17T10:00:00.000Z",
	finishedAt: "2026-11-17T10:01:00.000Z",
	clientAddress: null,
	canAct: true,
	canBuild: true,
	story: {
		version: 1,
		builtAt: "2026-11-17T10:01:00.000Z",
		window: { start: "2026-11-17T08:00:00.000Z", end: "2026-11-17T12:00:00.000Z" },
		client: { network: "203.0.113.0/24", kind: "tool", country: "NL", byAddress: true, isSubject: false },
		summary: "SQL injection on login, blocked at Edge.",
		narratedBy: "ai",
		steps: [
			{
				id: "s1",
				stage: "exploit",
				title: "SQLi on login",
				narrative: "Edge blocked it.",
				at: "2026-11-17T10:00:00.000Z",
				evidence: [{ ref: "request:a:b", kind: "request", at: "2026-11-17T10:00:00.000Z", label: "GET /login → 403 · waf.blocked" }],
				tactic: { id: "TA0001", name: "Initial Access" },
				technique: { id: "T1190", name: "Exploit Public-Facing Application" },
				confidence: "high",
				cost,
			},
		],
		path: { nodes: [{ id: "client", kind: "client", label: "203.0.113.0/24" }], edges: [] },
		totals: cost,
		dropped: 1,
		truncated: false,
	},
	...over,
});

beforeEach(() => jest.clearAllMocks());

it("shows each step with its technique, confidence, cost and evidence", () => {
	mockLoad.mockReturnValue({ state: "ready", data: view() });
	render(<AttackStory caseId="case00000000000000000000001" />);
	expect(screen.getByText("SQLi on login")).toBeInTheDocument();
	expect(screen.getByText(/T1190 Exploit Public-Facing Application/)).toBeInTheDocument();
	expect(screen.getByText("High confidence")).toBeInTheDocument();
	expect(screen.getAllByText(/Estimated cost of this traffic/).length).toBeGreaterThan(0);
	expect(screen.getByText(/1 proposed step was left out/)).toBeInTheDocument();
	expect(screen.getByTestId("attack-story-path")).toBeInTheDocument();
});

it("opens evidence in a side panel on the same screen, with no link out", () => {
	mockLoad.mockReturnValue({ state: "ready", data: view() });
	const { container } = render(<AttackStory caseId="case00000000000000000000001" />);
	fireEvent.click(screen.getByText(/GET \/login/));
	expect(screen.getByTestId("panel")).toHaveTextContent("GET /login");
	expect(container.querySelectorAll("a").length).toBe(0);
});

it("blocks through the case's action route", async () => {
	mockLoad.mockReturnValue({ state: "ready", data: view() });
	mockApi.mockResolvedValue({ outcome: "blocked", existing: false, network: "203.0.113.0/24" });
	render(<AttackStory caseId="case00000000000000000000001" />);
	fireEvent.click(screen.getByRole("button", { name: "Block this" }));
	await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/cases/case00000000000000000000001/attack-story/actions", { method: "POST", body: JSON.stringify({ stepId: "s1", action: "block" }) }));
});

it("offers no block or build to those who may not", () => {
	mockLoad.mockReturnValue({ state: "ready", data: view({ canAct: false, canBuild: false }) });
	render(<AttackStory caseId="case00000000000000000000001" />);
	expect(screen.queryByRole("button", { name: "Block this" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Rebuild" })).toBeNull();
	expect(screen.queryByRole("button", { name: "Open case note" })).toBeNull();
});

it("shows the empty and failed states", () => {
	mockLoad.mockReturnValue({ state: "ready", data: view({ status: "none", story: null }) });
	const { unmount } = render(<AttackStory caseId="case00000000000000000000001" />);
	expect(screen.getByRole("button", { name: "Build attack story" })).toBeInTheDocument();
	unmount();
	mockLoad.mockReturnValue({ state: "ready", data: view({ status: "failed", reason: "timeout", story: null }) });
	render(<AttackStory caseId="case00000000000000000000001" />);
	expect(screen.getByText(/The attack story failed: the model took too long/)).toBeInTheDocument();
});
