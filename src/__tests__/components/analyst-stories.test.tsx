/**
 * @jest-environment jsdom
 *
 * Stories and drift in the Findings inbox: a story's timeline with each
 * signal linked to its page, its score and what feedback did; a drift
 * finding's dimensions, changed first, before and after; and "Run checks
 * now" narrowed to the kind the inbox is filtered to.
 */
jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));
const statusHolder: { data: any } = { data: null };
jest.mock("@/components/(playground)/alerts/parts", () => ({
	...jest.requireActual("@/components/(playground)/alerts/parts"),
	useAlertsData: () => [{ state: "ready", data: statusHolder.data }, jest.fn(), jest.fn()],
}));

import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import ChecksBar from "@/components/(playground)/analyst/checks-bar";
import FindingBody from "@/components/(playground)/analyst/finding-body";
import getMessage from "@/constants/messages";
import type { ChecksStatusView, FindingView } from "@/lib/platform/analyst/types";

const m = getMessage();

const base: Omit<FindingView, "kind" | "evidence" | "title"> = {
	id: "find_1",
	summary: "Summary.",
	severity: "warning",
	confidence: "high",
	subjects: [{ alias: "person-1", type: "person" }],
	revealed: false,
	sourceType: "check",
	sourceId: "story_pass",
	alertEventId: null,
	status: "new",
	statusChangedAt: null,
	feedback: null,
	feedbackByEmail: null,
	feedbackAt: null,
	feedbackNote: "",
	model: null,
	createdAt: "2026-10-01T12:00:00Z",
	updatedAt: "2026-10-01T12:00:00Z",
};

const story: FindingView = {
	...base,
	kind: "story",
	title: "Possible data exfiltration through a new MCP tool: person-1",
	evidence: {
		links: [{ label: "Agents", href: "/agents" }],
		counts: [],
		timeRange: null,
		subjects: ["person-1"],
		story: {
			subjectType: "person",
			subjectName: null,
			score: 10.5,
			rawScore: 15,
			weight: 0.7,
			floor: 8,
			pattern: "mcp_exfiltration",
			patterns: ["mcp_exfiltration"],
			spanMinutes: 40,
			truncated: 0,
			sourcesUnavailable: [],
			timeline: [
				{ family: "new_mcp_tool", count: 3, firstAt: "2026-10-01T08:00:00Z", lastAt: "2026-10-01T08:05:00Z", destinations: 1, href: "/agents" },
				{ family: "outbound_new_domain", count: 4, firstAt: "2026-10-01T08:45:00Z", lastAt: "2026-10-01T08:50:00Z", destinations: 2, href: "/agents" },
			],
		},
	},
};

const drift: FindingView = {
	...base,
	kind: "drift",
	sourceId: "behaviour_drift",
	title: "Behavior drift: agent claude-code (tool mix)",
	subjects: [],
	evidence: {
		links: [],
		counts: [],
		timeRange: null,
		subjects: [],
		drift: {
			subjectType: "agent",
			subjectName: "claude-code",
			score: 0.36,
			threshold: 0.3,
			baselineWeeks: 4,
			week: { start: "2026-09-24T00:00:00Z", end: "2026-10-01T00:00:00Z" },
			dimensions: [
				{ key: "volume", before: 100, after: 100, change: 0, changed: false },
				{ key: "tool_mix", before: 0.2, after: 0.7, change: 0.5, changed: true, toward: "write" },
			],
		},
	},
};

const status = (): ChecksStatusView => ({
	lastScan: null,
	savings: { monthlyLow: 0, monthlyHigh: 0, currency: "USD", findings: 0 },
	canManage: true,
	nextManualRunAt: null,
	checks: [],
});

beforeEach(() => {
	(global as any).fetch = jest.fn();
	statusHolder.data = status();
});

describe("a story", () => {
	it("shows its timeline, each signal linked to where it is, and its score and feedback weight", () => {
		render(<FindingBody finding={story} canManage onChange={jest.fn()} />);
		expect(screen.getByText(m.ANALYST_STORY_VIEW_HEADING)).toBeTruthy();
		const table = screen.getByRole("table");
		const rows = within(table).getAllByRole("row");
		expect(rows).toHaveLength(3);
		const link = within(rows[1]).getByRole("link", { name: m.ANALYST_STORY_OPEN(m.ANALYST_STORY_FAMILY_LABELS.new_mcp_tool) });
		expect(link.getAttribute("href")).toBe("/agents");
		expect(within(rows[2]).getByText("2")).toBeTruthy();
		expect(screen.getByText(new RegExp(m.ANALYST_STORY_WEIGHT_NOTE(0.7).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")))).toBeTruthy();
	});
});

describe("a drift finding", () => {
	it("lists the dimensions, changed first, with before and after", () => {
		render(<FindingBody finding={drift} canManage={false} onChange={jest.fn()} />);
		const rows = within(screen.getByRole("table")).getAllByRole("row");
		expect(within(rows[1]).getByText(m.ANALYST_DRIFT_DIMENSION_LABELS.tool_mix)).toBeTruthy();
		expect(within(rows[1]).getByText("20%")).toBeTruthy();
		expect(within(rows[1]).getByText("70%")).toBeTruthy();
		expect(within(rows[1]).getByText(m.ANALYST_DRIFT_LINE(drift.evidence.drift!.dimensions[1]))).toBeTruthy();
		expect(within(rows[2]).getByText(m.ANALYST_DRIFT_DIMENSION_LABELS.volume)).toBeTruthy();
	});
});

describe("running one kind now", () => {
	it("runs only the kind the inbox is filtered to", async () => {
		(global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: { summary: { raised: 1, reopened: 0, resolved: 0 }, status: status() } }) }));
		const onRan = jest.fn();
		render(<ChecksBar showSavings={false} kind="story" onRan={onRan} />);
		fireEvent.click(screen.getByRole("button", { name: m.ANALYST_CHECKS_RUN_KIND.story }));
		await waitFor(() => expect(onRan).toHaveBeenCalled());
		expect((global as any).fetch.mock.calls[0][1]).toMatchObject({ method: "POST", body: JSON.stringify({ kind: "story" }) });
	});

	it("runs everything when the inbox is filtered to a kind that is not a check's", () => {
		render(<ChecksBar showSavings={false} kind="investigation" onRan={jest.fn()} />);
		expect(screen.getByRole("button", { name: m.ANALYST_CHECKS_RUN_NOW })).toBeTruthy();
	});
});
