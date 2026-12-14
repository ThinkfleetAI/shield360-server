/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — the Shield360 Copilot agent's actions.

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/audit/record", () => ({ organisationOfConfig: jest.fn().mockResolvedValue("org-a") }));
jest.mock("@/lib/rbac/organisation", () => ({ permissionsForUserInOrganisation: jest.fn() }));
jest.mock("@/lib/platform/governance/intake", () => {
	const actual = jest.requireActual("@/lib/platform/governance/intake/input");
	return { parseIntakeCreate: actual.parseIntakeCreate, createIntake: jest.fn() };
});
jest.mock("@/lib/platform/governance/intake/alerts", () => ({ alertSubmitted: jest.fn().mockResolvedValue(undefined) }));
jest.mock("@/lib/platform/governance/intake/screening", () => ({
	...jest.requireActual("@/lib/platform/governance/intake/screening"),
	notifyScreeningNeeded: jest.fn().mockResolvedValue(undefined),
}));

import { permissionsForUserInOrganisation } from "@/lib/rbac/organisation";
import { createIntake } from "@/lib/platform/governance/intake";
import { alertSubmitted } from "@/lib/platform/governance/intake/alerts";
import { notifyScreeningNeeded } from "@/lib/platform/governance/intake/screening";
import { PROHIBITED_PRACTICES } from "@/lib/platform/governance/eu-ai-act/types";
import { decideToolApproval, isDataType, type ApprovalSignals } from "@/lib/platform/copilot/tool-approval";
import { checkAnswer, parseCheckInput, sentences } from "@/lib/platform/copilot/check-answer";
import { requestAccess, toIntakeBody } from "@/lib/platform/copilot/access-request";

const NOW = new Date("2026-10-14T12:00:00Z");
const base: ApprovalSignals = {
	tool: "ChatGPT",
	vendor: "openai",
	dataType: null,
	toolAction: null,
	inventory: null,
	intake: null,
	catalog: null,
	approvedList: { enabled: false, vendorApproved: false },
	dataAction: null,
};

describe("Is this AI tool approved for <data type>?", () => {
	it("says unknown, and how to ask, when nothing is recorded", () => {
		const answer = decideToolApproval(base, NOW);
		expect(answer.verdict).toBe("unknown");
		expect(answer.nextStep).toMatch(/Request access/);
	});

	it("approves through the approved list or the AI tools policy", () => {
		expect(decideToolApproval({ ...base, approvedList: { enabled: true, vendorApproved: true } }, NOW).verdict).toBe("approved");
		expect(decideToolApproval({ ...base, toolAction: "allow" }, NOW).verdict).toBe("approved");
		expect(decideToolApproval({ ...base, toolAction: "warn", approvedList: { enabled: true, vendorApproved: true } }, NOW).verdict).toBe("approved_with_conditions");
	});

	it("lets any refusal win over an approval", () => {
		const approved = { ...base, approvedList: { enabled: true, vendorApproved: true } };
		expect(decideToolApproval({ ...approved, toolAction: "block" }, NOW).verdict).toBe("not_approved");
		expect(decideToolApproval({ ...approved, inventory: { status: "rejected", conditions: "", expiresAt: null } }, NOW).verdict).toBe("not_approved");
		expect(decideToolApproval({ ...approved, catalog: { status: "rejected" } }, NOW).verdict).toBe("not_approved");
		const rejected = decideToolApproval({ ...approved, intake: { status: "rejected", dataCategories: [], conditions: "", expiresAt: null, rejectionReason: "No DPA" } }, NOW);
		expect(rejected.verdict).toBe("not_approved");
		expect(rejected.reasons.map((r) => r.detail).join(" ")).toMatch(/No DPA/);
	});

	it("limits an approval to the data types it names", () => {
		const intake = { status: "approved", dataCategories: ["email"], conditions: "Business accounts only", expiresAt: new Date("2027-01-01"), rejectionReason: "" };
		const forEmail = decideToolApproval({ ...base, dataType: "email", intake }, NOW);
		expect(forEmail.verdict).toBe("approved_with_conditions");
		expect(forEmail.conditions).toBe("Business accounts only");
		expect(forEmail.expiresAt).toBe("2027-01-01T00:00:00.000Z");
		expect(decideToolApproval({ ...base, dataType: "payment_card", intake }, NOW).verdict).toBe("not_for_this_data");
		// A lapsed approval approves nothing.
		expect(decideToolApproval({ ...base, intake: { ...intake, expiresAt: new Date("2026-01-01") } }, NOW).verdict).toBe("unknown");
	});

	it("applies the sensitive-data policy to the data type", () => {
		const approved = { ...base, approvedList: { enabled: true, vendorApproved: true }, dataType: "payment_card" as const };
		expect(decideToolApproval({ ...approved, dataAction: "block" }, NOW).verdict).toBe("not_for_this_data");
		const masked = decideToolApproval({ ...approved, dataAction: "mask" }, NOW);
		expect(masked.verdict).toBe("approved");
		expect(masked.reasons.some((r) => r.source === "data_policy")).toBe(true);
	});

	it("knows the data types", () => {
		expect(isDataType("payment_card")).toBe(true);
		expect(isDataType("none")).toBe(true);
		expect(isDataType("payment-card")).toBe(false);
	});
});

describe("Check this answer", () => {
	const sources = [{ title: "Expense policy", text: "Employees may claim up to 50 EUR per day for meals while traveling. Receipts are required for every claim." }];

	it("parses and refuses bad input", () => {
		expect(parseCheckInput({ answer: "x", sources: [{ text: "y" }] })[0]).toBeNull();
		expect(parseCheckInput({ answer: "x", sources: ["plain text"] })[1]?.sources[0].text).toBe("plain text");
		expect(parseCheckInput(null)[0]).toBeTruthy();
		expect(parseCheckInput({ answer: "" })[0]).toBeTruthy();
		expect(parseCheckInput({ answer: "x", sources: "nope" })[0]).toBeTruthy();
		expect(parseCheckInput({ answer: "x", sources: [{ title: 3, text: "y" }] })[0]).toBeTruthy();
		expect(parseCheckInput({ answer: "x".repeat(20_001) })[0]).toBeTruthy();
	});

	it("finds an answer grounded in its source", () => {
		const result = checkAnswer({ question: "", answer: "Employees may claim up to 50 EUR per day for meals while traveling. Receipts are required for every claim.", sources });
		expect(result.verdict).toBe("grounded");
		expect(result.claims.every((c) => c.status === "supported")).toBe(true);
	});

	it("flags a wrong number even when the words match", () => {
		const result = checkAnswer({ question: "", answer: "Employees may claim up to 80 EUR per day for meals while traveling.", sources });
		expect(result.claims[0].status).not.toBe("supported");
		expect(result.claims[0].missingNumbers).toEqual(["80"]);
	});

	it("flags statements with no support", () => {
		const result = checkAnswer({ question: "", answer: "Contractors are reimbursed for first class train tickets. Spouses can join company dinners.", sources });
		expect(result.verdict).toBe("not_grounded");
	});

	it("says when there is nothing to check against, and names sensitive data by kind", () => {
		const result = checkAnswer({ question: "", answer: "Email ana.lima@acme.test for the refund.", sources: [] });
		expect(result.verdict).toBe("unverifiable");
		expect(result.sensitiveData).toEqual(["email"]);
		expect(JSON.stringify(result)).not.toContain("ana.lima@acme.test");
	});

	it("splits sentences and list items", () => {
		expect(sentences("First point here. Second point there!\n- third item listed\n1. fourth item listed")).toHaveLength(4);
	});
});

describe("Request access to <tool>", () => {
	const body = { tool: "Perplexity", purpose: "Research competitors", justification: "Faster market research for the sales team", dataTypes: ["email"], days: 90 };

	beforeEach(() => {
		jest.clearAllMocks();
		(permissionsForUserInOrganisation as jest.Mock).mockResolvedValue(["intake.submit"]);
		(createIntake as jest.Mock).mockResolvedValue([null, { id: "req1", name: "Perplexity", status: "submitted", assetType: "tool", dataCategories: ["email"], requestedDays: 90 }]);
	});

	it("maps the action's body onto the intake form", () => {
		expect(toIntakeBody(body)).toMatchObject({ assetType: "tool", name: "Perplexity", vendor: "perplexity", dataCategories: ["email"], requestedDays: 90 });
	});

	it("files the request as the signed-in person and raises the usual alert", async () => {
		const outcome = await requestAccess("tenant-a", "user1", body, "https://app.example");
		expect(outcome).toMatchObject({ ok: true, reply: { screening: "missing", link: "https://app.example/compliance/ai-requests?request=req1&screening=1" } });
		expect(createIntake).toHaveBeenCalledWith("tenant-a", expect.objectContaining({ name: "Perplexity", assetType: "tool" }), "user1");
		expect(alertSubmitted).toHaveBeenCalled();
	});

	it("needs a person, with permission to submit", async () => {
		await expect(requestAccess("tenant-a", null, body, null)).resolves.toMatchObject({ ok: false, status: 403 });
		(permissionsForUserInOrganisation as jest.Mock).mockResolvedValue(["dashboard.read"]);
		await expect(requestAccess("tenant-a", "user1", body, null)).resolves.toMatchObject({ ok: false, status: 403 });
		expect(createIntake).not.toHaveBeenCalled();
	});

	// SHIELD: EU AI Act Art. 5 — the screening, answered in Copilot.
	const clear = Object.fromEntries(PROHIBITED_PRACTICES.map((p) => [p, false])) as Record<string, boolean>;
	const created = (screening: Record<string, boolean> | null) => {
		(createIntake as jest.Mock).mockImplementation(async (_t: string, input: { prohibitedScreening?: { answers: Record<string, boolean>; flagged: string[] } }) => [
			null,
			{ id: "req1", name: "Perplexity", status: "submitted", assetType: "tool", dataCategories: ["email"], requestedDays: 90, ...(screening ? { prohibitedScreening: input.prohibitedScreening } : {}) },
		]);
	};

	it("SHIELD: sends the eight answers given in Copilot with the request, read as the web form reads them", async () => {
		created(clear);
		const outcome = await requestAccess("tenant-a", "user1", { ...body, ...clear }, "https://app.example");
		const input = (createIntake as jest.Mock).mock.calls[0][1];
		expect(input.prohibitedScreening).toEqual({ answers: clear, flagged: [] });
		expect(outcome).toMatchObject({ ok: true, reply: { screening: "clear", screeningLink: null, link: "https://app.example/compliance/ai-requests?request=req1" } });
		expect(notifyScreeningNeeded).toHaveBeenCalledWith("tenant-a", expect.objectContaining({ id: "req1" }));
		// The web form's own object is accepted too.
		await requestAccess("tenant-a", "user1", { ...body, prohibitedScreening: clear }, null);
		expect((createIntake as jest.Mock).mock.calls[1][1].prohibitedScreening).toEqual({ answers: clear, flagged: [] });
	});

	it("SHIELD: records a request whose answers flag a prohibited practice, and says it cannot be approved", async () => {
		created(clear);
		const outcome = await requestAccess("tenant-a", "user1", { ...body, ...clear, social_scoring: true }, null);
		expect((createIntake as jest.Mock).mock.calls[0][1].prohibitedScreening.flagged).toEqual(["social_scoring"]);
		expect(outcome).toMatchObject({ ok: true, reply: { screening: "flagged", flagged: ["social scoring"] } });
		if (outcome.ok) expect(outcome.reply.summary).toMatch(/cannot be approved/);
	});

	it("SHIELD: refuses some but not all of the answers, or an answer that is not yes or no, with 400", async () => {
		const { realtime_remote_biometric_id: _last, ...seven } = clear;
		await expect(requestAccess("tenant-a", "user1", { ...body, ...seven }, null)).resolves.toMatchObject({ ok: false, status: 400, err: expect.stringMatching(/screening/) });
		await expect(requestAccess("tenant-a", "user1", { ...body, ...clear, manipulation: "no" }, null)).resolves.toMatchObject({ ok: false, status: 400 });
		await expect(requestAccess("tenant-a", "user1", { ...body, prohibitedScreening: { ...clear, extra: false } }, null)).resolves.toMatchObject({ ok: false, status: 400 });
		expect(createIntake).not.toHaveBeenCalled();
	});

	it("SHIELD: files a request sent without answers as held, asks the requester, and links straight to the questions", async () => {
		created(null);
		const outcome = await requestAccess("tenant-a", "user1", body, "https://app.example");
		expect(outcome).toMatchObject({ ok: true, reply: { screening: "missing", screeningLink: "https://app.example/compliance/ai-requests?request=req1&screening=1" } });
		if (outcome.ok) expect(outcome.reply.summary).toMatch(/held until you answer/);
		expect(notifyScreeningNeeded).toHaveBeenCalledWith("tenant-a", expect.objectContaining({ id: "req1" }));
	});

	it("refuses invalid input with 400", async () => {
		await expect(requestAccess("tenant-a", "user1", { tool: "X" }, null)).resolves.toMatchObject({ ok: false, status: 400 });
		await expect(requestAccess("tenant-a", "user1", { ...body, dataTypes: ["secrets"] }, null)).resolves.toMatchObject({ ok: false, status: 400 });
		await expect(requestAccess("tenant-a", "user1", "nope", null)).resolves.toMatchObject({ ok: false, status: 400 });
	});
});
