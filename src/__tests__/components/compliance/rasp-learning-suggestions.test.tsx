/**
 * @jest-environment jsdom
 *
 * SHIELD: Detections → RASP decisions → Suggested: suggestions with their
 * evidence and reasoning, accept (with the entry when the reports did not
 * name it) and dismiss, the thresholds form, run now, a read-only caller
 * without buttons, and the loading, empty, disabled and error states. The
 * queue shows them in a Suggested tab and a learned rule in the Decided view.
 */
jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
jest.mock("@/utils/api", () => ({ getRequestHeaders: (h?: Record<string, string>) => h || {} }));
jest.mock("@/helpers/client/filter", () => ({ getFilterParamsForDashboard: (f: { timeLimit: unknown }) => ({ timeLimit: f.timeLimit }) }));

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import RaspLearningSuggestions from "@/components/(playground)/compliance/rasp-learning-suggestions";
import RaspDecisionQueue from "@/components/(playground)/compliance/rasp-decision-queue";
import getMessage from "@/constants/messages";
import type { LearningResponse, LearningSuggestionView } from "@/lib/security/rasp/learning";
import { getPingStatus } from "@/selectors/database-config";
import { getFilterDetails } from "@/selectors/filter";
import { useRootStore } from "@/store";

const m = getMessage();
const EVIDENCE = { observations: 40, distinctDays: 6, firstSeen: "2026-10-18T09:00:00.000Z", lastSeen: "2026-10-30T09:00:00.000Z", exampleRoute: "/api/orders/:id", windowDays: 14, sinks: ["http.request"] };
const HOST: LearningSuggestionView = {
	id: "cklearnsuggestion00000001",
	kind: "allow",
	app: "orders-api",
	attack: "outbound",
	rule: "outbound.not_allowed",
	route: "/api/orders/:id",
	proposal: { kind: "allow", list: "outboundHosts", value: null },
	evidence: { ...EVIDENCE, candidates: [{ host: "partner.example.com", calls: 900, days: 7 }, { host: "api.stripe.com", calls: 50, days: 4 }] },
	createdAt: "2026-10-30T04:23:00.000Z",
	updatedAt: "2026-10-30T04:23:00.000Z",
};
const COMMAND: LearningSuggestionView = { ...HOST, id: "cklearnsuggestion00000002", attack: "shell_spawn", rule: "shell_spawn.shell", route: "/jobs/run", proposal: { kind: "allow", list: "commands", value: null }, evidence: { ...EVIDENCE, exampleRoute: "/jobs/run" } };
const RULE: LearningSuggestionView = {
	...HOST,
	id: "cklearnsuggestion00000003",
	kind: "rule",
	attack: "custom_rule",
	rule: "custom.learn-m-0123456789ab",
	proposal: { kind: "rule", template: "method_guard", ruleId: "learn-m-0123456789ab", name: "Learned: /api/orders/:id only serves GET", expression: 'app.name == "orders-api" && request.route == "/api/orders/:id" && !(request.method in ["GET", "HEAD", "OPTIONS"])', action: "block" },
	evidence: { ...EVIDENCE, methods: ["PUT"], normalMethods: ["GET"], normalRequests: 4000 },
};
const data = (over: Partial<LearningResponse> = {}): LearningResponse => ({
	suggestions: [HOST, COMMAND, RULE],
	thresholds: { enabled: true, windowDays: 14, minObservations: 20, minDistinctDays: 5 },
	lastRunAt: "2026-10-30T04:23:00.000Z",
	canManage: true,
	...over,
});

let reply: (url: string, method: string, body: unknown) => { status: number; body: unknown };

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getFilterDetails) return { timeLimit: {} };
		return undefined;
	});
	reply = () => ({ status: 200, body: { data: data() } });
	global.fetch = jest.fn(async (url: string, init?: RequestInit) => {
		const r = reply(String(url), init?.method || "GET", init?.body ? JSON.parse(String(init.body)) : undefined);
		return { ok: r.status < 400, status: r.status, json: async () => r.body } as Response;
	}) as unknown as typeof fetch;
});

const calls = () => (global.fetch as jest.Mock).mock.calls.map(([u, init]) => ({ url: String(u), method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined }));

it("shows a loading state, then suggestions with evidence and reasoning", async () => {
	render(<RaspLearningSuggestions />);
	expect(screen.getByText(/Loading/)).toBeInTheDocument();
	await waitFor(() => expect(screen.getByText(m.RASP_LEARN_TITLE_ALLOW(null, m.RASP_LEARN_ALLOW_LIST_LABELS.outboundHosts))).toBeInTheDocument());
	expect(screen.getByText(m.RASP_LEARN_REASON_ALLOW(40, 6, 14, "/api/orders/:id"))).toBeInTheDocument();
	// Span hosts are context to check, never a pre-filled entry.
	expect(screen.getByText("partner.example.com, api.stripe.com")).toBeInTheDocument();
	expect(screen.getByText(RULE.proposal.kind === "rule" ? RULE.proposal.expression : "")).toBeInTheDocument();
	expect(screen.getByText(m.RASP_LEARN_REASON_METHOD(4000, "GET", "PUT"))).toBeInTheDocument();
	expect(screen.getByText(m.RASP_LEARN_SETTINGS_SUMMARY(14, 20, 5))).toBeInTheDocument();
	expect(calls()[0]).toMatchObject({ url: "/api/app-security/rasp/learning", method: "GET" });
});

it("accepts a suggestion through its accept route, then reloads and tells the queue", async () => {
	const onDecided = jest.fn();
	render(<RaspLearningSuggestions onDecided={onDecided} />);
	const title = m.RASP_LEARN_TITLE_ALLOW(null, m.RASP_LEARN_ALLOW_LIST_LABELS.outboundHosts);
	await waitFor(() => expect(screen.getAllByText(title).length).toBeGreaterThan(0));
	fireEvent.click(screen.getAllByRole("button", { name: m.RASP_LEARN_ACCEPT_FOR(title) })[0]);
	expect(screen.getByLabelText(m.RASP_LEARN_VALUE_LABEL)).toHaveValue("");
	fireEvent.change(screen.getByLabelText(m.RASP_LEARN_VALUE_LABEL), { target: { value: "partner.example.com" } });
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_CONFIRM }));
	await waitFor(() => expect(onDecided).toHaveBeenCalled());
	expect(calls().find((c) => c.url.endsWith("/accept"))).toEqual({ url: `/api/app-security/rasp/learning/suggestions/${HOST.id}/accept`, method: "POST", body: { value: "partner.example.com", note: "" } });
});

it("asks for the entry when the reports did not name it", async () => {
	render(<RaspLearningSuggestions />);
	const title = m.RASP_LEARN_TITLE_ALLOW(null, m.RASP_LEARN_ALLOW_LIST_LABELS.commands);
	await waitFor(() => expect(screen.getByText(title)).toBeInTheDocument());
	expect(screen.getAllByText(m.RASP_LEARN_REASON_ALLOW_NO_VALUE).length).toBeGreaterThan(0);
	fireEvent.click(screen.getByRole("button", { name: m.RASP_LEARN_ACCEPT_FOR(title) }));
	const confirm = screen.getByRole("button", { name: m.RASP_QUEUE_ACTION_CONFIRM });
	expect(confirm).toBeDisabled();
	fireEvent.change(screen.getByLabelText(m.RASP_LEARN_VALUE_LABEL), { target: { value: "git" } });
	fireEvent.click(confirm);
	await waitFor(() => expect(calls().some((c) => c.url.endsWith(`${COMMAND.id}/accept`))).toBe(true));
	expect(calls().find((c) => c.url.endsWith("/accept"))!.body).toEqual({ value: "git", note: "" });
});

it("shows the server's refusal and dismisses", async () => {
	reply = (url) => (url.endsWith("/dismiss") ? { status: 404, body: { err: m.RASP_LEARN_NOT_FOUND } } : { status: 200, body: { data: data({ suggestions: [HOST] }) } });
	render(<RaspLearningSuggestions />);
	await waitFor(() => expect(screen.getByRole("button", { name: m.RASP_LEARN_DISMISS })).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.RASP_LEARN_DISMISS }));
	await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(m.RASP_LEARN_NOT_FOUND));
	expect(calls().find((c) => c.url.endsWith("/dismiss"))).toMatchObject({ method: "POST" });
});

it("saves thresholds and runs learning now", async () => {
	render(<RaspLearningSuggestions />);
	await waitFor(() => expect(screen.getByRole("button", { name: m.RASP_LEARN_EDIT })).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.RASP_LEARN_EDIT }));
	fireEvent.change(screen.getByLabelText(m.RASP_LEARN_FIELD_WINDOW), { target: { value: "7" } });
	fireEvent.click(screen.getByRole("button", { name: m.RASP_LEARN_SAVE }));
	await waitFor(() => expect(calls().some((c) => c.url.endsWith("/learning/settings"))).toBe(true));
	expect(calls().find((c) => c.url.endsWith("/learning/settings"))).toMatchObject({ method: "PUT", body: { enabled: true, windowDays: 7, minObservations: 20, minDistinctDays: 5 } });
	await waitFor(() => expect(screen.getByRole("button", { name: m.RASP_LEARN_RUN_NOW })).toBeInTheDocument());
	fireEvent.click(screen.getByRole("button", { name: m.RASP_LEARN_RUN_NOW }));
	await waitFor(() => expect(calls().some((c) => c.url.endsWith("/learning/run"))).toBe(true));
});

it("hides decisions from a read-only caller", async () => {
	reply = () => ({ status: 200, body: { data: data({ canManage: false }) } });
	render(<RaspLearningSuggestions />);
	await waitFor(() => expect(screen.getByText(m.RASP_LEARN_READ_ONLY)).toBeInTheDocument());
	expect(screen.queryByRole("button", { name: m.RASP_LEARN_DISMISS })).not.toBeInTheDocument();
	expect(screen.queryByRole("button", { name: m.RASP_LEARN_RUN_NOW })).not.toBeInTheDocument();
});

it("shows the empty and disabled states", async () => {
	reply = () => ({ status: 200, body: { data: data({ suggestions: [], thresholds: { enabled: false, windowDays: 14, minObservations: 20, minDistinctDays: 5 }, lastRunAt: null }) } });
	render(<RaspLearningSuggestions />);
	await waitFor(() => expect(screen.getByText(m.RASP_LEARN_EMPTY_TITLE)).toBeInTheDocument());
	expect(screen.getByText(m.RASP_LEARN_DISABLED)).toBeInTheDocument();
	expect(screen.getByText(m.RASP_LEARN_LAST_RUN(null))).toBeInTheDocument();
	expect(screen.getByRole("button", { name: m.RASP_LEARN_RUN_NOW })).toBeDisabled();
});

it("shows an error with a retry, and a refusal", async () => {
	reply = () => ({ status: 500, body: { err: "x" } });
	const { unmount } = render(<RaspLearningSuggestions />);
	await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent(m.RASP_LEARN_LOAD_FAILED));
	reply = () => ({ status: 200, body: { data: data() } });
	fireEvent.click(screen.getByRole("button", { name: m.RASP_QUEUE_RETRY }));
	await waitFor(() => expect(screen.getByText(RULE.proposal.kind === "rule" ? RULE.proposal.name : "")).toBeInTheDocument());
	unmount();
	reply = () => ({ status: 403, body: { err: m.UNAUTHORIZED_USER } });
	render(<RaspLearningSuggestions />);
	await waitFor(() => expect(screen.getByText(m.UNAUTHORIZED_USER)).toBeInTheDocument());
});

it("is a Suggested tab of the decision queue, and a learned rule shows in Decided", async () => {
	reply = (url) =>
		url === "/api/app-security/rasp/learning"
			? { status: 200, body: { data: data() } }
			: {
					status: 200,
					body: {
						data: {
							items: [],
							decisions: [
								{
									id: "ckqueuedecision0000000001",
									app: "orders-api",
									attack: "custom_rule",
									rule: "custom.learn-m-0123456789ab",
									route: "/api/orders/:id",
									action: "rule",
									change: { kind: "custom_rule", ruleId: "learn-m-0123456789ab", expression: "true", added: true },
									note: null,
									snoozeUntil: null,
									decidedAt: "2026-10-30T10:00:00.000Z",
									decidedBy: "Rae",
								},
							],
							canManage: true,
							storesContent: false,
							unavailable: false,
						},
					},
				};
	render(<RaspDecisionQueue />);
	await waitFor(() => expect(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_SUGGESTED })).toBeInTheDocument());
	fireEvent.click(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_SUGGESTED }));
	await waitFor(() => expect(screen.getByText(m.RASP_LEARN_INTRO)).toBeInTheDocument());
	fireEvent.click(screen.getByRole("tab", { name: m.RASP_QUEUE_TAB_DECIDED }));
	expect(screen.getByText(m.RASP_QUEUE_CHANGE_RULE("learn-m-0123456789ab"))).toBeInTheDocument();
	expect(screen.getByText(new RegExp(m.RASP_QUEUE_DECISION_LABELS.rule))).toBeInTheDocument();
});
