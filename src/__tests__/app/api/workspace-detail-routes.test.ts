/**
 * @jest-environment node
 *
 * SHIELD: workspace detail drawers — the narrow routes behind the side panels
 * one workspace opens for a record another owns:
 *   - GET /api/governance/findings/<id>/source-case (Compliance's finding → its security case);
 *   - GET /api/cases/<id>/finding (Security's case → its compliance finding);
 *   - GET /api/costs/code/trace (Finance's "Cost of code" example → its cost).
 * A person holding only the panel's workspace is answered; someone holding
 * only another workspace, or lacking the permission, is refused; a record in
 * another organization's database config is not found; bad ids are a 400;
 * and only the summary's fields leave the server.
 */
const mockSession = { databaseConfigId: "cfg_a" };
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn(async () => [null, { userId: "user_a", databaseConfigId: mockSession.databaseConfigId }]) }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn(async () => [null, mockSession.databaseConfigId]) }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/modules/entitlements", () => ({ modulesEnforced: () => true, holdsModule: jest.fn(async () => true) }));
jest.mock("@/lib/workspaces/groups", () => ({ groupWorkspacesFor: jest.fn(async () => []) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

const CASE = {
	id: "cacase0000000000000000001",
	title: "Data protection: repeated blocks",
	description: "Free text that may name Jane Doe",
	severity: "high",
	status: "escalated",
	dismissReason: null,
	resolution: "Talked to Jane",
	source: "manual",
	assigneeUserId: "user_b",
	slaDueAt: "2026-11-20T00:00:00.000Z",
	breached: false,
	subjectType: "person",
	subjectAlias: "3f9a1c",
	riskScore: 80,
	detectionRuleId: null,
	templateKey: null,
	findingId: "cofinding00000000000000001",
	evidenceCount: 3,
	createdByUserId: "user_b",
	createdAt: "2026-11-10T00:00:00.000Z",
	updatedAt: "2026-11-11T00:00:00.000Z",
	closedAt: null,
	evidence: [{ id: "ev1" }],
	events: [{ id: "e1" }],
};
const FINDING = {
	id: "cofinding00000000000000001",
	source: "security_case",
	framework: "iso42001",
	controlIds: ["A.6.2.6"],
	riskId: null,
	title: "Sensitive data sent to an AI tool",
	description: "Free text",
	severity: "high",
	owner: "Jane Doe",
	dueDate: "2026-12-01",
	status: "action_planned",
	containment: "Blocked Jane's key",
	rootCause: "Training",
	actionPlan: "Retrain Jane",
	actionDoneAt: null,
	effectivenessReviewAt: null,
	effectivenessBasis: null,
	effectivenessReason: "",
	acceptanceJustification: "",
	acceptanceApprover: "",
	suggestionKey: null,
	sourceRecordId: "cacase0000000000000000001",
	createdByUserId: "user_b",
	createdAt: "2026-11-10T00:00:00.000Z",
	updatedAt: "2026-11-11T00:00:00.000Z",
	closedAt: null,
	events: [],
};
// One organization's records: config cfg_a. Another organization's config sees none of them.
jest.mock("@/lib/platform/cases/records", () => ({ getCase: jest.fn(async (tenant: string, id: string) => (tenant === "cfg_a" && id === "cacase0000000000000000001" ? CASE : null)) }));
jest.mock("@/lib/platform/governance/findings", () => ({ getFinding: jest.fn(async (tenant: string, id: string) => (tenant === "cfg_a" && id === "cofinding00000000000000001" ? FINDING : null)) }));
const mockTraceCost = jest.fn();
jest.mock("@/lib/platform/cost-of-code/trace-cost", () => ({ traceCost: (...args: unknown[]) => mockTraceCost(...args) }));
const mockAppCalls = jest.fn();
jest.mock("@/lib/platform/spend/app-calls", () => ({ readAppCalls: (...args: unknown[]) => mockAppCalls(...args) }));

import * as SourceCase from "@/app/api/governance/findings/[id]/source-case/route";
import * as CaseFinding from "@/app/api/cases/[id]/finding/route";
import * as TraceCostRoute from "@/app/api/costs/code/trace/route";
import * as AppCallsRoute from "@/app/api/costs/applications/calls/route";
import { currentPrincipal } from "@/lib/rbac/permissions";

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

const as = (...permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
const req = (path: string) => new Request(`http://localhost${path}`);
const call = async (handler: (r: Request, c: any) => Promise<Response> | Response, path: string, context: unknown = {}) => {
	const res = await handler(req(path), context);
	return { status: res.status, body: await res.json() };
};

beforeEach(() => {
	mockSession.databaseConfigId = "cfg_a";
	mockTraceCost.mockReset();
	mockAppCalls.mockReset();
});

describe("Finance's app cost → its priced calls (F1)", () => {
	const path = "/api/costs/applications/calls?app=shop&start=2026-11-13T00:00:00.000Z&end=2026-11-20T00:00:00.000Z";

	it("answers a Finance-only person from their own config, the app and window bound", async () => {
		as("workspace.finance", "costs.read");
		mockAppCalls.mockResolvedValue({ app: "shop", calls: [], truncated: false });
		const res = await call(AppCallsRoute.GET, path);
		expect(res.status).toBe(200);
		expect(mockAppCalls).toHaveBeenCalledWith("cfg_a", { start: new Date("2026-11-13T00:00:00.000Z"), end: new Date("2026-11-20T00:00:00.000Z") }, "shop");
	});

	it("is refused without costs.read or the Finance workspace", async () => {
		as("workspace.finance");
		expect((await call(AppCallsRoute.GET, path)).status).toBe(403);
		as("workspace.engineering", "costs.read");
		expect((await call(AppCallsRoute.GET, path)).status).toBe(403);
		expect(mockAppCalls).not.toHaveBeenCalled();
	});

	it("refuses a missing app or a window that is not one", async () => {
		as("workspace.finance", "costs.read");
		expect((await call(AppCallsRoute.GET, "/api/costs/applications/calls")).status).toBe(400);
		expect((await call(AppCallsRoute.GET, "/api/costs/applications/calls?app=shop&start=2026-11-20T00:00:00Z&end=2026-11-01T00:00:00Z")).status).toBe(400);
		expect(mockAppCalls).not.toHaveBeenCalled();
	});
});

describe("Compliance's finding → its security case", () => {
	const path = "/api/governance/findings/cofinding00000000000000001/source-case";
	const ctx = { params: { id: "cofinding00000000000000001" } };

	it("answers a Security & Compliance person with the case's state and nothing about who it is about", async () => {
		as("workspace.security", "compliance.read");
		const res = await call(SourceCase.GET, path, ctx);
		expect(res.status).toBe(200);
		expect(Object.keys(res.body.data).sort()).toEqual(["breached", "closedAt", "createdAt", "evidenceCount", "id", "severity", "slaDueAt", "source", "status", "title"]);
		expect(JSON.stringify(res.body)).not.toMatch(/Jane|3f9a1c|user_b|subject/);
	});

	it("is refused to someone without the finding's permission, or holding only another workspace", async () => {
		as("workspace.security");
		expect((await call(SourceCase.GET, path, ctx)).status).toBe(403);
		as("workspace.finance", "compliance.read", "cases.read");
		expect((await call(SourceCase.GET, path, ctx)).status).toBe(403);
	});

	it("finds nothing in another organization's config, and refuses a bad id", async () => {
		as("workspace.security", "compliance.read");
		mockSession.databaseConfigId = "cfg_b";
		expect((await call(SourceCase.GET, path, ctx)).status).toBe(404);
		expect((await call(SourceCase.GET, "/api/governance/findings/x'1/source-case", { params: { id: "x'1;" } })).status).toBe(400);
	});
});

describe("Security's case → its compliance finding", () => {
	const path = "/api/cases/cacase0000000000000000001/finding";
	const ctx = { params: { id: "cacase0000000000000000001" } };

	it("answers a Security-only person with the finding's state, never its owner or recorded text", async () => {
		as("workspace.security", "cases.read");
		const res = await call(CaseFinding.GET, path, ctx);
		expect(res.status).toBe(200);
		expect(Object.keys(res.body.data).sort()).toEqual(["actionDoneAt", "closedAt", "controlIds", "createdAt", "dueDate", "framework", "id", "severity", "source", "status", "title"]);
		expect(JSON.stringify(res.body)).not.toMatch(/Jane|Retrain|Training|Blocked/);
	});

	it("is refused to someone without cases.read, or holding only Compliance", async () => {
		as("workspace.security");
		expect((await call(CaseFinding.GET, path, ctx)).status).toBe(403);
		as("workspace.compliance", "cases.read", "compliance.read");
		expect((await call(CaseFinding.GET, path, ctx)).status).toBe(403);
	});

	it("finds nothing in another organization's config, and refuses a bad id", async () => {
		as("workspace.security", "cases.read");
		mockSession.databaseConfigId = "cfg_b";
		expect((await call(CaseFinding.GET, path, ctx)).status).toBe(404);
		expect((await call(CaseFinding.GET, "/api/cases/bad/finding", { params: { id: "../x" } })).status).toBe(400);
	});
});

describe("Finance's cost-of-code example → its trace's cost", () => {
	const trace = "0123456789abcdef0123456789abcdef";
	const span = "0123456789abcdef";
	const path = `/api/costs/code/trace?traceId=${trace}&spanId=${span}`;

	it("answers a Finance-only person from their own config", async () => {
		as("workspace.finance", "costs.read");
		mockTraceCost.mockResolvedValue({ traceId: trace, cost: 1.5, models: [] });
		const res = await call(TraceCostRoute.GET, path);
		expect(res.status).toBe(200);
		expect(res.body.data.cost).toBe(1.5);
		expect(mockTraceCost).toHaveBeenCalledWith("cfg_a", trace, span, expect.anything());
	});

	it("is refused without costs.read or the Finance workspace", async () => {
		as("workspace.finance");
		expect((await call(TraceCostRoute.GET, path)).status).toBe(403);
		as("workspace.engineering", "costs.read");
		expect((await call(TraceCostRoute.GET, path)).status).toBe(403);
		expect(mockTraceCost).not.toHaveBeenCalled();
	});

	it("refuses ids that are not ids, and says when the trace is gone", async () => {
		as("workspace.finance", "costs.read");
		expect((await call(TraceCostRoute.GET, "/api/costs/code/trace?traceId=x' OR 1=1")).status).toBe(400);
		expect((await call(TraceCostRoute.GET, `/api/costs/code/trace?traceId=${trace}&spanId=zz`)).status).toBe(400);
		mockTraceCost.mockResolvedValue(null);
		expect((await call(TraceCostRoute.GET, path)).status).toBe(404);
	});
});
