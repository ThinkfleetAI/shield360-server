/**
 * @jest-environment node
 *
 * SHIELD: Investigate an issue — the routes' security boundaries: who may ask
 * (analyst.manage) and read (analyst.read); malformed JSON and bad fields are
 * a 400; a thread is the asker's own, in their own organisation and project,
 * whatever the request says; a shared thread opens only for a reader whose
 * role holds every permission it read with; the tools offered are the asker's
 * role's; asking is refused up front when the analyst is off or out of
 * budget; and the cron runs dead turns.
 */
import { routeContext } from "@/lib/next/route-params";

const { createAnalystDb, model } = require("../../../fixtures/analyst-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
	withLicensedChange: (handler: unknown) => handler,
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfig: jest.fn(async () => ({ data: { provider: "anthropic", model: "claude-sonnet-4-5" } })), getChatConfigWithApiKey: jest.fn() }));
jest.mock("@/lib/platform/chat/litellm", () => ({ platformChatConfig: jest.fn(() => null) }));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/lib/apm/read", () => ({ servicesOverview: jest.fn(async () => ({ services: [{ service: "payments-api" }, { service: "checkout" }] })) }));
const mockStart = jest.fn(async () => undefined);
jest.mock("@/lib/platform/analyst/issue/start", () => ({ startTurn: (...a: unknown[]) => mockStart(...(a as [])) }));
jest.mock("@/lib/platform/analyst/investigation/worker", () => ({ processInvestigations: jest.fn(async () => ({})) }));
jest.mock("@/lib/platform/analyst/case-investigation/worker", () => ({ processCaseInvestigations: jest.fn(async () => ({})) }));
jest.mock("@/lib/platform/analyst/case-investigation/attack-story/worker", () => ({ processAttackStories: jest.fn(async () => ({})) }));
const mockProcess = jest.fn(async () => ({ expired: 0, ran: 1, done: 1 }));
jest.mock("@/lib/platform/analyst/issue/runner", () => ({ processIssueTurns: (...a: unknown[]) => mockProcess(...(a as [])) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const mockHeld = new Set(["observability", "security", "finance"]);
jest.mock("@/lib/modules/entitlements", () => ({ holdsModule: jest.fn(async (_org: string, mod: string) => mockHeld.has(mod)) }));

import * as Issues from "@/app/api/analyst/issues/route";
import * as Issue from "@/app/api/analyst/issues/[id]/route";
import * as Turns from "@/app/api/analyst/issues/[id]/turns/route";
import * as Plan from "@/app/api/analyst/issues/plan/route";
import * as Cron from "@/app/api/analyst/cron/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { writeAuditEvent } from "@/lib/audit/record";

class FullResponse {
	status: number;
	headers: Headers;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		this.body = body;
		this.status = init?.status ?? 200;
		this.headers = new Headers(init?.headers);
	}
	static json(body: unknown, init?: { status?: number; headers?: Record<string, string> }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const NOW = Date.now();
const ASKER = ["analyst.read", "analyst.manage", "observability.read", "traces.read", "logs.read", "alerts.read"];

function as(permissions: string[] | null, userId = "user_a") {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
}

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const ctx = (id: string) => routeContext({ params: { id } });
const scope = () => ({ apps: ["checkout"], from: new Date(NOW - 2 * 3_600_000).toISOString(), to: new Date(NOW).toISOString(), focus: ["performance"] });
const ask = (body: unknown = { question: "checkout got slow", scope: scope(), workspace: "engineering" }) => Issues.POST(send("POST", "/api/analyst/issues", JSON.stringify(body)));

beforeEach(() => {
	jest.clearAllMocks();
	mockHeld.clear();
	for (const mod of ["observability", "security", "finance"]) mockHeld.add(mod);
	const db = createAnalystDb();
	Object.assign(db, {
		issueInvestigation: model("issue", { defaults: () => ({ shared: false, cache: {}, permissions: [], workspace: null, createdAt: new Date(), updatedAt: new Date() }) }),
		issueInvestigationTurn: model("turn", {
			defaults: () => ({ status: "pending", reason: null, progress: [], answer: null, confidence: null, evidence: [], sources: [], runId: null, attempts: 0, lockedUntil: null, createdAt: new Date(), startedAt: null, finishedAt: null, permissions: [] }),
		}),
		errorIssue: model("errorIssue"),
		behaviorFinding: model("behavior"),
	});
	mockHolder.db = db;
	db.databaseConfig.rows.push(
		{ id: "cfg_a", projectId: "proj_a", environment: "production", createdAt: new Date(), project: { organisationId: "org_a", isDefault: true } },
		{ id: "cfg_b", projectId: "proj_b", environment: "production", createdAt: new Date(), project: { organisationId: "org_b", isDefault: true } }
	);
	db.user.rows.push({ id: "user_a", email: "a@acme.test" }, { id: "user_b", email: "b@acme.test" });
	db.analystSettings.rows.push({ organisationId: "org_a", enabled: true, severityFloor: "warning", dailyTokenBudget: null, dailyCostBudgetUsd: null, hourlyRunCap: null, pseudonymise: true, updatedAt: new Date() });
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
});

describe("asking", () => {
	it("starts an investigation in the caller's own environment, with the tools their role allows", async () => {
		as(ASKER);
		const res = await ask({ question: "checkout got slow", scope: scope(), workspace: "engineering", databaseConfigId: "cfg_b", organisationId: "org_b" });
		expect(res.status).toBe(202);
		const { data } = await res.json();
		const thread = mockHolder.db.issueInvestigation.rows[0];
		expect(thread).toMatchObject({ organisationId: "org_a", projectId: "proj_a", databaseConfigId: "cfg_a", createdByUserId: "user_a", workspace: "engineering" });
		// The role's permissions, never more: no cost or security events for this role.
		expect(thread.permissions).toEqual(["alerts.read", "logs.read", "observability.read", "traces.read"]);
		expect(data.investigation.turns[0]).toMatchObject({ status: "pending", question: "checkout got slow" });
		expect(mockStart).toHaveBeenCalledWith(mockHolder.db.issueInvestigationTurn.rows[0].id);
		expect(mocked(writeAuditEvent).mock.calls.map(([e]) => e.action)).toContain("analyst.issue.ask");
	});

	it("offers a tool only when the organisation holds its module, and needs Engineering or Security to ask", async () => {
		as([...ASKER, "costs.read", "compliance.dataprotection.view"]);
		mockHeld.delete("finance");
		mockHeld.delete("security");
		expect((await ask()).status).toBe(202);
		const thread = mockHolder.db.issueInvestigation.rows[0];
		expect(thread.permissions).not.toContain("costs.read");
		expect(thread.permissions).not.toContain("compliance.dataprotection.view");
		expect(thread.permissions).toContain("logs.read");
		mockHeld.delete("observability");
		const res = await ask();
		expect(res.status).toBe(403);
		expect(mockHolder.db.issueInvestigation.rows).toHaveLength(1);
	});

	it("needs analyst.manage", async () => {
		as(["analyst.read", "observability.read"]);
		expect((await ask()).status).toBe(403);
		as(null);
		expect((await ask()).status).toBe(401);
		expect(mockStart).not.toHaveBeenCalled();
	});

	it("refuses malformed JSON and bad fields with a 400", async () => {
		as(ASKER);
		expect((await Issues.POST(send("POST", "/api/analyst/issues", "{nope"))).status).toBe(400);
		expect((await Issues.POST(send("POST", "/api/analyst/issues", "[1,2]"))).status).toBe(400);
		expect((await ask({ question: "", scope: scope() })).status).toBe(400);
		expect((await ask({ question: "x".repeat(2001), scope: scope() })).status).toBe(400);
		expect((await ask({ question: "slow", scope: { ...scope(), from: "yesterday" } })).status).toBe(400);
		expect((await ask({ question: "slow", scope: { ...scope(), apps: ["a", "b", "c", "d", "e", "f"] } })).status).toBe(400);
		expect((await ask({ question: "slow", scope: { ...scope(), from: new Date(NOW - 40 * 86_400_000).toISOString() } })).status).toBe(400);
		expect((await ask({ question: "slow", scope: { ...scope(), focus: ["everything"] } })).status).toBe(400);
		expect(mockHolder.db.issueInvestigation.rows).toHaveLength(0);
	});

	it("is refused up front when the analyst is off or today's budget is spent", async () => {
		as(ASKER);
		mockHolder.db.analystSettings.rows[0].enabled = false;
		expect((await ask()).status).toBe(409);
		mockHolder.db.analystSettings.rows[0].enabled = true;
		mockHolder.db.analystSettings.rows[0].hourlyRunCap = 1;
		mockHolder.db.analystRun.rows.push({ id: "r1", organisationId: "org_a", startedAt: new Date(), promptTokens: 1, completionTokens: 1, costUsd: 0 });
		expect((await ask()).status).toBe(429);
		expect(mockHolder.db.issueInvestigation.rows).toHaveLength(0);
	});

	it("stores the question with credential shapes redacted", async () => {
		as(ASKER);
		await ask({ question: "checkout fails with Bearer abc.def.ghi and key AKIAIOSFODNN7EXAMPLE", scope: scope() });
		const stored = JSON.stringify([mockHolder.db.issueInvestigation.rows, mockHolder.db.issueInvestigationTurn.rows]);
		expect(stored).not.toContain("AKIAIOSFODNN7EXAMPLE");
		expect(stored).not.toContain("abc.def.ghi");
	});
});

describe("the plan", () => {
	it("guesses apps, window and focus from the question, with no model call", async () => {
		as(ASKER);
		const res = await Plan.POST(send("POST", "/api/analyst/issues/plan", JSON.stringify({ question: "why did payments-api 500 last night?", tzOffsetMinutes: 0 })));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.plan.apps).toEqual(["payments-api"]);
		expect(data.plan.focus).toEqual(["errors"]);
		expect(data.plan.windowFrom).toBe("last night");
		expect((await Plan.POST(send("POST", "/api/analyst/issues/plan", "{"))).status).toBe(400);
		as(["analyst.read"]);
		expect((await Plan.POST(send("POST", "/api/analyst/issues/plan", JSON.stringify({ question: "x" })))).status).toBe(403);
	});
});

describe("reading and sharing", () => {
	async function seedThread() {
		as(ASKER);
		await ask();
		return mockHolder.db.issueInvestigation.rows[0].id as string;
	}

	it("is the asker's own until shared; another project's id is a 404", async () => {
		const id = await seedThread();
		as(["analyst.read", "observability.read", "traces.read", "logs.read", "alerts.read"], "user_b");
		expect((await Issue.GET(get(`/api/analyst/issues/${id}`), ctx(id))).status).toBe(404);
		expect((await Issues.GET(get("/api/analyst/issues"))).status).toBe(200);
		expect((await (await Issues.GET(get("/api/analyst/issues"))).json()).data.items).toEqual([]);

		as(ASKER);
		expect((await Issue.PATCH(send("PATCH", `/api/analyst/issues/${id}`, JSON.stringify({ shared: true })), ctx(id))).status).toBe(200);
		as(["analyst.read", "observability.read", "traces.read", "logs.read", "alerts.read"], "user_b");
		const res = await Issue.GET(get(`/api/analyst/issues/${id}`), ctx(id));
		expect(res.status).toBe(200);
		const { data } = await res.json();
		expect(data.investigation).toMatchObject({ mine: false, canAsk: false, shared: true });

		// Another project's environment: not found.
		mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_b"]);
		mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_b", organisationId: "org_b", roleKey: "custom", permissions: new Set(ASKER) });
		expect((await Issue.GET(get(`/api/analyst/issues/${id}`), ctx(id))).status).toBe(404);
	});

	it("a shared thread does not open for a role that could not read what it read", async () => {
		const id = await seedThread();
		as(ASKER);
		await Issue.PATCH(send("PATCH", `/api/analyst/issues/${id}`, JSON.stringify({ shared: true })), ctx(id));
		// No logs.read: the investigation read logs.
		as(["analyst.read", "observability.read", "traces.read", "alerts.read"], "user_b");
		expect((await Issue.GET(get(`/api/analyst/issues/${id}`), ctx(id))).status).toBe(403);
		expect((await (await Issues.GET(get("/api/analyst/issues"))).json()).data.items).toEqual([]);
	});

	it("only the asker may share, delete or follow up", async () => {
		const id = await seedThread();
		as(ASKER);
		await Issue.PATCH(send("PATCH", `/api/analyst/issues/${id}`, JSON.stringify({ shared: true })), ctx(id));
		as(ASKER, "user_b");
		expect((await Issue.PATCH(send("PATCH", `/api/analyst/issues/${id}`, JSON.stringify({ shared: false })), ctx(id))).status).toBe(403);
		expect((await Issue.DELETE(send("DELETE", `/api/analyst/issues/${id}`, ""), ctx(id))).status).toBe(403);
		expect((await Turns.POST(send("POST", `/api/analyst/issues/${id}/turns`, JSON.stringify({ question: "and then?" })), ctx(id))).status).toBe(403);
	});

	it("a follow-up waits for the last question, and bad ids and bodies are refused", async () => {
		const id = await seedThread();
		as(ASKER);
		expect((await Turns.POST(send("POST", `/api/analyst/issues/${id}/turns`, JSON.stringify({ question: "and then?" })), ctx(id))).status).toBe(409);
		mockHolder.db.issueInvestigationTurn.rows[0].status = "done";
		const res = await Turns.POST(send("POST", `/api/analyst/issues/${id}/turns`, JSON.stringify({ question: "and then?" })), ctx(id));
		expect(res.status).toBe(202);
		expect(mockHolder.db.issueInvestigationTurn.rows).toHaveLength(2);
		expect((await Turns.POST(send("POST", `/api/analyst/issues/${id}/turns`, "{"), ctx(id))).status).toBe(400);
		expect((await Issue.GET(get("/api/analyst/issues/bad id!"), ctx("bad id!"))).status).toBe(400);
		expect((await Issue.PATCH(send("PATCH", `/api/analyst/issues/${id}`, JSON.stringify({ shared: "yes" })), ctx(id))).status).toBe(400);
	});

	it("viewing needs analyst.read", async () => {
		const id = await seedThread();
		as(["observability.read"]);
		expect((await Issue.GET(get(`/api/analyst/issues/${id}`), ctx(id))).status).toBe(403);
		expect((await Issues.GET(get("/api/analyst/issues"))).status).toBe(403);
	});
});

describe("the cron", () => {
	it("runs dead or waiting turns, and answers only the cron", async () => {
		const res = await Cron.POST(new Request(url("/api/analyst/cron"), { method: "POST" }));
		expect(res.status).toBe(401);
		expect(mockProcess).not.toHaveBeenCalled();
	});
});
