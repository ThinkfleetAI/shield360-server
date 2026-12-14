/**
 * @jest-environment jsdom
 *
 * SHIELD: Compliance → Internal audits and Compliance → Management review:
 * loading, failed (with a retry), empty, the list and one record, no forms
 * for a role that may only read, the generated input pack shown read only
 * with links to where each part comes from, and a raise-finding button on a
 * nonconformity that has none.
 */

jest.mock("@/store", () => ({ useRootStore: jest.fn() }));
let mockSearch = "";
jest.mock("next/navigation", () => ({
	useRouter: () => ({ replace: jest.fn(), push: jest.fn() }),
	useSearchParams: () => new URLSearchParams(mockSearch),
	usePathname: () => "/compliance/internal-audits",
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
import InternalAudits from "@/components/(playground)/compliance/internal-audits";
import ManagementReviews from "@/components/(playground)/compliance/management-reviews";
import getMessage from "@/constants/messages";
import { getPingStatus } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";

const m = getMessage();
const AUDIT_ID = "caudit000000000000000001";
const REVIEW_ID = "creview000000000000000001";
const settings = { reviewIntervalMonths: 12, auditFrequencyMonths: 12, lastReviewDate: null, nextReviewDue: null, reviewOverdue: false };
const counts = { conforms: 1, minor_nc: 0, major_nc: 1, observation: 0, not_audited: 0 };
const audit = {
	id: AUDIT_ID,
	title: "Q3 approvals audit",
	framework: "iso_42001",
	controlIds: ["A.2.2", "A.6.2.7"],
	scope: "Agent approvals",
	criteria: "",
	plannedDate: "2026-09-01",
	leadAuditorUserId: "user_lead",
	leadAuditorName: "",
	independenceConflicts: ["control:A.2.2"],
	independenceOverrideReason: "Only trained auditor available",
	status: "in_progress",
	summary: "",
	startedAt: "2026-09-01T09:00:00.000Z",
	startedByUserId: "user_lead",
	reportedAt: null,
	reportedByUserId: null,
	createdByUserId: "user_a",
	createdAt: "2026-08-01T00:00:00.000Z",
	updatedAt: "2026-09-02T00:00:00.000Z",
	overdue: false,
	controlsInScope: 2,
	conclusionCounts: counts,
};
const programme = {
	framework: "iso_42001",
	frequencyMonths: 12,
	years: [{ year: 2026, planned: 1, reported: 0 }],
	controls: [
		{ controlId: "A.2.2", title: "AI policy", lastAudited: null, lastConclusion: null, due: true },
		{ controlId: "A.6.2.7", title: "Technical documentation", lastAudited: "2026-03-01T00:00:00.000Z", lastConclusion: "conforms", due: false },
	],
	due: 1,
};
const auditDetail = {
	...audit,
	controls: [
		{ controlId: "A.2.2", title: "AI policy" },
		{ controlId: "A.6.2.7", title: "Technical documentation" },
	],
	conclusions: [
		{ controlId: "A.2.2", conclusion: "conforms", note: "", findingId: null, updatedAt: "2026-09-02T00:00:00.000Z" },
		{ controlId: "A.6.2.7", conclusion: "major_nc", note: "Records missing", findingId: null, updatedAt: "2026-09-02T00:00:00.000Z" },
	],
};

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

describe("Compliance → Internal audits", () => {
	it("shows loading while the environment is not ready", () => {
		ping = "loading";
		render(<InternalAudits />);
		expect(screen.getByText(/Loading/)).toBeTruthy();
	});

	it("says when the audits could not be loaded, with a retry", async () => {
		routes["GET /api/governance/internal-audits"] = { body: { err: "Something went wrong." } };
		render(<InternalAudits />);
		expect(await screen.findByText("Something went wrong.")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.CONTROLS_RETRY })).toBeTruthy();
	});

	it("says when nothing is planned, and shows the program with the controls due highlighted", async () => {
		routes["GET /api/governance/internal-audits"] = { body: { data: { audits: [], programme, settings, canManage: true, members: [] } } };
		render(<InternalAudits />);
		expect(await screen.findByTestId("audits-empty")).toBeTruthy();
		expect(screen.getByTestId("audit-programme").textContent).toContain(m.AUDIT_NEVER_AUDITED);
		expect(screen.getByRole("button", { name: m.AUDIT_PLAN_TITLE })).not.toHaveProperty("disabled", true);
		fireEvent.click(screen.getByRole("button", { name: m.AUDIT_PLAN_TITLE }));
		expect(await screen.findByTestId("audit-plan-form")).toBeTruthy();
	});

	it("opens an audit with its independence warning and conclusions; a read-only role gets no forms", async () => {
		mockSearch = `audit=${AUDIT_ID}`;
		routes["GET /api/governance/internal-audits"] = { body: { data: { audits: [audit], programme, settings, canManage: false, members: [] } } };
		routes[`GET /api/governance/internal-audits/${AUDIT_ID}`] = { body: { data: { audit: auditDetail, nextSteps: ["report"], canManage: false, members: [] } } };
		render(<InternalAudits />);
		expect(await screen.findByTestId("audit-detail")).toBeTruthy();
		expect(screen.getByTestId("audit-independence").textContent).toContain("Only trained auditor available");
		expect(screen.getByTestId("audit-conclusions").textContent).toContain(m.CONCLUSION_LABELS.major_nc);
		expect(screen.getByText(m.MS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.AUDIT_RAISE_FINDING })).toBeNull();
		expect(screen.queryByRole("button", { name: m.AUDIT_SAVE_CONCLUSIONS })).toBeNull();
		expect(screen.getByRole("button", { name: m.AUDIT_PLAN_TITLE })).toHaveProperty("disabled", true);
	});

	it("offers a finding for a nonconformity to a role that may change audits", async () => {
		mockSearch = `audit=${AUDIT_ID}`;
		routes["GET /api/governance/internal-audits"] = { body: { data: { audits: [audit], programme, settings, canManage: true, members: [{ id: "user_lead", name: "Lee Auditor" }] } } };
		routes[`GET /api/governance/internal-audits/${AUDIT_ID}`] = { body: { data: { audit: auditDetail, nextSteps: ["report"], canManage: true, members: [{ id: "user_lead", name: "Lee Auditor" }] } } };
		routes[`PATCH /api/governance/internal-audits/${AUDIT_ID}`] = { body: { data: { audit } } };
		render(<InternalAudits />);
		fireEvent.click(await screen.findByRole("button", { name: m.AUDIT_RAISE_FINDING }));
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		expect(JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!)).toEqual({ action: "raise_finding", controlId: "A.6.2.7" });
		expect(screen.getByText(m.AUDIT_LED_BY("Lee Auditor"))).toBeTruthy();
	});
});

const review = {
	id: REVIEW_ID,
	title: "2026 management review",
	periodFrom: "2025-10-01",
	periodTo: "2026-09-30",
	meetingDate: "2026-10-05",
	attendeeUserIds: ["user_a"],
	externalAttendees: ["Board chair"],
	status: "signed_off",
	issuesChanges: "New AI Act guidance",
	interestedParties: "",
	improvementOpportunities: "",
	heldAt: "2026-10-05T10:00:00.000Z",
	heldByUserId: "user_a",
	signedOffAt: "2026-10-06T10:00:00.000Z",
	signedOffByUserId: "user_a",
	createdByUserId: "user_a",
	createdAt: "2026-09-01T00:00:00.000Z",
	updatedAt: "2026-10-06T10:00:00.000Z",
	actionCounts: { total: 1, open: 1, done: 0, cancelled: 0, overdue: 0 },
};
const inputPack = {
	version: 1,
	generatedAt: "2026-10-06T10:00:00.000Z",
	period: { from: "2025-10-01", to: "2026-09-30" },
	unavailable: ["inventory"],
	previousReview: null,
	controls: { range: { from: "2025-10-01", to: "2026-09-30" }, frameworks: [{ framework: "iso_42001", controls: 38, metPercent: 87, gapDays: 120, notRecordedDays: 0, topGaps: [{ controlId: "A.6.2.7", gapDays: 40 }] }] },
	findings: { opened: 4, closed: 2, openAtEnd: 2, overdueAtEnd: 1, acceptedAtEnd: 0, openedBySource: {}, effectiveness: { fromHistory: 1, manualEffective: 1, notEffective: 0 }, overdueIds: ["f1"] },
	audits: { planned: 1, reported: 1, conclusions: counts, audits: [{ id: AUDIT_ID, framework: "iso_42001", plannedDate: "2026-09-01", status: "reported", reportedAt: "2026-09-20T00:00:00.000Z", conclusions: counts }] },
	risks: { added: 3, scoreChanged: 2, scoreRaised: 1, scoreLowered: 1, treated: 1, addedIds: [], changedIds: [], treatedIds: [] },
	inventory: null,
	soa: { applicabilityChanged: 1, changes: [{ framework: "iso_42001", controlId: "A.2.2", from: "undecided", to: "applicable" }], reviewsOverdue: 0, overdue: [] },
};
const reviewDetail = {
	...review,
	actions: [{ id: "caction000000000000000001", category: "resources", description: "Fund a second auditor", owner: "CFO", dueDate: "2026-12-31", status: "open", findingId: null, completedAt: null, overdue: false, createdAt: "", updatedAt: "" }],
	inputPack,
	inputPackSnapshot: true,
	previousReview: null,
};

describe("Compliance → Management review", () => {
	it("says when the reviews could not be loaded, with a retry", async () => {
		routes["GET /api/governance/management-reviews"] = { body: { err: "Something went wrong." } };
		render(<ManagementReviews />);
		expect(await screen.findByText("Something went wrong.")).toBeTruthy();
		expect(screen.getByRole("button", { name: m.CONTROLS_RETRY })).toBeTruthy();
	});

	it("says when there are none, and says a review is overdue", async () => {
		routes["GET /api/governance/management-reviews"] = { body: { data: { reviews: [], settings: { ...settings, nextReviewDue: "2026-10-01", reviewOverdue: true }, canManage: true, members: [] } } };
		render(<ManagementReviews />);
		expect(await screen.findByTestId("reviews-empty")).toBeTruthy();
		expect(screen.getByRole("status").textContent).toContain("2026");
		expect(screen.getByText(m.MS_SETTINGS_TITLE)).toBeTruthy();
	});

	it("shows a signed-off review's kept input pack read only, linking to its sources; a read-only role gets no forms", async () => {
		mockSearch = `review=${REVIEW_ID}`;
		routes["GET /api/governance/management-reviews"] = { body: { data: { reviews: [review], settings, canManage: false, members: [] } } };
		routes[`GET /api/governance/management-reviews/${REVIEW_ID}`] = { body: { data: { review: reviewDetail, nextSteps: [], canManage: false, members: [] } } };
		render(<ManagementReviews />);
		const pack = await screen.findByTestId("review-input-pack");
		expect(pack.textContent).toContain(m.REVIEW_PACK_SNAPSHOT("").slice(0, 10));
		expect(pack.textContent).toContain(m.REVIEW_PACK_PARTLY(m.REVIEW_PACK_SECTION_LABELS.inventory));
		expect(pack.textContent).toContain(m.REVIEW_PACK_FINDINGS_LINE(4, 2, 2, 1, 0));
		const hrefs = Array.from(pack.querySelectorAll("a")).map((a) => a.getAttribute("href"));
		expect(hrefs).toEqual(expect.arrayContaining(["/compliance/findings", "/compliance/findings?overdue=1", "/compliance/risk-register", `/compliance/internal-audits?audit=${AUDIT_ID}`, "/compliance/controls?framework=iso_42001"]));
		expect(screen.getByText("New AI Act guidance")).toBeTruthy();
		expect(screen.getByText("Fund a second auditor")).toBeTruthy();
		expect(screen.getByText(m.MS_READ_ONLY)).toBeTruthy();
		expect(screen.queryByRole("button", { name: m.REVIEW_RAISE_FINDING })).toBeNull();
		expect(screen.queryByRole("button", { name: m.REVIEW_ADD_ACTION })).toBeNull();
		expect(screen.queryByText(m.MS_SETTINGS_TITLE)).toBeNull();
	});

	it("lets a manager move a signed-off review's action on, but not add one", async () => {
		mockSearch = `review=${REVIEW_ID}`;
		routes["GET /api/governance/management-reviews"] = { body: { data: { reviews: [review], settings, canManage: true, members: [{ id: "user_a", name: "Ana Lima" }] } } };
		routes[`GET /api/governance/management-reviews/${REVIEW_ID}`] = { body: { data: { review: reviewDetail, nextSteps: [], canManage: true, members: [{ id: "user_a", name: "Ana Lima" }] } } };
		routes[`PATCH /api/governance/management-reviews/${REVIEW_ID}`] = { body: { data: { review } } };
		render(<ManagementReviews />);
		await screen.findByTestId("review-actions");
		expect(screen.queryByRole("button", { name: m.REVIEW_ADD_ACTION })).toBeNull();
		expect(screen.queryByRole("button", { name: m.REVIEW_REMOVE_ACTION })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: m.REVIEW_RAISE_FINDING }));
		await waitFor(() => expect(mockCalls.some((c) => c.method === "PATCH")).toBe(true));
		expect(JSON.parse(mockCalls.find((c) => c.method === "PATCH")!.body!)).toEqual({ action: "raise_finding", actionId: "caction000000000000000001" });
		expect(screen.getByText(m.REVIEW_ATTENDED_BY("Ana Lima, Board chair"))).toBeTruthy();
	});
});
