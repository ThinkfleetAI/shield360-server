/**
 * @jest-environment jsdom
 *
 * The analyst's checks in the Findings inbox: the savings total with the
 * inbox filtered to cost, "Run checks now" for a role that may triage (and
 * not while it is cooling down), and a check's finding showing its monthly
 * estimate, what to do, what it rests on, where it is documented, and that a
 * scan resolved it.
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

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import ChecksBar from "@/components/(playground)/analyst/checks-bar";
import FindingBody from "@/components/(playground)/analyst/finding-body";
import getMessage from "@/constants/messages";
import type { ChecksStatusView, FindingView } from "@/lib/platform/analyst/types";

const m = getMessage();

const status = (patch: Partial<ChecksStatusView> = {}): ChecksStatusView => ({
	lastScan: { startedAt: "2026-10-01T04:00:00Z", finishedAt: "2026-10-01T04:01:00Z", outcome: "ok", trigger: "schedule", running: false, raised: 3, resolved: 1, failedChecks: [] },
	savings: { monthlyLow: 90, monthlyHigh: 305.5, currency: "USD", findings: 2 },
	canManage: true,
	nextManualRunAt: null,
	checks: [],
	...patch,
});

const costFinding: FindingView = {
	id: "find_1",
	kind: "cost",
	title: "Claude Team: 3 seats to review, up to $90–$120 a month",
	summary: "Claude Team costs $30 a seat a month.",
	severity: "info",
	confidence: "medium",
	evidence: {
		links: [{ label: "Subscriptions", href: "/costs?tab=subscriptions" }],
		counts: [{ label: "Idle seats", value: 1 }],
		timeRange: null,
		subjects: [],
		check: { id: "idle_seats", remediation: "Reclaim the idle seats.", docs: "https://docs.shield360.ai/latest/shield360/ai-analyst#idle-seats", assumptions: ["Seats assigned in the last 14 days are left out."], autoResolved: true },
		estimate: { monthlyLow: 90, monthlyHigh: 120, currency: "USD" },
	},
	subjects: [],
	revealed: false,
	sourceType: "check",
	sourceId: "idle_seats",
	alertEventId: null,
	status: "resolved",
	statusChangedAt: null,
	feedback: null,
	feedbackByEmail: null,
	feedbackAt: null,
	feedbackNote: "",
	model: null,
	createdAt: "2026-10-01T12:00:00Z",
	updatedAt: "2026-10-01T12:00:00Z",
};

beforeEach(() => {
	(global as any).fetch = jest.fn();
	statusHolder.data = status();
});

describe("the checks bar", () => {
	it("shows the savings total with the inbox filtered to cost", () => {
		render(<ChecksBar showSavings onRan={jest.fn()} />);
		expect(screen.getByText(m.ANALYST_SAVINGS_VALUE("$90–$306", 2))).toBeTruthy();
		expect(screen.getByText(m.ANALYST_SAVINGS_NOTE)).toBeTruthy();
	});

	it("says there is nothing to save when there are no open cost findings, and hides the total otherwise", () => {
		statusHolder.data = status({ savings: { monthlyLow: 0, monthlyHigh: 0, currency: "USD", findings: 0 } });
		const { rerender } = render(<ChecksBar showSavings onRan={jest.fn()} />);
		expect(screen.getByText(m.ANALYST_SAVINGS_NONE)).toBeTruthy();
		rerender(<ChecksBar showSavings={false} onRan={jest.fn()} />);
		expect(screen.queryByText(m.ANALYST_SAVINGS_NONE)).toBeNull();
	});

	it("runs the checks for a role that may triage, then reloads the inbox", async () => {
		const onRan = jest.fn();
		(global as any).fetch = jest.fn(async () => ({ ok: true, status: 200, json: async () => ({ data: { summary: { raised: 2, reopened: 1, resolved: 0 }, status: status() } }) }));
		render(<ChecksBar showSavings={false} onRan={onRan} />);
		fireEvent.click(screen.getByRole("button", { name: m.ANALYST_CHECKS_RUN_NOW }));
		await waitFor(() => expect(onRan).toHaveBeenCalled());
		const [url, init] = (global as any).fetch.mock.calls[0];
		expect(url).toBe("/api/analyst/checks");
		expect(init).toMatchObject({ method: "POST", body: "{}" });
	});

	it("offers no button to a reader, and none while cooling down or running", () => {
		statusHolder.data = status({ canManage: false });
		const { rerender } = render(<ChecksBar showSavings={false} onRan={jest.fn()} />);
		expect(screen.queryByRole("button")).toBeNull();
		statusHolder.data = status({ nextManualRunAt: new Date(Date.now() + 5 * 60_000).toISOString() });
		rerender(<ChecksBar showSavings={false} onRan={jest.fn()} />);
		expect((screen.getByRole("button", { name: m.ANALYST_CHECKS_RUN_NOW }) as HTMLButtonElement).disabled).toBe(true);
	});

	it("says when checks could not run", () => {
		statusHolder.data = status({ lastScan: { ...status().lastScan!, failedChecks: ["retry_waste", "plan_fit"], outcome: "partial" } });
		render(<ChecksBar showSavings={false} onRan={jest.fn()} />);
		expect(screen.getByText(m.ANALYST_CHECKS_FAILED_NOTE(2))).toBeTruthy();
	});
});

describe("a check's finding", () => {
	it("shows the estimate, what to do, what it rests on, the documentation and that a scan resolved it", () => {
		render(<FindingBody finding={costFinding} canManage={false} onChange={jest.fn()} />);
		expect(screen.getByText(m.ANALYST_ESTIMATE_PER_MONTH("$90–$120"))).toBeTruthy();
		expect(screen.getByText("Reclaim the idle seats.")).toBeTruthy();
		expect(screen.getByText("Seats assigned in the last 14 days are left out.")).toBeTruthy();
		expect(screen.getByText(m.ANALYST_AUTO_RESOLVED)).toBeTruthy();
		const docs = screen.getByText(m.ANALYST_CHECK_DOCS).closest("a")!;
		expect(docs.getAttribute("href")).toBe("https://docs.shield360.ai/latest/shield360/ai-analyst#idle-seats");
		expect(docs.getAttribute("rel")).toBe("noopener noreferrer");
	});
});
