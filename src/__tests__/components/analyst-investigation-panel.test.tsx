/**
 * @jest-environment jsdom
 *
 * The Investigation panel under an alert: queued and running, done (collapsed
 * until opened, then the summary, evidence and feedback), skipped with why
 * and "Investigate now" for a role that may triage, and no buttons for one
 * that may not.
 */
jest.mock("react-markdown", () => ({ __esModule: true, default: ({ children }: { children: string }) => <div>{children}</div> }));
jest.mock("next/link", () => ({ __esModule: true, default: ({ href, children, ...rest }: any) => <a href={href} {...rest}>{children}</a> }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: () => ({}) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import InvestigationPanel from "@/components/(playground)/analyst/investigation-panel";
import { DemoProvider } from "@/components/(playground)/demo/demo-banner";
import getMessage from "@/constants/messages";
import type { FindingView, InvestigationView } from "@/lib/platform/analyst/types";

const m = getMessage();

const finding: FindingView = {
	id: "find_1",
	kind: "investigation",
	title: "Investigation: person-1 pasted card numbers",
	summary: "## What happened\nperson-1 hit the guard 4 times.",
	severity: "warning",
	confidence: "high",
	evidence: { links: [{ label: "The alert", href: "/alerts?status=all#alert_1" }], counts: [{ label: "Occurrences", value: 3 }], timeRange: null, subjects: ["person-1"] },
	subjects: [{ alias: "person-1", type: "person" }],
	revealed: false,
	sourceType: "alert",
	sourceId: "alert_1",
	alertEventId: "alert_1",
	status: "new",
	statusChangedAt: null,
	feedback: null,
	feedbackByEmail: null,
	feedbackAt: null,
	feedbackNote: "",
	model: "claude-sonnet-4-5",
	createdAt: "2026-10-01T12:00:00Z",
	updatedAt: "2026-10-01T12:00:00Z",
};

const view = (patch: Partial<InvestigationView>): InvestigationView => ({
	alertId: "alert_1",
	status: "none",
	reason: null,
	trigger: null,
	queuedAt: null,
	finishedAt: null,
	finding: null,
	...patch,
});

beforeEach(() => {
	(global as any).fetch = jest.fn();
});

it("says it is queued or running", () => {
	const { rerender } = render(<InvestigationPanel view={view({ status: "pending" })} canManage onChange={jest.fn()} />);
	expect(screen.getByRole("status")).toHaveTextContent(m.ANALYST_INVESTIGATION_PENDING);
	rerender(<InvestigationPanel view={view({ status: "running" })} canManage onChange={jest.fn()} />);
	expect(screen.getByRole("status")).toHaveTextContent(m.ANALYST_INVESTIGATION_RUNNING);
});

it("opens a finished investigation to its summary, evidence and feedback", () => {
	render(<InvestigationPanel view={view({ status: "done", finding })} canManage onChange={jest.fn()} />);
	expect(screen.queryByText(/hit the guard/)).toBeNull();
	fireEvent.click(screen.getByRole("button", { expanded: false }));
	expect(screen.getByText(/person-1 hit the guard 4 times/)).toBeInTheDocument();
	expect(screen.getByRole("link", { name: "The alert" })).toHaveAttribute("href", "/alerts?status=all#alert_1");
	expect(screen.getByText(m.ANALYST_PSEUDONYMISED_NOTE)).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.ANALYST_FEEDBACK_USEFUL })).toBeInTheDocument();
});

it("says why it was skipped and offers to investigate now, posting the alert id", async () => {
	(global as any).fetch = jest.fn(async () => ({ ok: true, status: 202, json: async () => ({ data: { investigation: view({ status: "pending", trigger: "manual" }) } }) }));
	const onChange = jest.fn();
	render(<InvestigationPanel view={view({ status: "skipped", reason: "storm_cap" })} canManage onChange={onChange} />);
	expect(screen.getByText(m.ANALYST_REASON_LABELS.storm_cap)).toBeInTheDocument();
	fireEvent.click(screen.getByRole("button", { name: m.ANALYST_INVESTIGATE_NOW }));
	await waitFor(() => expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ status: "pending" })));
	const [url, init] = (global as any).fetch.mock.calls[0];
	expect(url).toBe("/api/analyst/investigations");
	expect(JSON.parse(init.body)).toEqual({ alertId: "alert_1" });
});

it("says nothing in the read-only demo when an alert was not investigated, but still shows a finished one", () => {
	const snapshot = {} as never;
	const { container } = render(
		<DemoProvider snapshot={snapshot}>
			<InvestigationPanel view={view({ status: "none" })} canManage onChange={jest.fn()} />
		</DemoProvider>
	);
	expect(container).toBeEmptyDOMElement();
	render(
		<DemoProvider snapshot={snapshot}>
			<InvestigationPanel view={view({ status: "done", finding })} canManage={false} onChange={jest.fn()} />
		</DemoProvider>
	);
	expect(screen.getByText(m.ANALYST_INVESTIGATION)).toBeInTheDocument();
});

it("gives a role that may only read feedback, but no status changes or Investigate now", () => {
	render(<InvestigationPanel view={view({ status: "none" })} canManage={false} onChange={jest.fn()} />);
	expect(screen.getByText(m.ANALYST_INVESTIGATION_NONE)).toBeInTheDocument();
	expect(screen.queryByRole("button")).toBeNull();
	render(<InvestigationPanel view={view({ status: "done", finding })} canManage={false} onChange={jest.fn()} />);
	fireEvent.click(screen.getByRole("button", { expanded: false }));
	expect(screen.getByRole("button", { name: m.ANALYST_FEEDBACK_USEFUL })).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.ANALYST_FEEDBACK_NOISE })).toBeInTheDocument();
	for (const name of [m.ANALYST_ACTION_ACKNOWLEDGE, m.ANALYST_ACTION_RESOLVE, m.ANALYST_ACTION_DISMISS]) expect(screen.queryByRole("button", { name })).toBeNull();
});
