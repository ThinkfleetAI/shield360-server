import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the internal audit and management review API: who may read and
 * change them (compliance.read to read, compliance.reviews.manage to change;
 * an Auditor reads only); that every read and write is the caller's own
 * database config, whatever the request says; malformed JSON, bad ids and
 * invalid fields are refused with 400; illegal steps with 409; the lead
 * auditor's independence warning and its recorded override; a finding raised
 * from a nonconformity or a review action, linked both ways and only once; a
 * signed-off review that changes no more except its actions' status, with its
 * input pack kept; and audit-log records without the text people typed.
 */
type Row = Record<string, any>;

const mockStore: Record<string, Row[]> = {};
let mockSeq = 0;
const mockId = (prefix: string) => `${prefix}${String(++mockSeq).padStart(24 - prefix.length, "0")}`;
const eq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "NOT") return !mockMatches(row, v);
		if (k === "OR") return (v as Row[]).some((w) => mockMatches(row, w));
		if (k === "auditId_controlId") return row.auditId === v.auditId && row.controlId === v.controlId;
		if (v && typeof v === "object" && !(v instanceof Date) && !Array.isArray(v)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			if ("not" in v) return row[k] !== v.not;
			if ("has" in v) return (row[k] ?? []).includes(v.has);
			if ("lt" in v || "gte" in v || "lte" in v) {
				if (row[k] === null || row[k] === undefined) return false;
				const t = row[k] instanceof Date ? row[k].getTime() : row[k];
				const n = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number));
				return (!("lt" in v) || t < n(v.lt)) && (!("gte" in v) || t >= n(v.gte)) && (!("lte" in v) || t <= n(v.lte));
			}
		}
		return eq(row[k], v);
	});
}
const DEFAULTS: Record<string, () => Row> = {
	internalAudit: () => ({ scope: "", criteria: "", leadAuditorUserId: null, leadAuditorName: "", independenceConflicts: [], independenceOverrideReason: "", summary: "", startedAt: null, startedByUserId: null, reportedAt: null, reportedByUserId: null, overdueAlertedFor: null, controlIds: [] }),
	internalAuditConclusion: () => ({ note: "", findingId: null }),
	managementReview: () => ({ attendeeUserIds: [], externalAttendees: [], issuesChanges: "", interestedParties: "", improvementOpportunities: "", inputPack: null, inputPackGeneratedAt: null, heldAt: null, heldByUserId: null, signedOffAt: null, signedOffByUserId: null }),
	managementReviewAction: () => ({ owner: "", findingId: null, completedAt: null, status: "open" }),
	complianceFinding: () => ({ containment: "", rootCause: "", actionPlan: "", actionDoneAt: null, effectivenessReviewAt: null, effectivenessBasis: null, effectivenessReason: "", acceptanceJustification: "", acceptanceApprover: "", closedAt: null, sourceRecordId: null }),
	complianceFindingEvent: () => ({}),
};
function mockModel(name: string) {
	const rows = () => (mockStore[name] ??= []);
	const touch = (r: Row) => (r.updatedAt = new Date((r.updatedAt?.getTime?.() ?? Date.now()) + 1));
	return {
		findMany: jest.fn(async ({ where }: Row = {}) => rows().filter((r) => mockMatches(r, where))),
		findFirst: jest.fn(async ({ where }: Row = {}) => rows().find((r) => mockMatches(r, where)) ?? null),
		findUnique: jest.fn(async ({ where }: Row) => rows().find((r) => mockMatches(r, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			const now = new Date();
			const row = { id: mockId(name.slice(0, 6).toLowerCase()), createdAt: now, updatedAt: now, ...(DEFAULTS[name]?.() ?? {}), ...data };
			rows().push(row);
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const hit = rows().filter((r) => mockMatches(r, where));
			for (const r of hit) {
				Object.assign(r, data);
				touch(r);
			}
			return { count: hit.length };
		}),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			const found = rows().find((r) => mockMatches(r, where));
			if (found) {
				Object.assign(found, update);
				touch(found);
				return found;
			}
			const now = new Date();
			const row = { id: mockId("concl"), createdAt: now, updatedAt: now, ...(DEFAULTS[name]?.() ?? {}), ...create };
			rows().push(row);
			return row;
		}),
		deleteMany: jest.fn(async ({ where }: Row) => {
			const before = rows().length;
			mockStore[name] = rows().filter((r) => !mockMatches(r, where));
			return { count: before - mockStore[name].length };
		}),
	};
}
const mockDb: Record<string, ReturnType<typeof mockModel>> = Object.fromEntries(
	[
		"internalAudit",
		"internalAuditConclusion",
		"managementReview",
		"managementReviewAction",
		"managementSystemSettings",
		"complianceFinding",
		"complianceFindingEvent",
		"controlApplicability",
		"organisationUser",
		"user",
		"databaseConfig",
		"aiRisk",
	].map((n) => [n, mockModel(n)])
);
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const mockPack = { version: 1, generatedAt: "2026-10-10T12:00:00.000Z", period: { from: "2025-10-01", to: "2026-09-30" }, unavailable: [], previousReview: null, controls: null, findings: null, audits: null, risks: null, inventory: null, soa: null };
jest.mock("@/lib/platform/governance/management-system/gather", () => ({
	liveGatherDeps: {},
	generateInputPack: jest.fn(async () => mockPack),
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Audits from "@/app/api/governance/internal-audits/route";
import * as Audit from "@/app/api/governance/internal-audits/[id]/route";
import * as Reviews from "@/app/api/governance/management-reviews/route";
import * as Review from "@/app/api/governance/management-reviews/[id]/route";
import * as Settings from "@/app/api/governance/management-system/settings/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { generateInputPack } from "@/lib/platform/governance/management-system/gather";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";

class FullResponse {
	status: number;
	private body: unknown;
	constructor(body?: unknown, init?: { status?: number }) {
		this.body = body;
		this.status = init?.status ?? 200;
	}
	static json(body: unknown, init?: { status?: number }) {
		return new FullResponse(body, init);
	}
	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const asPermissions = (permissions: string[] | null, extra: Record<string, unknown> = {}) =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...extra } : null);
const asAuditor = () => asPermissions(AUDITOR_PERMISSIONS, { roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", ended: false } });
const ISO = POLICY_PACKS.find((p) => p.framework === "iso_42001")!;
const [C1, C2] = ISO.controls.map((c) => c.control_id);

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(`http://localhost${path}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: { id } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function plan(body: Record<string, unknown> = {}) {
	const response = await Audits.POST(send("POST", "/api/governance/internal-audits", JSON.stringify({ title: "Q4 audit of approvals", framework: "iso_42001", controlIds: [C1, C2], plannedDate: day(14), leadAuditorUserId: "user_lead", ...body })));
	return { status: response.status, json: await response.json() };
}
const patchAudit = async (id: string, body: Record<string, unknown>) => {
	const response = await Audit.PATCH(send("PATCH", `/api/governance/internal-audits/${id}`, JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
};
async function createReview(body: Record<string, unknown> = {}) {
	const response = await Reviews.POST(send("POST", "/api/governance/management-reviews", JSON.stringify({ title: "Annual review", periodFrom: day(-365), periodTo: day(-1), meetingDate: day(0), attendeeUserIds: ["user_a"], externalAttendees: ["Board chair"], ...body })));
	return { status: response.status, json: await response.json() };
}
const patchReview = async (id: string, body: Record<string, unknown>) => {
	const response = await Review.PATCH(send("PATCH", `/api/governance/management-reviews/${id}`, JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
};

beforeEach(() => {
	jest.clearAllMocks();
	for (const k of Object.keys(mockStore)) delete mockStore[k];
	mockStore.databaseConfig = [
		{ id: "cfg_a", project: { organisationId: "org_a" } },
		{ id: "cfg_b", project: { organisationId: "org_b" } },
	];
	mockStore.organisationUser = [
		{ organisationId: "org_a", userId: "user_a", user: { name: "Ana Lima", email: "ana@acme.test" } },
		{ organisationId: "org_a", userId: "user_lead", user: { name: "Lee Auditor", email: "lee@acme.test" } },
		{ organisationId: "org_b", userId: "user_b", user: { name: "Other Org", email: "o@b.test" } },
	];
	mockStore.user = [
		{ id: "user_a", name: "Ana Lima", email: "ana@acme.test" },
		{ id: "user_lead", name: "Lee Auditor", email: "lee@acme.test" },
	];
	mockStore.internalAudit = [
		{
			id: "cotheraudit00000000000001",
			databaseConfigId: "cfg_b",
			title: "Other environment's audit",
			framework: "iso_42001",
			controlIds: [],
			plannedDate: new Date("2026-01-01T00:00:00Z"),
			status: "planned",
			createdAt: new Date("2025-12-01T00:00:00Z"),
			updatedAt: new Date("2025-12-01T00:00:00Z"),
			...DEFAULTS.internalAudit(),
		},
	];
	mockStore.managementReview = [
		{
			id: "cotherreview0000000000001",
			databaseConfigId: "cfg_b",
			title: "Other environment's review",
			periodFrom: new Date("2025-01-01T00:00:00Z"),
			periodTo: new Date("2025-12-31T00:00:00Z"),
			meetingDate: new Date("2026-01-10T00:00:00Z"),
			status: "draft",
			createdAt: new Date("2025-12-01T00:00:00Z"),
			updatedAt: new Date("2025-12-01T00:00:00Z"),
			...DEFAULTS.managementReview(),
		},
	];
	asPermissions(role("compliance"));
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
});

describe("permissions", () => {
	it("are compliance.read to read and compliance.reviews.manage to change, held by administrators and compliance officers", () => {
		for (const key of ["admin", "compliance"]) expect(role(key)).toContain("compliance.reviews.manage");
		for (const key of ["member", "auditor"]) expect(SYSTEM_ROLES.find((r) => r.key === key)?.permissions ?? []).not.toContain("compliance.reviews.manage");
	});

	it("refuse every change to a role that may only read, and anyone signed out", async () => {
		asPermissions(["compliance.read"]);
		expect((await Audits.GET(get("/api/governance/internal-audits"))).status).toBe(200);
		expect((await Reviews.GET(get("/api/governance/management-reviews"))).status).toBe(200);
		expect((await plan()).status).toBe(403);
		expect((await createReview()).status).toBe(403);
		expect((await patchAudit("cotheraudit00000000000001", { action: "start" })).status).toBe(403);
		expect((await patchReview("cotherreview0000000000001", { action: "hold" })).status).toBe(403);
		expect((await Settings.PUT(send("PUT", "/api/governance/management-system/settings", JSON.stringify({ reviewIntervalMonths: 6 })))).status).toBe(403);
		asPermissions(null);
		expect((await Audits.GET(get("/api/governance/internal-audits"))).status).toBe(401);
		expect(mockDb.internalAudit.create).not.toHaveBeenCalled();
	});

	it("let an Auditor read audits and reviews, offer no forms or member names, and refuse every change", async () => {
		const { json: a } = await plan();
		const { json: r } = await createReview();
		asAuditor();
		const list = await (await Audits.GET(get("/api/governance/internal-audits"))).json();
		expect(list.data.canManage).toBe(false);
		expect(list.data.members).toEqual([]);
		const one = await Audit.GET(get(`/api/governance/internal-audits/${a.data.audit.id}`), routeContext(ctx(a.data.audit.id)));
		expect(one.status).toBe(200);
		expect((await one.json()).data.canManage).toBe(false);
		const review = await Review.GET(get(`/api/governance/management-reviews/${r.data.review.id}`), routeContext(ctx(r.data.review.id)));
		expect(review.status).toBe(200);
		expect((await review.json()).data.review.inputPack).toEqual(mockPack);
		expect((await plan()).status).toBe(403);
		expect((await patchAudit(a.data.audit.id, { action: "start" })).status).toBe(403);
		expect((await patchReview(r.data.review.id, { action: "hold" })).status).toBe(403);
	});
});

describe("internal audits", () => {
	it("refuse malformed JSON, bad ids and invalid fields with 400", async () => {
		expect((await Audits.POST(send("POST", "/api/governance/internal-audits", "{not json"))).status).toBe(400);
		expect((await plan({ title: "" })).status).toBe(400);
		expect((await plan({ controlIds: ["A.99.99"] })).status).toBe(400);
		expect((await plan({ plannedDate: "soon" })).status).toBe(400);
		// A lead auditor from another organisation is not one of ours.
		expect((await plan({ leadAuditorUserId: "user_b" })).status).toBe(400);
		expect((await patchAudit("../x", { action: "start" })).status).toBe(400);
		const bad = await Audit.PATCH(send("PATCH", "/api/governance/internal-audits/cotheraudit00000000000001", "{"), routeContext(ctx("cotheraudit00000000000001")));
		expect(bad.status).toBe(400);
		expect((await Audits.GET(get("/api/governance/internal-audits?framework=bogus"))).status).toBe(400);
		expect(mockDb.internalAudit.create).not.toHaveBeenCalled();
	});

	it("are the caller's own environment only, whatever the request names", async () => {
		const { status, json } = await plan({ databaseConfigId: "cfg_b" });
		expect(status).toBe(201);
		expect(mockStore.internalAudit.at(-1)).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", createdByUserId: "user_a" }));
		const { data } = await (await Audits.GET(get("/api/governance/internal-audits?databaseConfigId=cfg_b"))).json();
		expect(data.audits.map((a: Row) => a.id)).toEqual([json.data.audit.id]);
		expect(data.programme.framework).toBe("iso_42001");
		expect(data.members.map((u: Row) => u.id).sort()).toEqual(["user_a", "user_lead"]);
		expect((await patchAudit("cotheraudit00000000000001", { action: "start" })).status).toBe(404);
		expect((await Audit.GET(get("/api/governance/internal-audits/cotheraudit00000000000001"), routeContext(ctx("cotheraudit00000000000001")))).status).toBe(404);
	});

	it("walk planned → in progress → reported, refusing illegal steps with 409, and raise a finding from a nonconformity once", async () => {
		const { json } = await plan({ scope: "Agent approvals", criteria: "ISO/IEC 42001 and the approvals policy" });
		const id = json.data.audit.id;
		expect((await patchAudit(id, { action: "report", summary: "x" })).status).toBe(409);
		expect((await patchAudit(id, { action: "conclude", conclusions: [{ controlId: C1, conclusion: "conforms" }] })).status).toBe(409);
		expect((await patchAudit(id, { action: "start" })).status).toBe(200);
		expect((await patchAudit(id, { action: "start" })).status).toBe(409);
		expect((await patchAudit(id, { title: "Renamed" })).status).toBe(409);
		// A control outside scope is refused.
		expect((await patchAudit(id, { action: "conclude", conclusions: [{ controlId: ISO.controls[5].control_id, conclusion: "conforms" }] })).status).toBe(400);
		expect((await patchAudit(id, { action: "conclude", conclusions: [{ controlId: C1, conclusion: "major_nc", note: "Approvals bypassed by Ana Lima" }] })).status).toBe(200);
		// Not every control has a conclusion yet.
		expect((await patchAudit(id, { action: "report", summary: "One major nonconformity" })).status).toBe(409);
		expect((await patchAudit(id, { action: "conclude", conclusions: [{ controlId: C2, conclusion: "conforms" }], summary: "One major nonconformity" })).status).toBe(200);

		const raised = await patchAudit(id, { action: "raise_finding", controlId: C1 });
		expect(raised.status).toBe(201);
		const finding = raised.json.data.finding;
		expect(finding).toEqual(expect.objectContaining({ source: "internal_audit", sourceRecordId: id, controlIds: [C1], framework: "iso_42001", severity: "high", status: "open" }));
		expect(mockStore.internalAuditConclusion.find((c) => c.controlId === C1)?.findingId).toBe(finding.id);
		expect((await patchAudit(id, { action: "raise_finding", controlId: C1 })).status).toBe(409);
		// A conclusion that conforms raises nothing.
		expect((await patchAudit(id, { action: "raise_finding", controlId: C2 })).status).toBe(409);

		const reported = await patchAudit(id, { action: "report" });
		expect(reported.status).toBe(200);
		expect(reported.json.data.audit).toEqual(expect.objectContaining({ status: "reported", reportedAt: expect.any(String), conclusionCounts: expect.objectContaining({ major_nc: 1, conforms: 1 }) }));
		expect((await patchAudit(id, { action: "conclude", conclusions: [{ controlId: C2, conclusion: "minor_nc" }] })).status).toBe(409);

		const detail = await (await Audit.GET(get(`/api/governance/internal-audits/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.audit.conclusions.find((c: Row) => c.controlId === C1)).toEqual(expect.objectContaining({ conclusion: "major_nc", findingId: finding.id }));
		expect(detail.data.nextSteps).toEqual([]);

		const actions = auditEvents().map((e) => e.action);
		expect(actions).toEqual(expect.arrayContaining(["internal_audits.create", "internal_audits.start", "internal_audits.conclude", "internal_audits.raise_finding", "findings.create", "internal_audits.report"]));
		const text = JSON.stringify(auditEvents().map((e) => e.metadata));
		for (const typed of ["Agent approvals", "approvals policy", "Ana Lima", "One major nonconformity", "Q4 audit"]) expect(text).not.toContain(typed);
	});

	it("warn when the lead auditor owns a control or finding in scope, and go ahead only with a recorded reason", async () => {
		mockStore.controlApplicability = [{ databaseConfigId: "cfg_a", framework: "iso_42001", controlId: C1, owner: "Lee Auditor" }];
		mockStore.complianceFinding = [
			{ id: "cfindingowned000000000001", databaseConfigId: "cfg_a", framework: "iso_42001", controlIds: [C2], owner: "lee@acme.test", status: "open" },
			{ id: "cfindingclosed00000000001", databaseConfigId: "cfg_a", framework: "iso_42001", controlIds: [C2], owner: "lee@acme.test", status: "closed" },
		];
		const refused = await plan();
		expect(refused.status).toBe(409);
		expect(refused.json.conflicts).toEqual([`control:${C1}`, "finding:cfindingowned000000000001"]);
		expect((await plan({ overrideReason: "short" })).status).toBe(409);
		const { status, json } = await plan({ overrideReason: "Only trained auditor; the CISO reviews the report" });
		expect(status).toBe(201);
		expect(json.data.audit).toEqual(expect.objectContaining({ independenceConflicts: [`control:${C1}`, "finding:cfindingowned000000000001"], independenceOverrideReason: "Only trained auditor; the CISO reviews the report" }));
		// Someone independent clears the conflicts and the reason with them.
		const changed = await patchAudit(json.data.audit.id, { leadAuditorUserId: "user_a" });
		expect(changed.status).toBe(200);
		expect(changed.json.data.audit).toEqual(expect.objectContaining({ independenceConflicts: [], independenceOverrideReason: "" }));
		const [created] = auditEvents().filter((e) => e.action === "internal_audits.create");
		expect(created.metadata).toEqual(expect.objectContaining({ independenceConflicts: 2, independenceOverridden: true }));
		expect(JSON.stringify(created.metadata)).not.toContain("CISO");
	});

	it("refuse a change that lost a race with another", async () => {
		const { json } = await plan();
		mockDb.internalAudit.updateMany.mockResolvedValueOnce({ count: 0 });
		expect((await patchAudit(json.data.audit.id, { action: "start" })).status).toBe(409);
	});
});

describe("management reviews", () => {
	it("refuse malformed JSON, bad ids and invalid fields with 400", async () => {
		expect((await Reviews.POST(send("POST", "/api/governance/management-reviews", "nope"))).status).toBe(400);
		expect((await createReview({ periodFrom: day(-500) })).status).toBe(400);
		expect((await createReview({ attendeeUserIds: ["user_b"] })).status).toBe(400);
		expect((await createReview({ externalAttendees: ["x".repeat(200)] })).status).toBe(400);
		expect((await patchReview("bad", { action: "hold" })).status).toBe(400);
		expect((await patchReview("cotherreview0000000000001", { action: "hold" })).status).toBe(404);
		expect(mockDb.managementReview.create).not.toHaveBeenCalled();
	});

	it("walk draft → held → signed off, keep the input pack at sign-off, and change no more except actions' status", async () => {
		const { status, json } = await createReview({ databaseConfigId: "cfg_b" });
		expect(status).toBe(201);
		const id = json.data.review.id;
		expect(mockStore.managementReview.at(-1)?.databaseConfigId).toBe("cfg_a");
		expect((await patchReview(id, { action: "sign_off" })).status).toBe(409);
		expect((await patchReview(id, { issuesChanges: "New AI Act guidance from Ana Lima", improvementOpportunities: "Automate evidence" })).status).toBe(200);
		const added = await patchReview(id, { action: "add_action", category: "resources", description: "Fund a second auditor", owner: "CFO", dueDate: day(90) });
		expect(added.status).toBe(200);
		const actionId = mockStore.managementReviewAction.at(-1)!.id;
		expect((await patchReview(id, { action: "hold" })).status).toBe(200);
		expect((await patchReview(id, { action: "hold" })).status).toBe(409);

		const signed = await patchReview(id, { action: "sign_off" });
		expect(signed.status).toBe(200);
		expect(signed.json.data.review).toEqual(expect.objectContaining({ status: "signed_off", signedOffByUserId: "user_a", signedOffAt: expect.any(String) }));
		expect(mocked(generateInputPack)).toHaveBeenCalledWith("cfg_a", expect.objectContaining({ id }), expect.any(Date), expect.anything());
		expect(mockStore.managementReview.at(-1)?.inputPack).toEqual(mockPack);

		// Immutable now, except the actions' status.
		mocked(generateInputPack).mockClear();
		expect((await patchReview(id, { title: "Rewritten" })).status).toBe(409);
		expect((await patchReview(id, { action: "add_action", description: "Late addition", owner: "CEO", dueDate: day(30) })).status).toBe(409);
		expect((await patchReview(id, { action: "remove_action", actionId })).status).toBe(409);
		expect((await patchReview(id, { action: "update_action", actionId, description: "Changed decision" })).status).toBe(409);
		const progressed = await patchReview(id, { action: "update_action", actionId, status: "done" });
		expect(progressed.status).toBe(200);
		expect(mockStore.managementReviewAction.find((a) => a.id === actionId)).toEqual(expect.objectContaining({ status: "done", completedAt: expect.any(Date), description: "Fund a second auditor" }));

		// The kept pack is served, not a new one.
		const detail = await (await Review.GET(get(`/api/governance/management-reviews/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.review).toEqual(expect.objectContaining({ inputPackSnapshot: true, inputPack: mockPack }));
		expect(mocked(generateInputPack)).not.toHaveBeenCalled();
		expect(detail.data.nextSteps).toEqual([]);

		const text = JSON.stringify(auditEvents().map((e) => e.metadata));
		for (const typed of ["AI Act", "Ana Lima", "second auditor", "CFO", "Annual review", "Board chair"]) expect(text).not.toContain(typed);
		expect(auditEvents().map((e) => e.action)).toEqual(expect.arrayContaining(["management_reviews.create", "management_reviews.hold", "management_reviews.sign_off", "management_reviews.update_action"]));
	});

	it("is held only once its meeting day has come", async () => {
		const { json } = await createReview({ meetingDate: day(5) });
		expect((await patchReview(json.data.review.id, { action: "hold" })).status).toBe(409);
	});

	it("raises a finding from an action once, linked both ways", async () => {
		const { json } = await createReview();
		const id = json.data.review.id;
		await patchReview(id, { action: "add_action", description: "Retire the unapproved chatbot", owner: "IT", dueDate: day(30) });
		const actionId = mockStore.managementReviewAction.at(-1)!.id;
		const raised = await patchReview(id, { action: "raise_finding", actionId, severity: "high" });
		expect(raised.status).toBe(200);
		expect(raised.json.data.finding).toEqual(expect.objectContaining({ source: "management_review", sourceRecordId: id, title: "Retire the unapproved chatbot", owner: "IT", severity: "high", dueDate: day(30) }));
		expect(mockStore.managementReviewAction.find((a) => a.id === actionId)?.findingId).toBe(raised.json.data.finding.id);
		expect((await patchReview(id, { action: "raise_finding", actionId })).status).toBe(409);
		expect(mockStore.complianceFinding.length).toBe(1);
		expect((await patchReview(id, { action: "raise_finding", actionId: "cnosuchaction000000000001" })).status).toBe(404);
	});
});

describe("settings", () => {
	it("default to 12 months, change within 1 to 36, and say when the next review is due", async () => {
		const first = await (await Settings.GET(get("/api/governance/management-system/settings"))).json();
		expect(first.data.settings).toEqual(expect.objectContaining({ reviewIntervalMonths: 12, auditFrequencyMonths: 12, nextReviewDue: null, reviewOverdue: false }));
		expect((await Settings.PUT(send("PUT", "/api/governance/management-system/settings", "{"))).status).toBe(400);
		expect((await Settings.PUT(send("PUT", "/api/governance/management-system/settings", JSON.stringify({ reviewIntervalMonths: 0 })))).status).toBe(400);
		const saved = await Settings.PUT(send("PUT", "/api/governance/management-system/settings", JSON.stringify({ reviewIntervalMonths: 6, auditFrequencyMonths: 24 })));
		expect(saved.status).toBe(200);
		expect(mockStore.managementSystemSettings[0]).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", reviewIntervalMonths: 6, auditFrequencyMonths: 24 }));
		expect(auditEvents().at(-1)).toEqual(expect.objectContaining({ action: "management_system.settings.update" }));
	});
});
