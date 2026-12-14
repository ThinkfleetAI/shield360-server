/** @jest-environment jsdom */
/**
 * SHIELD: the AI investigator panel on a case: what it says in each state, who
 * is offered the button, and that a suggestion links only when a person asks.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import CaseInvestigation from "@/components/(playground)/cases/case-investigation";
import getMessage from "@/constants/messages";

const mockApi = jest.fn();
let mockLoad: Record<string, unknown>;
jest.mock("@/components/(playground)/alerts/parts", () => ({
	Failed: ({ message }: { message: string }) => <p>{message}</p>,
	Loading: () => <p>loading</p>,
	useAlertsData: () => [mockLoad, jest.fn(), jest.fn()],
}));
jest.mock("@/components/(playground)/analyst/finding-body", () => ({
	ConfidenceBadge: ({ confidence }: { confidence: string }) => <span>{confidence}</span>,
	FindingSummary: ({ markdown }: { markdown: string }) => <p>{markdown}</p>,
}));
jest.mock("@/components/(playground)/cases/parts", () => ({ casesApi: (...a: unknown[]) => mockApi(...a) }));
jest.mock("@/components/(playground)/demo/demo-read-only", () => ({ __esModule: true, default: ({ children }: { children: React.ReactNode }) => children }));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const m = getMessage();
const base = { status: "none", reason: null, trigger: null, question: "", queuedAt: null, finishedAt: null, finding: null, suggestions: [] };
const show = (data: Record<string, unknown>, props: Record<string, unknown> = {}) => {
	mockLoad = { state: "ready", data: { ...base, ...data } };
	return render(<CaseInvestigation caseId="c1" canManage closed={false} onLinked={jest.fn()} {...props} />);
};

beforeEach(() => mockApi.mockReset().mockResolvedValue({}));

it("offers a run on a case not investigated yet, and sends the question", async () => {
	show({});
	expect(screen.getByText(m.CASE_AI_NONE)).toBeTruthy();
	fireEvent.change(screen.getByLabelText(m.CASE_AI_QUESTION), { target: { value: "who else" } });
	fireEvent.click(screen.getByRole("button", { name: m.CASE_AI_RUN }));
	await waitFor(() => expect(mockApi).toHaveBeenCalledWith("/api/cases/c1/investigation", { method: "POST", body: JSON.stringify({ question: "who else" }) }));
});

it("offers no run to a reader, on a closed case, or while one is queued", () => {
	const { unmount } = show({}, { canManage: false });
	expect(screen.queryByRole("button", { name: m.CASE_AI_RUN })).toBeNull();
	unmount();
	const closed = show({}, { closed: true });
	expect(screen.queryByRole("button", { name: m.CASE_AI_RUN })).toBeNull();
	closed.unmount();
	show({ status: "pending" });
	expect(screen.getByText(m.ANALYST_INVESTIGATION_PENDING)).toBeTruthy();
	expect(screen.queryByRole("button", { name: m.CASE_AI_RUN })).toBeNull();
});

it("shows what it found as advice, and links a suggestion only when asked", async () => {
	const onLinked = jest.fn();
	show({ status: "done", finding: { confidence: "medium", summary: "It happened" }, suggestions: [{ kind: "detection", ref: "a1", label: "Burst", occurredAt: null }] }, { onLinked });
	expect(screen.getByText("It happened")).toBeTruthy();
	expect(screen.getByText(m.CASE_AI_ADVISORY)).toBeTruthy();
	expect(screen.getByRole("button", { name: m.CASE_AI_RUN_AGAIN })).toBeTruthy();
	expect(mockApi).not.toHaveBeenCalled();
	fireEvent.click(screen.getByRole("button", { name: m.CASE_AI_LINK }));
	await waitFor(() => expect(onLinked).toHaveBeenCalled());
	expect(mockApi).toHaveBeenCalledWith("/api/cases/c1/evidence", { method: "POST", body: JSON.stringify({ evidence: [{ kind: "detection", ref: "a1" }] }) });
});

it("explains a failure, a skip over the cap, and a run past retention", () => {
	const failed = show({ status: "failed", reason: "timeout" });
	expect(screen.getByText(m.ANALYST_INVESTIGATION_FAILED(m.ANALYST_REASON_LABELS.timeout))).toBeTruthy();
	failed.unmount();
	const skipped = show({ status: "skipped", reason: "storm_cap" });
	expect(screen.getByText(m.CASE_AI_STORM_CAP)).toBeTruthy();
	skipped.unmount();
	show({ status: "done" });
	expect(screen.getByText(m.CASE_AI_EXPIRED)).toBeTruthy();
});

it("shows nothing to a viewer who may not read it, and an error it can retry", () => {
	mockLoad = { state: "forbidden", message: "no" };
	const { container, unmount } = render(<CaseInvestigation caseId="c1" canManage={false} closed={false} onLinked={jest.fn()} />);
	expect(container.textContent).toBe("");
	unmount();
	mockLoad = { state: "error", message: "broke" };
	render(<CaseInvestigation caseId="c1" canManage={false} closed={false} onLinked={jest.fn()} />);
	expect(screen.getByText("broke")).toBeTruthy();
});
