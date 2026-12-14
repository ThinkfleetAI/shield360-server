/**
 * @jest-environment jsdom
 *
 * SHIELD: Govern → Impact assessments and the card on an AI inventory asset:
 * loading, failed (with a retry), empty, the list with what needs attention,
 * an assessment with its facts, judgements and history, no forms for a role
 * that may only read, the approve step offered only to someone who did not
 * write the assessment, and "Start assessment" on the asset page.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
let mockSearch = "";
const mockPush = jest.fn();
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: mockPush }),
	useSearchParams: () => new URLSearchParams(mockSearch),
	usePathname: () => "/compliance/impact-assessments",
}));
jest.mock("sonner", () => ({ toast: { success: jest.fn(), error: jest.fn(), warning: jest.fn(), loading: jest.fn() } }));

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
import ImpactAssessments from "@/components/(playground)/compliance/impact-assessments";
import ImpactAssessmentCard from "@/components/(playground)/compliance/impact-assessment-card";
import getMessage from "@/constants/messages";
import { buildFacts } from "@/lib/platform/governance/impact/facts";
import { EMPTY_SECTIONS } from "@/lib/platform/governance/impact/types";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
const ID = "cimpact000000000000000001";
const KEY = "otel:support";
const NOW = new Date("2026-10-12T12:00:00.000Z");
const facts = buildFacts({
	key: KEY,
	periodDays: 30,
	now: NOW,
	assets: [{ key: KEY, type: "application", name: "support-assistant", vendor: "openai", active: true, firstSeen: null, lastSeen: null, usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 300, calls: 0 }, people: ["a", "b", "c"], machines: [], reportedUsers: 0, evidence: [], approval: "approved", approvalReason: "inside", outside: [], status: "approved", decisionExpired: false, record: null, findings: {}, related: [] } as never],
	departments: new Map([["a", "Support"], ["b", "Support"], ["c", "Support"]]),
	guard: null,
	injection: [],
	access: "not_applicable",
	evaluations: [],
	risks: [],
	findings: [],
});
const assessment = (patch: Record<string, unknown> = {}) => ({
	...EMPTY_SECTIONS(),
	id: ID,
	assetKey: KEY,
	assetName: "support-assistant",
	assetType: "application",
	version: 2,
	status: "in_review",
	periodDays: 30,
	facts,
	factsAt: NOW.toISOString(),
	factsFrozenAt: null,
	purpose: "Drafts replies to support tickets",
	affectedGroups: ["customers"],
	harms: [{ category: "privacy", likelihood: 3, severity: 4, residual: "high", notes: "Tickets carry emails" }],
	residualRisk: "medium",
	oversight: "human_in_the_loop",
	societalImpact: "limited",
	decision: "proceed",
	createdByUserId: "user_a",
	submittedByUserId: "user_a",
	submittedAt: NOW.toISOString(),
	approvedByUserId: null,
	approvedAt: null,
	nextReviewDate: null,
	supersededAt: null,
	supersededById: null,
	riskIds: [],
	createdAt: NOW.toISOString(),
	updatedAt: NOW.toISOString(),
	overdue: false,
	events: [
		{ id: "e1", action: "create", fromStatus: null, toStatus: "draft", changed: [], actorUserId: "user_a", at: NOW.toISOString() },
		{ id: "e2", action: "submit", fromStatus: "draft", toStatus: "in_review", changed: ["submittedAt"], actorUserId: "user_a", at: NOW.toISOString() },
	],
	versions: [
		{ id: ID, version: 2, status: "in_review", approvedAt: null, nextReviewDate: null, supersededAt: null, createdAt: NOW.toISOString() },
		{ id: "cimpact000000000000000000", version: 1, status: "approved", approvedAt: "2026-01-01T00:00:00.000Z", nextReviewDate: "2026-10-01", supersededAt: null, createdAt: "2025-12-20T00:00:00.000Z" },
	],
	...patch,
});
const row = (patch: Record<string, unknown> = {}) => ({
	assetKey: KEY,
	assetName: "support-assistant",
	assetType: "application",
	inScope: true,
	current: { id: "cimpact000000000000000000", version: 1, approvedAt: "2026-01-01T00:00:00.000Z", nextReviewDate: "2026-10-01", overdue: true, residualRisk: "medium" },
	open: { id: ID, version: 2, status: "in_review" },
	latestStatus: "in_review",
	versions: 2,
	...patch,
});
const summary = { inScope: 2, assessed: 0, missing: 1, overdue: 1, inReview: 1, drafts: 0 };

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
	mockPush.mockReset();
});

describe("Govern → Impact assessments", () => {
	it("shows loading while the environment is not ready", () => {
		ping = "loading";
		render(<ImpactAssessments />);
		expect(screen.getByText(/Loading/)).toBeTruthy();
	});

	it("says when the assessments could not be loaded, with a retry", async () => {
		routes["GET /api/governance/impact-assessments"] = { body: { err: "Something went wrong." } };
		render(<ImpactAssessments />);
		expect(await screen.findByText("Something went wrong.")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.CONTROLS_RETRY })).toBeTruthy();
	});

	it("says when nothing needs or has an assessment, and points to the inventory", async () => {
		routes["GET /api/governance/impact-assessments"] = { body: { data: { assets: [], summary: { ...summary, inScope: 0, missing: 0, overdue: 0, inReview: 0 }, scopeUnavailable: false, canManage: true } } };
		render(<ImpactAssessments />);
		expect(await screen.findByText(m.IMPACT_EMPTY)).toBeTruthy();
		expect(screen.getByText(m.IMPACT_EMPTY_LINK)).toBeTruthy();
	});

	it("lists what needs attention, says when scope is unknown, and offers no start to a role that may only read", async () => {
		routes["GET /api/governance/impact-assessments"] = {
			body: { data: { assets: [row(), row({ assetKey: "gateway:a1", assetName: "triage-bot", assetType: "agent", current: null, open: null, latestStatus: null, versions: 0 })], summary, scopeUnavailable: true, canManage: false } },
		};
		render(<ImpactAssessments />);
		const list = await screen.findByTestId("impact-list");
		expect(list.textContent).toContain("support-assistant");
		expect(list.textContent).toContain(m.IMPACT_CURRENT_VERSION(1));
		expect(list.textContent).toMatch(/Review overdue since/);
		expect(list.textContent).toContain(m.IMPACT_NOT_APPROVED_YET);
		expect(screen.getByText(m.IMPACT_SCOPE_UNAVAILABLE)).toBeTruthy();
		const start = screen.getByRole("button", { name: m.IMPACT_START });
		expect(start).toHaveProperty("disabled", true);
	});

	it("opens an assessment with its facts and history; a read-only role sees the judgments and no forms", async () => {
		mockSearch = `assessment=${ID}`;
		routes["GET /api/governance/impact-assessments"] = { body: { data: { assets: [row()], summary, scopeUnavailable: false, canManage: false } } };
		routes[`GET /api/governance/impact-assessments/${ID}`] = { body: { data: { assessment: assessment(), nextActions: ["return", "approve"], missing: [], canManage: false, canApprove: false } } };
		render(<ImpactAssessments />);
		const factsPanel = await screen.findByTestId("impact-facts");
		expect(factsPanel.textContent).toContain(m.IMPACT_FACT_LABELS.usage);
		expect(factsPanel.textContent).toContain("Support · 3");
		// The data protection source could not be read when the facts were taken.
		expect(screen.getByTestId("impact-fact-data_protection").textContent).toContain(m.IMPACT_FACT_UNAVAILABLE);
		expect(screen.getByText("Drafts replies to support tickets")).toBeTruthy();
		expect(screen.getByText(m.IMPACT_READ_ONLY)).toBeTruthy();
		expect(screen.queryByTestId("impact-workflow")).toBeNull();
		expect(screen.queryByRole("button", { name: m.IMPACT_SAVE })).toBeNull();
		expect(screen.getByTestId("impact-timeline").textContent).toContain(m.IMPACT_EVENT_LABELS.submit);
		expect(screen.getByTestId("impact-versions").textContent).toContain(m.IMPACT_VERSION_LABEL(1));
	});

	it("tells the author someone else must approve, and lets another manager approve with a review date and risks for high harms", async () => {
		mockSearch = `assessment=${ID}`;
		routes["GET /api/governance/impact-assessments"] = { body: { data: { assets: [row()], summary, scopeUnavailable: false, canManage: true } } };
		routes[`GET /api/governance/impact-assessments/${ID}`] = { body: { data: { assessment: assessment(), nextActions: ["return", "approve"], missing: [], canManage: true, canApprove: false } } };
		const { unmount } = render(<ImpactAssessments />);
		expect(await screen.findByText(m.IMPACT_CANNOT_APPROVE_OWN)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.IMPACT_APPROVE })).toBeNull();
		unmount();

		routes[`GET /api/governance/impact-assessments/${ID}`] = { body: { data: { assessment: assessment(), nextActions: ["return", "approve"], missing: [], canManage: true, canApprove: true } } };
		routes[`PATCH /api/governance/impact-assessments/${ID}`] = { body: { data: { assessment: assessment({ status: "approved" }), changed: ["approvedAt"], effects: { failed: [], risksCreated: ["r1"], superseded: [] } } } };
		render(<ImpactAssessments />);
		const approve = await screen.findByRole("button", { name: m.IMPACT_APPROVE });
		expect(screen.getByText(m.IMPACT_CREATE_RISKS(1))).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.IMPACT_NEXT_REVIEW_LABEL), { target: { value: "2027-10-01" } });
		fireEvent.click(approve);
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		expect(JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!)).toEqual({ action: "approve", nextReviewDate: "2027-10-01", createRisks: true });
	});

	it("lets a manager edit a draft and holds submission until every judgment is made", async () => {
		mockSearch = `assessment=${ID}`;
		routes["GET /api/governance/impact-assessments"] = { body: { data: { assets: [row()], summary, scopeUnavailable: false, canManage: true } } };
		routes[`GET /api/governance/impact-assessments/${ID}`] = {
			body: { data: { assessment: assessment({ status: "draft", decision: null }), nextActions: ["update", "refresh_facts", "submit"], missing: ["decision"], canManage: true, canApprove: false } },
		};
		routes[`PATCH /api/governance/impact-assessments/${ID}`] = { body: { data: { assessment: assessment({ status: "draft" }), changed: ["purpose"] } } };
		render(<ImpactAssessments />);
		const submit = await screen.findByRole("button", { name: m.IMPACT_SUBMIT });
		expect(submit).toHaveProperty("disabled", true);
		expect(screen.getByText(m.IMPACT_INCOMPLETE(m.IMPACT_SECTION_NAMES.decision))).toBeTruthy();
		fireEvent.change(screen.getByLabelText(m.IMPACT_FIELD_PURPOSE), { target: { value: "Drafts first replies" } });
		fireEvent.click(screen.getByRole("button", { name: m.IMPACT_SAVE }));
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		const body = JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!);
		expect(body).toEqual(expect.objectContaining({ action: "update", purpose: "Drafts first replies", affectedGroups: ["customers"], mitigations: [] }));
	});
});

describe("the inventory asset's impact assessment card", () => {
	it("offers Start assessment to a manager for an in-scope asset with none, and opens the new draft", async () => {
		routes["GET /api/governance/impact-assessments"] = { body: { data: { assets: [row({ current: null, open: null, latestStatus: null, versions: 0 })], canManage: true } } };
		routes["POST /api/governance/impact-assessments"] = { body: { data: { assessment: { id: ID } } } };
		render(<ImpactAssessmentCard assetKey={KEY} reloadKey="proj_a:production" />);
		expect(await screen.findByText(m.IMPACT_CARD_NEEDED)).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: m.IMPACT_START }));
		await waitFor(() => expect(mockPush).toHaveBeenCalledWith(`/compliance/impact-assessments?assessment=${ID}`));
		expect(JSON.parse(mockCalls.find((c) => c.method === "POST")!.body!)).toEqual({ assetKey: KEY });
	});

	it("shows the current version and the one in review, and no start for a role that may only read", async () => {
		routes["GET /api/governance/impact-assessments"] = { body: { data: { assets: [row()], canManage: false } } };
		render(<ImpactAssessmentCard assetKey={KEY} reloadKey="proj_a:production" />);
		expect(await screen.findByText(m.IMPACT_CURRENT_VERSION(1))).toBeTruthy();
		expect(screen.getByText(m.IMPACT_VERSION_LABEL(2))).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.IMPACT_START })).toBeNull();
	});
});
