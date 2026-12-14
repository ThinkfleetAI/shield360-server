/**
 * @jest-environment node
 */
// SHIELD: Copilot integration — the Shield360 Copilot agent API's routes:
// authentication, tenant scoping, input validation and audit.

jest.mock("@/lib/platform/agent-gateway/oauth", () => ({
	authenticateGatewayCaller: jest.fn(),
	hasScope: (caller: { scope: string }, scope: string) => caller.scope.split(" ").includes(scope),
}));
jest.mock("@/lib/ratelimit/limiter", () => ({
	getLimiter: () => ({ consume: jest.fn().mockResolvedValue({ allowed: true, remaining: 1, resetMs: 0 }) }),
}));
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: jest.fn().mockResolvedValue(undefined),
	organisationOfConfig: jest.fn().mockResolvedValue("org-a"),
}));
jest.mock("@/lib/platform/copilot/tool-approval", () => {
	const actual = jest.requireActual("@/lib/platform/copilot/tool-approval");
	return { ...actual, toolApproval: jest.fn() };
});
jest.mock("@/lib/platform/copilot/procedures", () => ({ findProcedures: jest.fn() }));
jest.mock("@/lib/platform/copilot/access-request", () => ({ requestAccess: jest.fn() }));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isDatabaseConfigReadOnly: jest.fn().mockResolvedValue(false) }));

import { authenticateGatewayCaller } from "@/lib/platform/agent-gateway/oauth";
import { writeAuditEvent } from "@/lib/audit/record";
import { toolApproval } from "@/lib/platform/copilot/tool-approval";
import { findProcedures } from "@/lib/platform/copilot/procedures";
import { requestAccess } from "@/lib/platform/copilot/access-request";
import { isDatabaseConfigReadOnly } from "@/lib/offboarding/lifecycle";
import { GET as toolApprovalGET } from "@/app/api/copilot/v1/tool-approval/route";
import { POST as checkAnswerPOST } from "@/app/api/copilot/v1/check-answer/route";
import { GET as proceduresGET } from "@/app/api/copilot/v1/procedures/route";
import { POST as accessRequestsPOST } from "@/app/api/copilot/v1/access-requests/route";
import { POST as answerReportsPOST } from "@/app/api/copilot/v1/answer-reports/route";

const auth = authenticateGatewayCaller as jest.Mock;
const AGENT_CALLER = { id: "ag1", name: "Shield360 Copilot", tenantId: "tenant-a", userId: null, via: "agent_token", scope: "mcp copilot offline_access" };
const PERSON_CALLER = { ...AGENT_CALLER, userId: "user1", via: "oauth", scope: "copilot" };

const get = (path: string) => new Request(`https://app.example${path}`, { headers: { authorization: "Bearer s360a_x" } });
const post = (path: string, body: string) => new Request(`https://app.example${path}`, { method: "POST", headers: { authorization: "Bearer s360a_x", "content-type": "application/json" }, body });

beforeEach(() => {
	jest.clearAllMocks();
	auth.mockResolvedValue(AGENT_CALLER);
	(toolApproval as jest.Mock).mockResolvedValue({ tool: "ChatGPT", vendor: "openai", dataType: "email", verdict: "approved", summary: "", reasons: [], conditions: "", expiresAt: null, nextStep: "" });
	(findProcedures as jest.Mock).mockResolvedValue([{ id: "c1", name: "Expense claims", description: "", excerpt: "", link: null }]);
});

describe("authentication", () => {
	it.each([
		["tool-approval", () => toolApprovalGET(get("/api/copilot/v1/tool-approval?tool=ChatGPT"))],
		["check-answer", () => checkAnswerPOST(post("/api/copilot/v1/check-answer", JSON.stringify({ answer: "x" })))],
		["procedures", () => proceduresGET(get("/api/copilot/v1/procedures?task=expenses"))],
		["access-requests", () => accessRequestsPOST(post("/api/copilot/v1/access-requests", "{}"))],
		["answer-reports", () => answerReportsPOST(post("/api/copilot/v1/answer-reports", JSON.stringify({ reason: "wrong" })))],
	])("%s refuses a caller without a token", async (_name, run) => {
		auth.mockResolvedValue(null);
		const res = await run();
		expect(res.status).toBe(401);
	});

	it("refuses an OAuth token without the copilot scope", async () => {
		auth.mockResolvedValue({ ...PERSON_CALLER, scope: "mcp" });
		expect((await toolApprovalGET(get("/api/copilot/v1/tool-approval?tool=ChatGPT"))).status).toBe(401);
	});
});

describe("Is this AI tool approved?", () => {
	it("answers for the caller's own environment, and audits the verdict", async () => {
		const res = await toolApprovalGET(get("/api/copilot/v1/tool-approval?tool=ChatGPT&dataType=email&tenant=tenant-b"));
		expect(res.status).toBe(200);
		expect(toolApproval).toHaveBeenCalledWith("tenant-a", "ChatGPT", "email");
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "copilot.tool_approval.read", category: "access", metadata: expect.objectContaining({ verdict: "approved", agentId: "ag1" }) }),
			expect.objectContaining({ actorType: "system", databaseConfigId: "tenant-a" }),
			expect.anything()
		);
	});

	it("answers 400 to a missing tool or an unknown data type", async () => {
		expect((await toolApprovalGET(get("/api/copilot/v1/tool-approval"))).status).toBe(400);
		expect((await toolApprovalGET(get("/api/copilot/v1/tool-approval?tool=ChatGPT&dataType=secrets"))).status).toBe(400);
		expect(toolApproval).not.toHaveBeenCalled();
	});
});

describe("Check this answer", () => {
	it("checks and never puts the answer in the audit record", async () => {
		const res = await checkAnswerPOST(post("/api/copilot/v1/check-answer", JSON.stringify({ answer: "Meals are 50 EUR per day.", sources: [{ text: "Meals are 50 EUR per day." }] })));
		expect(res.status).toBe(200);
		expect((await res.json()).verdict).toBe("grounded");
		expect(JSON.stringify((writeAuditEvent as jest.Mock).mock.calls)).not.toContain("Meals");
	});

	it("answers 400 to malformed JSON or a bad body", async () => {
		expect((await checkAnswerPOST(post("/api/copilot/v1/check-answer", "{nope"))).status).toBe(400);
		expect((await checkAnswerPOST(post("/api/copilot/v1/check-answer", "[]"))).status).toBe(400);
		expect((await checkAnswerPOST(post("/api/copilot/v1/check-answer", JSON.stringify({ answer: 3 })))).status).toBe(400);
	});
});

describe("Which procedure applies?", () => {
	it("searches the agent's own granted contexts", async () => {
		const res = await proceduresGET(get("/api/copilot/v1/procedures?task=claim%20travel%20expenses"));
		expect(res.status).toBe(200);
		expect(findProcedures).toHaveBeenCalledWith("tenant-a", "ag1", "claim travel expenses", null);
	});

	it("answers 400 without a task", async () => {
		expect((await proceduresGET(get("/api/copilot/v1/procedures?task=x"))).status).toBe(400);
	});
});

describe("Request access", () => {
	it("files as the signed-in person in their environment", async () => {
		auth.mockResolvedValue(PERSON_CALLER);
		const reply = { screening: "missing", flagged: [], summary: "Held until you answer the screening.", link: "https://app/x&screening=1", linkTitle: "Answer", screeningLink: "https://app/x&screening=1" };
		(requestAccess as jest.Mock).mockResolvedValue({ ok: true, request: { id: "req1", status: "submitted", name: "Perplexity", assetType: "tool", dataCategories: [], requestedDays: 90 }, reply });
		const res = await accessRequestsPOST(post("/api/copilot/v1/access-requests", JSON.stringify({ tool: "Perplexity", purpose: "p", justification: "j" })));
		expect(res.status).toBe(201);
		// SHIELD: EU AI Act Art. 5 — the reply says whether the request is held, and links to the screening.
		expect(await res.json()).toMatchObject({ id: "req1", screening: "missing", summary: reply.summary, screeningLink: reply.screeningLink, link: reply.link, linkTitle: "Answer" });
		expect(requestAccess).toHaveBeenCalledWith("tenant-a", "user1", expect.objectContaining({ tool: "Perplexity" }), null);
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "copilot.access_request.create", targetId: "req1", metadata: expect.objectContaining({ screening: "missing" }) }),
			expect.objectContaining({ actorType: "user", actorId: "user1" }),
			expect.anything()
		);
	});

	it("passes on refusals and answers 400 to malformed JSON", async () => {
		(requestAccess as jest.Mock).mockResolvedValue({ ok: false, status: 403, err: "Sign in" });
		expect((await accessRequestsPOST(post("/api/copilot/v1/access-requests", JSON.stringify({ tool: "x" })))).status).toBe(403);
		expect((await accessRequestsPOST(post("/api/copilot/v1/access-requests", "nope"))).status).toBe(400);
	});

	it("is refused while the organization is closing", async () => {
		(isDatabaseConfigReadOnly as jest.Mock).mockResolvedValueOnce(true);
		expect((await accessRequestsPOST(post("/api/copilot/v1/access-requests", JSON.stringify({ tool: "x" })))).status).toBe(403);
		expect(requestAccess).not.toHaveBeenCalled();
	});
});

describe("Report a wrong answer", () => {
	it("records an answer_report with codes only", async () => {
		const res = await answerReportsPOST(post("/api/copilot/v1/answer-reports", JSON.stringify({ reason: "outdated", verdict: "partly_grounded" })));
		expect(res.status).toBe(201);
		expect(await res.json()).toMatchObject({ source: "answer_report", reason: "outdated" });
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "answer_report.create", targetType: "answer_report", metadata: expect.objectContaining({ source: "answer_report", reason: "outdated", surface: "copilot" }) }),
			expect.objectContaining({ databaseConfigId: "tenant-a" })
		);
	});

	it("answers 400 to an unknown reason or malformed JSON", async () => {
		expect((await answerReportsPOST(post("/api/copilot/v1/answer-reports", JSON.stringify({ reason: "meh" })))).status).toBe(400);
		expect((await answerReportsPOST(post("/api/copilot/v1/answer-reports", "{"))).status).toBe(400);
	});
});
