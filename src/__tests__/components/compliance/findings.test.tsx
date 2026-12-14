/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → Findings and the findings panel on Controls: loading,
 * failed (with a retry), empty, the list and a finding's timeline, no forms
 * for a role that may only read, and suggestions offered (pre-filled) only to
 * those who may raise findings.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
let mockSearch = "";
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(mockSearch),
	usePathname: () => "/compliance/findings",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), loading: jest.fn() } }));

type Reply = { body: any };
let routes: Record<string, Reply> = {};
const mockCalls: { url: string; method?: string; body?: string }[] = [];
jest.mock("@/utils/api", () => ({
	getRequestHeaders: () => ({}),
	getData: jest.fn(async ({ url, method, body }: { url: string; method?: string; body?: string }) => {
		mockCalls.push({ url, method, body });
		const key = `${method || "POST"} ${String(url).split("?")[0]}`;
		return (routes[key] || { body: { err: "Not found" } }).body;
	}),
}));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import Findings from "@/components/(playground)/compliance/findings";
import FindingSuggestions from "@/components/(playground)/compliance/finding-suggestions";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
const ID = "clx0abc123def456ghi789jkl";
const summary = (patch: Record<string, number> = {}) => ({ total: 1, open: 1, overdue: 1, reviewDue: 0, accepted: 0, closed: 0, bySeverity: { low: 0, medium: 0, high: 1, critical: 0 }, ...patch });
const finding = {
	id: ID,
	source: "control_gap",
	framework: "iso_42001",
	controlIds: ["A.6.2.7"],
	riskId: null,
	title: "Agent approvals bypassed",
	description: "",
	severity: "high",
	owner: "Platform team",
	dueDate: "2026-10-01",
	status: "contained",
	containment: "Paused the agent",
	rootCause: "",
	actionPlan: "",
	actionDoneAt: null,
	effectivenessReviewAt: null,
	effectivenessBasis: null,
	effectivenessReason: "",
	acceptanceJustification: "",
	acceptanceApprover: "",
	suggestionKey: null,
	createdByUserId: "user_a",
	createdAt: "2026-09-20T10:00:00.000Z",
	updatedAt: "2026-09-21T10:00:00.000Z",
	closedAt: null,
	overdue: true,
	reviewDue: false,
};
const events = [
	{ id: "e1", action: "create", fromStatus: null, toStatus: "open", changed: [], basis: null, actorUserId: "user_a", at: "2026-09-20T10:00:00.000Z" },
	{ id: "e2", action: "contain", fromStatus: "open", toStatus: "contained", changed: ["containment"], basis: null, actorUserId: "user_b", at: "2026-09-21T10:00:00.000Z" },
];

let ping = "success";
beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return ping;
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {};
	mockCalls.length = 0;
	ping = "success";
	mockSearch = "";
});

describe("Compliance → Findings", () => {
	it("shows loading while the environment is not ready", () => {
		ping = "loading";
		render(<Findings />);
		expect(screen.getByText(/Loading/)).toBeTruthy();
	});

	it("says when the findings could not be loaded, with a retry", async () => {
		routes["GET /api/governance/findings"] = { body: { err: "Something went wrong." } };
		render(<Findings />);
		expect(await screen.findByText("Something went wrong.")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.CONTROLS_RETRY })).toBeTruthy();
	});

	it("says when nothing has been raised, and points to the suggestions", async () => {
		routes["GET /api/governance/findings"] = { body: { data: { findings: [], summary: summary({ total: 0, open: 0, overdue: 0 }), owners: [], canManage: true } } };
		render(<Findings />);
		expect(await screen.findByText(m.FINDINGS_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.FINDINGS_EMPTY_LINK)).toBeTruthy();
		expect(screen.getByRole("button", { name: m.FINDING_RAISE_TITLE })).not.toHaveProperty("disabled", true);
	});

	it("lists findings and opens one with its timeline; a read-only role gets no forms", async () => {
		routes["GET /api/governance/findings"] = { body: { data: { findings: [finding], summary: summary(), owners: ["Platform team"], canManage: false } } };
		routes[`GET /api/governance/findings/${ID}`] = { body: { data: { finding: { ...finding, events, effectiveness: null }, nextActions: ["record_root_cause", "accept"], canManage: false, names: { user_b: "Bea Example" } } } };
		render(<Findings />);
		expect(await screen.findByText("Agent approvals bypassed")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.FINDING_RAISE_TITLE })).toHaveProperty("disabled", true);
		fireEvent.click(screen.getByText("Agent approvals bypassed"));
		const timeline = await screen.findByTestId("finding-timeline");
		// SHIELD: each step as done and by whom, never the raw user id or "set containment".
		expect(timeline.textContent).toContain(m.FINDING_EVENT_DONE_BY(m.FINDING_EVENT_DONE.contain, "Bea Example"));
		expect(timeline.textContent).toContain("Contained by Bea Example");
		expect(timeline.textContent).not.toContain("set containment");
		expect(timeline.textContent).not.toContain("user_b");
		expect(screen.getByText("Paused the agent")).toBeTruthy();
		expect(screen.getByText(m.FINDING_READ_ONLY)).toBeTruthy();
		expect(screen.queryByTestId("finding-actions")).toBeNull();
	});

	it("offers the next step to a role that may change findings, and sends only what it records", async () => {
		mockSearch = `finding=${ID}`;
		routes["GET /api/governance/findings"] = { body: { data: { findings: [finding], summary: summary(), owners: [], canManage: true } } };
		routes[`GET /api/governance/findings/${ID}`] = { body: { data: { finding: { ...finding, events, effectiveness: null }, nextActions: ["record_root_cause", "accept"], canManage: true, names: {} } } };
		routes[`PATCH /api/governance/findings/${ID}`] = { body: { data: { finding, changed: ["rootCause"] } } };
		render(<Findings />);
		// The page loads the finding, its events and its links before the actions
		// render; under a full parallel Jest run that can pass the 1 s default.
		await screen.findByTestId("finding-actions", {}, { timeout: 5000 });
		const button = screen.getByRole("button", { name: m.FINDING_ACTION_LABELS.record_root_cause });
		expect(button).toHaveProperty("disabled", true);
		fireEvent.change(screen.getByLabelText(m.FINDING_FIELD_ROOT_CAUSE), { target: { value: "No second approver" } });
		fireEvent.click(button);
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true), { timeout: 5000 });
		const call = mockCalls.find((c) => c.method === "PATCH")!;
		expect(JSON.parse(call.body!)).toEqual({ action: "record_root_cause", rootCause: "No second approver" });
	});
});

describe("Controls → findings panel", () => {
	const suggestion = {
		key: "control_gap:iso_42001:A.6.2.7",
		source: "control_gap",
		framework: "iso_42001",
		controlId: "A.6.2.7",
		controlTitle: "AI system documentation",
		since: "2026-10-05",
		reasons: ["audit.active"],
		prefill: { title: "A.6.2.7 not met: AI system documentation", description: "Gap since 2026-10-05.", severity: "medium", source: "control_gap", framework: "iso_42001", controlIds: ["A.6.2.7"], dueDate: "2026-11-09", suggestionKey: "control_gap:iso_42001:A.6.2.7" },
	};

	it("shows open and overdue findings, and no suggestions to a role that may not raise them", async () => {
		routes["GET /api/governance/findings"] = { body: { data: { findings: [], summary: summary(), owners: [], canManage: false } } };
		render(<FindingSuggestions framework="iso_42001" frameworkName="ISO/IEC 42001" reloadKey="a" />);
		expect(await screen.findByText(m.FINDINGS_ON_CONTROLS_OVERDUE(1))).toBeTruthy();
		expect(mockCalls.some((c) => c.url.includes("/suggestions"))).toBe(false);
	});

	it("offers suggestions with a pre-filled raise form, and creates nothing until it is sent", async () => {
		routes["GET /api/governance/findings"] = { body: { data: { findings: [], summary: summary({ overdue: 0 }), owners: [], canManage: true } } };
		routes["GET /api/governance/findings/suggestions"] = { body: { data: { framework: "iso_42001", suggestions: [suggestion] } } };
		render(<FindingSuggestions framework="iso_42001" frameworkName="ISO/IEC 42001" reloadKey="a" />);
		expect(await screen.findByText("AI system documentation")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.FINDING_RAISE }));
		expect(((await screen.findByLabelText(m.FINDING_FIELD_TITLE)) as HTMLInputElement).value).toBe(suggestion.prefill.title);
		expect((screen.getByLabelText(m.FINDING_FIELD_CONTROLS) as HTMLInputElement).disabled).toBe(true);
		expect(mockCalls.some((c) => c.method === "POST")).toBe(false);
	});

	it("says nothing at all when findings cannot be read", async () => {
		routes["GET /api/governance/findings"] = { body: { err: "Forbidden" } };
		const { container } = render(<FindingSuggestions framework="iso_42001" frameworkName="ISO/IEC 42001" reloadKey="a" />);
		await waitFor(() => expect(mockCalls.length).toBeGreaterThan(0));
		expect(container.textContent).toBe("");
	});
});
