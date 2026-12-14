/**
 * @jest-environment node
 *
 * SHIELD: the security case and review queue API: who may read, work, review,
 * reveal and configure (cases.* permissions, held by administrators,
 * compliance officers and analysts — not members or viewers); that every read
 * and write is the caller's own database config; malformed JSON and bad ids
 * refused; evidence from another environment refused; assignees only from the
 * organisation; escalation to a finding needing that permission too; the
 * reveal recorded; content only for those who may read requests; a review
 * recorded once; and audit records that never carry text people typed or the
 * name of who a case is about.
 */
type Row = Record<string, any>;

const mockStore: Record<string, Row[]> = {};
let mockSeq = 0;
const mockId = (prefix: string) => `${prefix}${String(++mockSeq).padStart(22 - prefix.length, "0")}`;
const eq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "NOT") return !mockMatches(row, v);
		if (k === "OR") return (v as Row[]).some((w) => mockMatches(row, w));
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			if ("not" in v) return row[k] !== v.not;
			if ("lt" in v || "gte" in v || "lte" in v) {
				const t = row[k] instanceof Date ? row[k].getTime() : row[k];
				const n = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number));
				return t !== null && t !== undefined && (!("lt" in v) || t < n(v.lt)) && (!("gte" in v) || t >= n(v.gte)) && (!("lte" in v) || t <= n(v.lte));
			}
			if ("contains" in v) return String(row[k] ?? "").toLowerCase().includes(String(v.contains).toLowerCase());
		}
		return eq(row[k] ?? null, v);
	});
}
const withCount = (model: string, row: Row) => (model === "securityCase" ? { ...row, _count: { evidence: mockStore.securityCaseEvidence.filter((e) => e.caseId === row.id).length } } : row);
const DEFAULTS: Record<string, () => Row> = {
	securityCase: () => ({ description: "", severity: "medium", status: "new", dismissReason: null, resolution: "", source: "manual", assigneeUserId: null, slaBreachAlertedAt: null, subjectType: null, subjectHash: null, subjectSealed: null, riskScore: 0, detectionRuleId: null, templateKey: null, autoKey: null, findingId: null, closedAt: null }),
	securityCaseEvent: () => ({ fromStatus: null, toStatus: null, changed: [], body: "" }),
	reviewItem: () => ({ status: "pending", outcome: null, note: "", reviewerUserId: null, reviewedAt: null, caseId: null, facts: {}, riskScore: 0, contentStored: false }),
	complianceFinding: () => ({ containment: "", rootCause: "", actionPlan: "", actionDoneAt: null, effectivenessReviewAt: null, effectivenessBasis: null, effectivenessReason: "", acceptanceJustification: "", acceptanceApprover: "", closedAt: null }),
};
function mockModel(model: string) {
	const rows = () => (mockStore[model] ||= []);
	return {
		findMany: jest.fn(async ({ where, take }: Row = {}) => rows().filter((r) => mockMatches(r, where)).slice(0, take ?? 10_000).map((r) => withCount(model, r))),
		findFirst: jest.fn(async ({ where }: Row = {}) => {
			const r = rows().find((x) => mockMatches(x, where));
			return r ? withCount(model, r) : null;
		}),
		findUnique: jest.fn(async ({ where }: Row = {}) => rows().find((x) => mockMatches(x, where)) ?? null),
		count: jest.fn(async ({ where }: Row = {}) => rows().filter((r) => mockMatches(r, where)).length),
		create: jest.fn(async ({ data }: Row) => {
			const now = new Date();
			const row = { id: mockId(model.slice(0, 2)), createdAt: now, updatedAt: now, ...(DEFAULTS[model]?.() ?? {}), ...data };
			rows().push(row);
			return withCount(model, row);
		}),
		createMany: jest.fn(async ({ data }: Row) => {
			let count = 0;
			for (const d of data as Row[]) {
				const dup = model === "securityCaseEvidence" && rows().some((r) => r.caseId === d.caseId && r.kind === d.kind && r.ref === d.ref);
				if (dup) continue;
				rows().push({ id: mockId("ev"), createdAt: new Date(), ...(DEFAULTS[model]?.() ?? {}), ...d });
				count += 1;
			}
			return { count };
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const hit = rows().filter((r) => mockMatches(r, where));
			for (const r of hit) Object.assign(r, data, { updatedAt: new Date((r.updatedAt?.getTime?.() ?? 0) + 1) });
			return { count: hit.length };
		}),
		update: jest.fn(async ({ where, data }: Row) => Object.assign(rows().find((r) => r.id === where.id)!, data)),
		deleteMany: jest.fn(async ({ where }: Row) => {
			const before = rows().length;
			mockStore[model] = rows().filter((r) => !mockMatches(r, where));
			return { count: before - mockStore[model].length };
		}),
	};
}
const mockDb: Record<string, ReturnType<typeof mockModel>> = {};
for (const model of ["securityCase", "securityCaseEvidence", "securityCaseEvent", "reviewItem", "reviewSamplingPolicy", "analystFinding", "alertEvent", "organisationUser", "databaseConfig", "user", "complianceFinding", "complianceFindingEvent", "aiRisk", "detectionRule"]) mockDb[model] = mockModel(model);
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
// The guard events table, held per tenant like the real one: a query sees
// only rows whose database_config_id its tenant predicate names.
const mockGuardEvents: Row[] = [];
const mockCollector = jest.fn(async ({ query }: { query: string }) => {
	if (!query.includes("shield360_guard_events")) return { data: [] };
	const tenant = /database_config_id = '([^']+)'/.exec(query)?.[1];
	const ids = Array.from((/event_id IN \(([^)]*)\)/.exec(query)?.[1] ?? "").matchAll(/'([^']*)'/g), (m) => m[1]);
	return { data: mockGuardEvents.filter((r) => r.database_config_id === tenant && ids.includes(r.event_id)) };
});
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: (...a: [{ query: string }]) => mockCollector(...a), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn() }));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/platform/retention/store", () => ({ contentPolicyFor: jest.fn(async () => ({ settings: { storeContent: false }, fallback: false })) }));
const mockEmit = jest.fn(async (_input: unknown) => undefined);
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: (input: unknown) => mockEmit(input) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	organisationOfConfig: jest.fn(async (id: string) => (id === "cfg_a" ? "org_a" : "org_b")),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/cases/route";
import * as One from "@/app/api/cases/[id]/route";
import * as Comments from "@/app/api/cases/[id]/comments/route";
import * as Evidence from "@/app/api/cases/[id]/evidence/route";
import * as Reveal from "@/app/api/cases/reveal/route";
import * as Queue from "@/app/api/cases/queue/route";
import * as Item from "@/app/api/cases/review/items/[id]/route";
import * as Content from "@/app/api/cases/review/items/[id]/content/route";
import * as Policies from "@/app/api/cases/review/policies/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { runCaseSlaAlerts } from "@/lib/platform/cases/sla";
import { sealSubject } from "@/lib/platform/cases/subjects";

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
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const asPermissions = (permissions: string[]) =>
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) });
const req = (method: string, path: string, body?: unknown) =>
	new Request(`http://localhost${path}`, { method, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body), headers: { "Content-Type": "application/json" } }) });
const ctx = (id: string) => ({ params: { id } });
const call = async (handler: (r: Request, c: any) => Promise<Response> | Response, request: Request, context: unknown = {}) => {
	const res = await handler(request, context);
	return { status: res.status, body: await res.json() };
};
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

const VIOLATION = { kind: "violation", ref: "guard:evt1" };
const guardEvent = (event_id: string, database_config_id: string, user_name: string, over: Row = {}) => ({
	event_id,
	database_config_id,
	occurred: "2026-10-14 10:00:00.000",
	u_category: "sensitive_data",
	u_outcome: "sent_anyway",
	u_channel: "browser_extension",
	u_severity: "critical",
	client: "chatgpt",
	target: "prompt",
	kinds: "api_key",
	user_name,
	host_name: "laptop-1",
	subject: "",
	findings: "[]",
	model: "",
	policy_version: "",
	override_reason: "needed it",
	...over,
});

beforeAll(() => {
	process.env.NEXTAUTH_SECRET = "test-only-secret-for-sealing-subjects";
});

beforeEach(() => {
	jest.clearAllMocks();
	for (const key of Object.keys(mockDb)) mockStore[key] = [];
	mockStore.organisationUser = [
		{ id: "ou1", organisationId: "org_a", userId: "user_a", role: "admin", accessExpiresAt: null, user: { id: "user_a", name: "Ada Admin", email: "ada@acme.test" } },
		{ id: "ou2", organisationId: "org_a", userId: "user_b", role: "member", accessExpiresAt: null, user: { id: "user_b", name: "Ben", email: "ben@acme.test" } },
		{ id: "ou3", organisationId: "org_a", userId: "user_aud", role: "auditor", accessExpiresAt: new Date("2027-01-01"), user: { id: "user_aud", name: "Aud", email: "aud@x.test" } },
		{ id: "ou4", organisationId: "org_b", userId: "user_z", role: "admin", accessExpiresAt: null, user: { id: "user_z", name: "Zed", email: "z@b.test" } },
	];
	mockStore.databaseConfig = [{ id: "cfg_a", projectId: "proj_a" }, { id: "cfg_b", projectId: "proj_b" }];
	mockStore.user = [{ id: "user_a", name: "Ada Admin", email: "ada@acme.test" }];
	mockStore.analystFinding = [{ id: "cstoryb000000000000000001", databaseConfigId: "cfg_b", severity: "critical", kind: "story", subjects: [{ alias: "person-1", type: "person", key: "zed" }], createdAt: new Date() }];
	mockGuardEvents.length = 0;
	mockGuardEvents.push(
		guardEvent("evt1", "cfg_a", "Ana Lopez"),
		guardEvent("evt2", "cfg_a", "Bo"),
		guardEvent("evt3", "cfg_a", "Ana Lopez"),
		guardEvent("evt9", "cfg_a", "Ana Lopez"),
		guardEvent("evtB", "cfg_b", "Zed")
	);
	asPermissions(role("admin"));
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
});

async function openCase(body: Record<string, unknown> = { evidence: [VIOLATION] }) {
	return call(List.POST, req("POST", "/api/cases", body));
}

describe("permissions", () => {
	it("are held by administrators, compliance officers and analysts, not members or viewers; reveal and sampling stay with compliance", () => {
		for (const key of ["cases.read", "cases.manage", "cases.review"]) {
			expect(role("admin")).toContain(key);
			expect(role("compliance")).toContain(key);
			expect(role("analyst")).toContain(key);
			expect(role("member")).not.toContain(key);
			expect(role("viewer")).not.toContain(key);
		}
		expect(role("compliance")).toEqual(expect.arrayContaining(["cases.reveal", "cases.configure"]));
		expect(role("analyst")).not.toContain("cases.reveal");
	});

	it("refuses a member to read and a viewer to open a case", async () => {
		asPermissions(role("member"));
		expect((await call(List.GET, req("GET", "/api/cases"))).status).toBe(403);
		asPermissions(role("viewer"));
		expect((await openCase()).status).toBe(403);
		expect(mockStore.securityCase).toHaveLength(0);
	});

	it("refuses the review queue without cases.review and the reveal without cases.reveal", async () => {
		asPermissions(["cases.read", "cases.manage"]);
		expect((await call(Queue.GET, req("GET", "/api/cases/queue"))).status).toBe(403);
		expect((await call(Reveal.POST, req("POST", "/api/cases/reveal", { type: "case", id: "cabcdefghijklmnopqrstu" }))).status).toBe(403);
	});
});

describe("opening cases", () => {
	it("refuses malformed JSON and bad input with 400", async () => {
		expect((await openCase("{nope" as unknown as Record<string, unknown>)).status).toBe(400);
		expect((await openCase({ evidence: [{ kind: "review_item", ref: "x" }] })).status).toBe(400);
		expect((await call(One.PATCH, req("PATCH", "/api/cases/x", "{bad"), ctx("../etc"))).status).toBe(400);
	});

	it("opens a case in the caller's environment, sealed, with a pseudonym and no name in the audit log", async () => {
		const { status, body } = await openCase({ evidence: [VIOLATION], environment: "cfg_b", databaseConfigId: "cfg_b" });
		expect(status).toBe(201);
		const c = body.data.cases[0];
		expect(c).toEqual(expect.objectContaining({ source: "violation", status: "new", subjectType: "person", evidenceCount: 1 }));
		expect(c.subjectAlias).toHaveLength(6);
		const stored = mockStore.securityCase[0];
		expect(stored.databaseConfigId).toBe("cfg_a");
		expect(stored.subjectSealed).not.toContain("Ana");
		expect(JSON.stringify(body)).not.toContain("Ana Lopez");
		expect(JSON.stringify(audits())).not.toContain("Ana");
		expect(audits()).toEqual([expect.objectContaining({ action: "cases.create", targetId: c.id })]);
	});

	it("opens one case per person in bulk", async () => {
		const other = { kind: "violation", ref: "guard:evt2" };
		const third = { kind: "violation", ref: "guard:evt3" };
		const { status, body } = await openCase({ group: "per_subject", evidence: [VIOLATION, other, third] });
		expect(status).toBe(201);
		expect(body.data.cases.map((c: any) => c.evidenceCount).sort()).toEqual([1, 2]);
	});

	it("refuses evidence from another environment and assignees outside the organization", async () => {
		expect((await openCase({ evidence: [{ kind: "story", ref: "cstoryb000000000000000001" }] })).status).toBe(404);
		expect((await openCase({ title: "x", assigneeUserId: "user_z" })).status).toBe(400);
		expect((await openCase({ title: "x", assigneeUserId: "user_aud" })).status).toBe(400);
		expect(mockStore.securityCase).toHaveLength(0);
	});

	it("takes the facts and who it is about from the stored event, never from the request", async () => {
		const forged = await openCase({ evidence: [{ ...VIOLATION, facts: { severity: "info", outcome: "allowed" }, subject: { type: "person", name: "Someone Else" }, occurredAt: "2020-01-01T00:00:00Z" }] });
		expect(forged.status).toBe(400);
		expect(mockStore.securityCase).toHaveLength(0);

		const { status } = await openCase({ evidence: [VIOLATION] });
		expect(status).toBe(201);
		const evidence = mockStore.securityCaseEvidence[0];
		expect(evidence.facts).toEqual({ category: "sensitive_data", outcome: "sent_anyway", channel: "browser_extension", severity: "critical", tool: "chatgpt", kinds: ["api_key"] });
		expect(evidence.occurredAt).toEqual(new Date("2026-10-14T10:00:00.000Z"));
		// What the person typed (the override reason) is never stored.
		expect(JSON.stringify(evidence)).not.toContain("needed it");
		expect(mockStore.securityCase[0]).toEqual(expect.objectContaining({ severity: "critical", subjectHash: sealSubject("cfg_a", "person", "Ana Lopez")!.subjectHash }));
	});

	it("does not find event ids from another tenant, unknown ids, or categories the caller's role hides (404); refuses malformed ids (400)", async () => {
		expect((await openCase({ evidence: [{ kind: "violation", ref: "guard:evtB" }] })).status).toBe(404);
		expect((await openCase({ evidence: [VIOLATION, { kind: "violation", ref: "guard:evtB" }] })).status).toBe(404);
		expect((await openCase({ evidence: [{ kind: "data_protection", ref: "guard:missing" }] })).status).toBe(404);
		expect((await openCase({ evidence: [{ kind: "violation", ref: "guard:evt1' OR '1'='1" }] })).status).toBe(400);
		expect((await openCase({ evidence: [{ kind: "violation", ref: "evt1" }] })).status).toBe(400);
		expect((await openCase({ evidence: [{ kind: "data_protection", ref: "sequence:evt1" }] })).status).toBe(400);
		// The session's environment decides, whatever the body says.
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_z", databaseConfigId: "cfg_b" }]);
		expect((await openCase({ evidence: [VIOLATION], databaseConfigId: "cfg_a" })).status).toBe(404);
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
		// A role that may work cases but not see data-protection events cannot make evidence of them.
		asPermissions(["cases.read", "cases.manage"]);
		expect((await openCase({ evidence: [VIOLATION] })).status).toBe(404);
		expect(mockStore.securityCase).toHaveLength(0);
		// Every read of the events named the session's tenant.
		for (const [{ query }] of mockCollector.mock.calls as unknown as [{ query: string }][]) expect(query).toMatch(/database_config_id = 'cfg_[ab]'/);
	});

	it("tells the alert channels about an assignment, without the title or who it is about", async () => {
		const opened = await openCase({ title: "Ana pasted keys", evidence: [VIOLATION], assigneeUserId: "user_b" });
		expect(opened.status).toBe(201);
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "case.assigned", organisationId: "org_a", databaseConfigId: "cfg_a" }));
		expect(JSON.stringify(mockEmit.mock.calls)).not.toMatch(/Ana|Ben/);
	});
});

describe("working a case", () => {
	it("is not found from another environment", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_z", databaseConfigId: "cfg_b" }]);
		expect((await call(One.GET, req("GET", `/api/cases/${id}`), ctx(id))).status).toBe(404);
		expect((await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "start" }), ctx(id))).status).toBe(404);
		expect((await call(Comments.POST, req("POST", `/api/cases/${id}/comments`, { body: "hi" }), ctx(id))).status).toBe(404);
	});

	it("moves through the workflow, records each step, and refuses an illegal one", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		expect((await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "start" }), ctx(id))).body.data.case.status).toBe("investigating");
		expect((await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "start" }), ctx(id))).status).toBe(409);
		expect((await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "dismiss", dismissReason: "false_positive", note: "Ana's test key" }), ctx(id))).body.data.case.status).toBe("dismissed");
		expect((await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "assign", assigneeUserId: "user_b" }), ctx(id))).status).toBe(409);
		const detail = await call(One.GET, req("GET", `/api/cases/${id}`), ctx(id));
		expect(detail.body.data.case.events.map((e: any) => e.action)).toEqual(["create", "start", "dismiss"]);
		expect(detail.body.data.nextActions).toEqual(["reopen"]);
		expect(JSON.stringify(audits())).not.toContain("test key");
	});

	it("keeps comments on the timeline and out of the audit log", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		expect((await call(Comments.POST, req("POST", `/api/cases/${id}/comments`, "{x"), ctx(id))).status).toBe(400);
		expect((await call(Comments.POST, req("POST", `/api/cases/${id}/comments`, { body: "Spoke to Ana" }), ctx(id))).status).toBe(201);
		const detail = await call(One.GET, req("GET", `/api/cases/${id}`), ctx(id));
		expect(detail.body.data.case.events.find((e: any) => e.action === "comment").body).toBe("Spoke to Ana");
		expect(JSON.stringify(audits())).not.toContain("Spoke");
	});

	it("adds evidence once", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		const more = await call(Evidence.POST, req("POST", `/api/cases/${id}/evidence`, { evidence: [VIOLATION, { kind: "violation", ref: "guard:evt9" }] }), ctx(id));
		expect(more.body.data.added).toBe(1);
		expect((await call(Evidence.POST, req("POST", `/api/cases/${id}/evidence`, { evidence: [{ kind: "violation", ref: "guard:evtB" }] }), ctx(id))).status).toBe(404);
		expect((await call(Evidence.POST, req("POST", `/api/cases/${id}/evidence`, { evidence: [{ ...VIOLATION, facts: { outcome: "allowed" } }] }), ctx(id))).status).toBe(400);
	});

	it("escalates to a corrective-action finding only with the permission to manage findings", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		asPermissions(["cases.read", "cases.manage"]);
		expect((await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "escalate", raiseFinding: true }), ctx(id))).status).toBe(403);
		asPermissions(role("compliance"));
		const escalated = await call(One.PATCH, req("PATCH", `/api/cases/${id}`, { action: "escalate", raiseFinding: true }), ctx(id));
		expect(escalated.status).toBe(200);
		expect(escalated.body.data.findingId).toBeTruthy();
		expect(mockStore.complianceFinding[0]).toEqual(expect.objectContaining({ source: "security_case", sourceRecordId: id, databaseConfigId: "cfg_a" }));
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "case.escalated" }));
	});
});

describe("revealing who a case is about", () => {
	it("returns the name to those allowed, records it on the timeline and in the audit log without the name", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		asPermissions(role("compliance"));
		const revealed = await call(Reveal.POST, req("POST", "/api/cases/reveal", { type: "case", id }));
		expect(revealed.body.data.name).toBe("Ana Lopez");
		expect(mockStore.securityCaseEvent.some((e) => e.caseId === id && e.action === "reveal")).toBe(true);
		const access = audits().find((e: any) => e.action === "cases.subject.reveal");
		expect(access).toEqual(expect.objectContaining({ category: "access", targetId: id }));
		expect(JSON.stringify(audits())).not.toContain("Ana");
	});

	it("reveals nothing across environments", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_z", databaseConfigId: "cfg_b" }]);
		expect((await call(Reveal.POST, req("POST", "/api/cases/reveal", { type: "case", id }))).status).toBe(404);
	});
});

describe("the review queue", () => {
	const seedItem = (over: Row = {}) => {
		const subject = sealSubject("cfg_a", "person", "Ana Lopez")!;
		const row = {
			id: mockId("ri"),
			databaseConfigId: "cfg_a",
			policyId: null,
			source: "interactions",
			ref: "0af7651916cd43dd8448eb211c80319c:b7ad6b7169203331",
			occurredAt: new Date(),
			...subject,
			facts: { model: "gpt-4o" },
			contentStored: true,
			riskScore: 30,
			dueAt: new Date(Date.now() - 1000),
			status: "pending",
			outcome: null,
			note: "",
			reviewerUserId: null,
			reviewedAt: null,
			caseId: null,
			createdAt: new Date(),
			...over,
		};
		mockStore.reviewItem.push(row);
		return row;
	};

	it("lists breached items first, with pseudonyms only", async () => {
		seedItem();
		const { status, body } = await call(Queue.GET, req("GET", "/api/cases/queue"));
		expect(status).toBe(200);
		expect(body.data.queue[0]).toEqual(expect.objectContaining({ type: "review", breached: true }));
		expect(JSON.stringify(body)).not.toContain("Ana");
	});

	it("records a review once, and a violation may open a case with the item as evidence", async () => {
		const item = seedItem();
		expect((await call(Item.PATCH, req("PATCH", `/api/cases/review/items/${item.id}`, "{"), ctx(item.id))).status).toBe(400);
		const first = await call(Item.PATCH, req("PATCH", `/api/cases/review/items/${item.id}`, { outcome: "violation", note: "Ana leaked", openCase: true }), ctx(item.id));
		expect(first.status).toBe(200);
		expect(first.body.data.caseId).toBeTruthy();
		expect(mockStore.securityCase[0]).toEqual(expect.objectContaining({ source: "review", subjectHash: item.subjectHash }));
		expect(mockStore.securityCaseEvidence[0]).toEqual(expect.objectContaining({ kind: "review_item", ref: item.id }));
		expect((await call(Item.PATCH, req("PATCH", `/api/cases/review/items/${item.id}`, { outcome: "compliant" }), ctx(item.id))).status).toBe(409);
		expect(JSON.stringify(audits())).not.toContain("leaked");
	});

	it("refuses a reviewer who may not open cases from opening one", async () => {
		const item = seedItem();
		asPermissions(["cases.review"]);
		expect((await call(Item.PATCH, req("PATCH", `/api/cases/review/items/${item.id}`, { outcome: "violation", openCase: true }), ctx(item.id))).status).toBe(403);
	});

	it("opens content only for reviewers who may read requests, and only where content is stored", async () => {
		const item = seedItem();
		asPermissions(["cases.review"]);
		expect((await call(Content.GET, req("GET", `/api/cases/review/items/${item.id}/content`), ctx(item.id))).status).toBe(403);
		asPermissions(["cases.review", "traces.read"]);
		const res = await call(Content.GET, req("GET", `/api/cases/review/items/${item.id}/content`), ctx(item.id));
		expect(res.status).toBe(200);
		// The organisation no longer stores content (the mock): nothing is read.
		expect(res.body.data).toEqual({ available: false, reason: "not_stored", fields: [] });
		expect(audits().find((e: any) => e.action === "cases.review.content.read")).toEqual(expect.objectContaining({ category: "access", targetId: item.id }));
	});

	it("needs cases.configure to add a sampling policy, and says when content is not stored", async () => {
		asPermissions(["cases.review"]);
		const listed = await call(Policies.GET, req("GET", "/api/cases/review/policies"));
		expect(listed.body.data).toEqual(expect.objectContaining({ storesContent: false, policies: [] }));
		expect((await call(Policies.POST, req("POST", "/api/cases/review/policies", { name: "x", source: "interactions" }))).status).toBe(403);
		asPermissions(role("compliance"));
		expect((await call(Policies.POST, req("POST", "/api/cases/review/policies", "{"))).status).toBe(400);
		expect((await call(Policies.POST, req("POST", "/api/cases/review/policies", { name: "Daily 1%", source: "guard_decisions", ratePerTenThousand: 100 }))).status).toBe(201);
		expect(mockStore.reviewSamplingPolicy[0].databaseConfigId).toBe("cfg_a");
	});
});

describe("the SLA breach alert", () => {
	it("raises one alert per due date for an open case past it, and records it on the timeline", async () => {
		const { body } = await openCase();
		const id = body.data.cases[0].id;
		const row = mockStore.securityCase.find((r) => r.id === id)!;
		row.slaDueAt = new Date(Date.now() - 60_000);
		row.databaseConfig = { projectId: "proj_a", project: { organisationId: "org_a" } };
		mockEmit.mockClear();
		const first = await runCaseSlaAlerts(new Date());
		expect(first.alerts).toBe(1);
		expect(mockEmit).toHaveBeenCalledWith(expect.objectContaining({ kind: "case.sla_breached", dedupeKey: expect.stringContaining(id) }));
		expect((await runCaseSlaAlerts(new Date())).alerts).toBe(0);
		expect(mockStore.securityCaseEvent.some((e) => e.caseId === id && e.action === "sla_breach")).toBe(true);
	});
});
