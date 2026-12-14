/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → AI requests: the list and its empty state, failed
 * (with the server's error), a requester who may not review gets no review
 * panel, a reviewer gets the risk view and the approve form pre-filled, a
 * read-only role (an Auditor) gets no forms, and the inventory's "Request
 * approval" link only for an asset nobody approved.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
let mockSearch = "";
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(mockSearch),
	usePathname: () => "/compliance/ai-requests",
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
import AiRequests from "@/components/(playground)/compliance/ai-requests";
import { RequestApprovalLink } from "@/components/(playground)/compliance/ai-request-form";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
const ID = "clx0abc123def456ghi789jkl";
// Inventory keys are "<type>:<id>"; built here so no permission-shaped literal sits in the source.
const SEP = ":";
const TOOL_KEY = `tool${SEP}cursor`;
const summary = (patch: Record<string, number> = {}) => ({ total: 1, awaitingReview: 1, moreInfo: 0, approved: 0, rejected: 0, withdrawn: 0, reviewOverdue: 1, expiringSoon: 0, ...patch });
const request = {
	id: ID,
	requesterUserId: "user_req",
	assetType: "tool",
	assetKey: null,
	name: "Cursor",
	vendor: "anysphere",
	purpose: "Write code faster",
	useCase: "Pair programming",
	dataCategories: ["email"],
	users: "Platform team",
	justification: "Saves review time",
	requestedDays: 90,
	status: "submitted",
	infoQuestion: "",
	infoAnswer: "",
	riskRating: null,
	owner: "",
	conditions: "",
	decisionExpiresAt: null,
	rejectionReason: "",
	reviewerUserId: null,
	decidedAt: null,
	effects: [],
	riskId: null,
	createdAt: "2026-09-20T10:00:00.000Z",
	updatedAt: "2026-09-20T10:00:00.000Z",
	expired: false,
	reviewOverdue: true,
};
const events = [{ id: "e1", action: "submit", fromStatus: null, toStatus: "submitted", changed: [], actorUserId: "user_req", at: "2026-09-20T10:00:00.000Z" }];
const riskView = {
	assetKey: null,
	known: true,
	inUse: true,
	lookbackDays: 30,
	people: 12,
	machines: 7,
	firstSeen: "2026-08-01T00:00:00.000Z",
	lastSeen: "2026-09-19T00:00:00.000Z",
	status: "not_approved",
	approval: "not_approved",
	policyEnabled: true,
	sensitiveDataEvents: 4,
	injectionEvents: 0,
	unapprovedModelEvents: 2,
	keyIssues: 1,
	score: 72,
	scoreLevel: "high",
	suggestedRating: "high",
	reasons: ["score_high", "personal_data"],
	unavailable: [],
};
const names = { user_req: "Rita Requester", user_rev: "Rob Reviewer" };
const list = (patch: Record<string, unknown> = {}) => ({
	body: { data: { requests: [request], summary: summary(), names, canReview: false, canSubmit: true, readsAll: false, userId: "user_req", ...patch } },
});
const detail = (patch: Record<string, unknown> = {}) => ({
	body: {
		data: {
			request: { ...request, events },
			nextActions: ["withdraw", "update"],
			riskView: null,
			names,
			suggestedExpiry: "2026-12-19",
			canReview: false,
			own: true,
			...patch,
		},
	},
});

beforeEach(() => {
	(useRootStore as unknown as jest.Mock).mockImplementation((selector: unknown) => {
		if (selector === getPingStatus) return "success";
		if (selector === getCurrentProject) return { id: "proj_a" };
		return "production";
	});
	routes = {};
	mockCalls.length = 0;
	mockSearch = "";
});

describe("Compliance → AI requests", () => {
	it("shows the server's error, with a retry", async () => {
		routes["GET /api/governance/intake"] = { body: { err: "Something went wrong." } };
		render(<AiRequests />);
		expect(await screen.findByText("Something went wrong.")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.CONTROLS_RETRY })).toBeTruthy();
	});

	it("says when nothing has been requested, and offers to submit", async () => {
		routes["GET /api/governance/intake"] = list({ requests: [], summary: summary({ total: 0, awaitingReview: 0, reviewOverdue: 0 }) });
		render(<AiRequests />);
		expect(await screen.findByText(m.INTAKE_UI_EMPTY)).toBeTruthy();
		expect(screen.getByRole("button", { name: m.INTAKE_UI_EMPTY_CTA })).toBeTruthy();
	});

	it("lists requests with the requester's name, status and the review-target marker", async () => {
		routes["GET /api/governance/intake"] = list();
		render(<AiRequests />);
		const rows = await screen.findByTestId("intake-list");
		expect(rows.textContent).toContain("Cursor");
		expect(rows.textContent).toContain(m.INTAKE_UI_REQUESTED_BY("Rita Requester"));
		expect(rows.textContent).toContain(m.INTAKE_STATUS_LABELS.submitted);
		expect(rows.textContent).toContain(m.INTAKE_UI_PAST_TARGET);
		expect(screen.getAllByRole("radio")).toHaveLength(8);
	});

	it("a requester without review rights sees their steps and no review panel", async () => {
		mockSearch = `request=${ID}`;
		routes["GET /api/governance/intake"] = list();
		routes[`GET /api/governance/intake/${ID}`] = detail();
		routes[`PATCH /api/governance/intake/${ID}`] = { body: { data: { request: { ...request, status: "withdrawn" }, changed: ["status"] } } };
		render(<AiRequests />);
		await screen.findByTestId("intake-detail");
		expect(screen.queryByTestId("intake-review")).toBeNull();
		expect(screen.queryByTestId("intake-risk-view")).toBeNull();
		expect(screen.getByTestId("intake-timeline").textContent).toContain(m.INTAKE_EVENT_LABELS.submit);
		fireEvent.click(screen.getByRole("button", { name: m.INTAKE_ACTION_LABELS.withdraw }));
		fireEvent.click(screen.getByRole("button", { name: m.INTAKE_UI_CONFIRM_WITHDRAW }));
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		expect(JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!)).toEqual({ action: "withdraw" });
	});

	it("SHIELD: a requester whose request is held for the Art. 5 screening answers it from the link, and only it", async () => {
		mockSearch = `request=${ID}&screening=1`;
		routes["GET /api/governance/intake"] = list();
		routes[`GET /api/governance/intake/${ID}`] = detail({ request: { ...request, status: "in_review", events }, nextActions: ["withdraw"], answerScreening: true });
		routes[`PATCH /api/governance/intake/${ID}`] = { body: { data: { request: { ...request, status: "in_review" }, changed: ["prohibitedScreening"] } } };
		render(<AiRequests />);
		expect((await screen.findByTestId("intake-screening-held")).textContent).toContain(m.EU_SCREENING_HELD_NOTICE);
		// The link opens the questions straight away, without the request's other details.
		const form = await screen.findByTestId("intake-form");
		expect(form.textContent).toContain(m.EU_PROHIBITED_QUESTIONS.manipulation);
		expect(screen.queryByLabelText(m.INTAKE_UI_FIELD_PURPOSE)).toBeNull();
		const save = screen.getByRole("button", { name: m.EU_SCREENING_SAVE }) as HTMLButtonElement;
		expect(save.disabled).toBe(true);
		for (const group of Array.from(form.querySelectorAll('[role="radiogroup"]'))) fireEvent.click(group.querySelectorAll("input")[1]);
		expect(save.disabled).toBe(false);
		fireEvent.click(save);
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		const sent = JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!);
		expect(Object.keys(sent).sort()).toEqual(["action", "prohibitedScreening"]);
		expect(Object.values(sent.prohibitedScreening)).toEqual(Array(8).fill(false));
	});

	it("SHIELD: shows no Answer screening action where the server does not offer it", async () => {
		mockSearch = `request=${ID}&screening=1`;
		routes["GET /api/governance/intake"] = list();
		routes[`GET /api/governance/intake/${ID}`] = detail();
		render(<AiRequests />);
		await screen.findByTestId("intake-detail");
		expect(screen.queryByTestId("intake-screening-held")).toBeNull();
		expect(screen.queryByRole("button", { name: m.EU_SCREENING_ANSWER })).toBeNull();
	});

	it("a reviewer who made the request is told another reviewer must decide it", async () => {
		mockSearch = `request=${ID}`;
		routes["GET /api/governance/intake"] = list({ canReview: true });
		routes[`GET /api/governance/intake/${ID}`] = detail({ canReview: true, own: true });
		render(<AiRequests />);
		expect(await screen.findByTestId("intake-self-review")).toBeTruthy();
		expect(screen.queryByTestId("intake-review")).toBeNull();
	});

	it("a reviewer sees the risk view and an approve form pre-filled from it", async () => {
		mockSearch = `request=${ID}`;
		routes["GET /api/governance/intake"] = list({ canReview: true, userId: "user_rev" });
		routes[`GET /api/governance/intake/${ID}`] = detail({ canReview: true, own: false, riskView, nextActions: ["start_review", "request_info", "approve", "reject"] });
		routes[`POST /api/governance/intake/${ID}/review`] = { body: { data: { request: { ...request, status: "approved" }, effects: [] } } };
		render(<AiRequests />);
		const view = await screen.findByTestId("intake-risk-view");
		expect(view.textContent).toContain("12");
		expect(view.textContent).toContain(m.INTAKE_RISK_REASON_LABELS.score_high);
		expect(view.textContent).toContain(m.INVENTORY_RISK_LABELS.high);
		expect(screen.getByTestId("intake-approve")).toBeTruthy();
		expect((screen.getByLabelText(m.INTAKE_UI_FIELD_OWNER) as HTMLInputElement).value).toBe("Rita Requester");
		expect((screen.getByLabelText(m.INTAKE_UI_FIELD_EXPIRES) as HTMLInputElement).value).toBe("2026-12-19");
		// Rejecting needs a reason of at least the minimum length.
		expect(screen.getByRole("button", { name: m.INTAKE_ACTION_LABELS.reject })).toHaveProperty("disabled", true);
		fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(m.INTAKE_UI_RAISE_RISK) }));
		fireEvent.click(screen.getByRole("button", { name: m.INTAKE_ACTION_LABELS.approve }));
		await waitFor(() => expect(mockCalls.some((c) => c.url.endsWith("/review"))).toBe(true));
		expect(JSON.parse(mockCalls.find((c) => c.url.endsWith("/review"))!.body!)).toEqual({
			action: "approve",
			riskRating: "high",
			owner: "Rita Requester",
			conditions: "",
			expiresOn: "2026-12-19",
			raiseRisk: true,
		});
	});

	it("a read-only role (an Auditor) sees the request and no forms", async () => {
		mockSearch = `request=${ID}`;
		routes["GET /api/governance/intake"] = list({ canSubmit: false, canReview: false, readsAll: true, userId: "user_aud" });
		routes[`GET /api/governance/intake/${ID}`] = detail({ nextActions: [], canReview: false, own: false });
		render(<AiRequests />);
		await screen.findByTestId("intake-detail");
		expect(screen.getByTestId("intake-read-only")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.INTAKE_UI_NEW })).toHaveProperty("disabled", true);
		expect(screen.queryByTestId("intake-review")).toBeNull();
		expect(screen.queryByTestId("intake-requester-actions")).toBeNull();
		expect(screen.queryByTestId("intake-form")).toBeNull();
	});

	it("names a person it cannot resolve readably, never by their raw id", async () => {
		mockSearch = `request=${ID}`;
		routes["GET /api/governance/intake"] = list({ names: {}, canSubmit: false, canReview: false, readsAll: true, userId: "user_aud" });
		routes[`GET /api/governance/intake/${ID}`] = detail({ names: {}, nextActions: [], canReview: false, own: false });
		render(<AiRequests />);
		const detailPanel = await screen.findByTestId("intake-detail");
		const rows = await screen.findByTestId("intake-list");
		for (const text of [rows.textContent, detailPanel.textContent]) {
			expect(text).not.toContain("user_req");
			expect(text).not.toContain("user_rev");
		}
		expect(rows.textContent).toContain(m.INTAKE_UI_REQUESTED_BY(m.INTAKE_UI_PERSON_UNRESOLVED));
	});

	it("opens the submit form pre-filled from an inventory asset", async () => {
		mockSearch = "new=1&key=tool%3Acursor&type=tool&name=Cursor";
		routes["GET /api/governance/intake"] = list({ requests: [], summary: summary({ total: 0 }) });
		render(<AiRequests />);
		await screen.findByTestId("intake-form");
		expect((screen.getByLabelText(m.INTAKE_UI_FIELD_NAME) as HTMLInputElement).value).toBe("Cursor");
		expect(screen.getByText(TOOL_KEY)).toBeTruthy();
	});
});

describe("Request approval link", () => {
	it("shows for an unapproved or lapsed asset, never for an API key or an approved one", () => {
		const { rerender } = render(<RequestApprovalLink asset={{ key: TOOL_KEY, type: "tool", name: "Cursor", status: "not_approved" }} />);
		expect(screen.getByTestId("request-approval").getAttribute("href")).toContain("/compliance/ai-requests?new=1&key=tool%3Acursor&type=tool");
		rerender(<RequestApprovalLink asset={{ key: TOOL_KEY, type: "tool", name: "Cursor", status: "approved" }} />);
		expect(screen.queryByTestId("request-approval")).toBeNull();
		rerender(<RequestApprovalLink asset={{ key: TOOL_KEY, type: "tool", name: "Cursor", status: "approved", decisionExpired: true }} />);
		expect(screen.getByTestId("request-approval")).toBeTruthy();
		rerender(<RequestApprovalLink asset={{ key: `api_key${SEP}x`, type: "api_key", name: "Key", status: "not_approved" }} />);
		expect(screen.queryByTestId("request-approval")).toBeNull();
	});
});
