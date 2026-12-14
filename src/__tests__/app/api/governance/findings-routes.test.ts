import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the findings API: who may read and change findings (compliance.read
 * to read, compliance.findings.manage to change; an Auditor reads only); that
 * every read and write is the caller's own database config, whatever the
 * request says; that malformed JSON, bad ids and unknown controls are refused;
 * that illegal steps are refused with 409 and closing waits for the
 * effectiveness review; that a suggestion cannot be raised twice; and that
 * every step reaches the audit log without the text people typed.
 */
type Row = Record<string, any>;

const mockStore: { findings: Row[]; events: Row[]; risks: Row[]; snapshots: Row[]; soa: Row[] } = { findings: [], events: [], risks: [], snapshots: [], soa: [] };
let mockSeq = 0;
const eq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "NOT") return !mockMatches(row, v);
		if (k === "OR") return (v as Row[]).some((w) => mockMatches(row, w));
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			if ("not" in v) return row[k] !== v.not;
			if ("has" in v) return (row[k] ?? []).includes(v.has);
			if ("lt" in v || "gte" in v || "lte" in v) {
				const t = row[k] instanceof Date ? row[k].getTime() : row[k];
				const n = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number));
				return (!("lt" in v) || t < n(v.lt)) && (!("gte" in v) || t >= n(v.gte)) && (!("lte" in v) || t <= n(v.lte));
			}
		}
		return eq(row[k], v);
	});
}
const mockDb = {
	complianceFinding: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.findings.filter((r) => mockMatches(r, where))),
		findFirst: jest.fn(async ({ where }: Row) => mockStore.findings.find((r) => mockMatches(r, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			const now = new Date();
			const row = {
				id: `cfinding${String(++mockSeq).padStart(17, "0")}`,
				containment: "",
				rootCause: "",
				actionPlan: "",
				actionDoneAt: null,
				effectivenessReviewAt: null,
				effectivenessBasis: null,
				effectivenessReason: "",
				acceptanceJustification: "",
				acceptanceApprover: "",
				closedAt: null,
				createdAt: now,
				updatedAt: now,
				...data,
			};
			mockStore.findings.push(row);
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = mockStore.findings.filter((r) => mockMatches(r, where));
			for (const r of rows) Object.assign(r, data, { updatedAt: new Date(r.updatedAt.getTime() + 1) });
			return { count: rows.length };
		}),
	},
	complianceFindingEvent: {
		create: jest.fn(async ({ data }: Row) => {
			const row = { id: `ev${++mockSeq}`, createdAt: new Date(), ...data };
			mockStore.events.push(row);
			return row;
		}),
		findMany: jest.fn(async ({ where }: Row) => mockStore.events.filter((r) => mockMatches(r, where))),
	},
	aiRisk: { findFirst: jest.fn(async ({ where }: Row) => mockStore.risks.find((r) => mockMatches(r, where)) ?? null) },
	controlStatusSnapshot: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.snapshots.filter((r) => mockMatches(r, where))),
		findFirst: jest.fn(async () => mockStore.snapshots[0] ?? null),
	},
	controlApplicability: { findMany: jest.fn(async ({ where }: Row) => mockStore.soa.filter((r) => mockMatches(r, where))) },
	user: {
		findMany: jest.fn(async ({ where }: Row) =>
			[{ id: "user_a", name: "Ana Admin", email: "ana@acme.test" }, { id: "user_c", name: null, email: "cy@acme.test" }].filter((u) => (where.id.in as string[]).includes(u.id))
		),
	},
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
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

import * as List from "@/app/api/governance/findings/route";
import * as One from "@/app/api/governance/findings/[id]/route";
import * as Suggestions from "@/app/api/governance/findings/suggestions/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";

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
const asPermissions = (permissions: string[] | null, extra: Record<string, unknown> = {}) =>
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...extra } : null
	);
const C1 = POLICY_PACKS.find((p) => p.framework === "iso_42001")!.controls[0].control_id;

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(`http://localhost${path}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: { id } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function raise(body: Record<string, unknown> = {}) {
	const response = await List.POST(send("POST", "/api/governance/findings", JSON.stringify({ title: "Agent approvals bypassed", dueDate: day(30), framework: "iso_42001", controlIds: [C1], ...body })));
	return { response, json: await response.json() };
}
const step = async (id: string, body: Record<string, unknown>) => {
	const response = await One.PATCH(send("PATCH", `/api/governance/findings/${id}`, JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
};

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.findings = [
		{
			id: "cotherorgfinding000000001",
			databaseConfigId: "cfg_b",
			source: "manual",
			framework: "iso_42001",
			controlIds: [C1],
			riskId: null,
			title: "Other environment's finding",
			description: "",
			severity: "high",
			owner: "Org B",
			dueDate: new Date("2026-01-01T00:00:00Z"),
			status: "open",
			containment: "",
			rootCause: "",
			actionPlan: "",
			actionDoneAt: null,
			effectivenessReviewAt: null,
			effectivenessBasis: null,
			effectivenessReason: "",
			acceptanceJustification: "",
			acceptanceApprover: "",
			suggestionKey: null,
			createdByUserId: "user_b",
			createdAt: new Date("2025-12-01T00:00:00Z"),
			updatedAt: new Date("2025-12-01T00:00:00Z"),
			closedAt: null,
		},
	];
	mockStore.events = [];
	mockStore.risks = [{ id: "riskA0000001", databaseConfigId: "cfg_a" }, { id: "riskB0000001", databaseConfigId: "cfg_b" }];
	mockStore.snapshots = [];
	mockStore.soa = [];
	asPermissions(role("compliance"));
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
});

describe("permissions", () => {
	it("are compliance.read to read and compliance.findings.manage to change, held by administrators and compliance officers", () => {
		for (const key of ["admin", "compliance"]) expect(role(key)).toContain("compliance.findings.manage");
		for (const key of ["member", "auditor"]) expect(SYSTEM_ROLES.find((r) => r.key === key)?.permissions ?? []).not.toContain("compliance.findings.manage");
		expect(AUDITOR_PERMISSIONS).toContain("compliance.read");
	});

	it("refuse a change to a role that may only read, and anyone signed out", async () => {
		asPermissions(["compliance.read"]);
		expect((await List.GET(get("/api/governance/findings"))).status).toBe(200);
		expect((await raise()).response.status).toBe(403);
		expect((await step("cotherorgfinding000000001", { action: "contain", containment: "x" })).status).toBe(403);
		asPermissions(null);
		expect((await List.GET(get("/api/governance/findings"))).status).toBe(401);
		expect(mockDb.complianceFinding.create).not.toHaveBeenCalled();
	});

	it("let an Auditor read the list and a finding, offer no forms, and refuse every change", async () => {
		asPermissions(AUDITOR_PERMISSIONS, { roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", ended: false } });
		const list = await List.GET(get("/api/governance/findings"));
		expect(list.status).toBe(200);
		expect((await list.json()).data.canManage).toBe(false);
		asPermissions(role("compliance"));
		const { json } = await raise();
		asPermissions(AUDITOR_PERMISSIONS, { roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", ended: false } });
		const one = await One.GET(get(`/api/governance/findings/${json.data.finding.id}`), routeContext(ctx(json.data.finding.id)));
		expect(one.status).toBe(200);
		const auditorView = (await one.json()).data;
		expect(auditorView.canManage).toBe(false);
		// SHIELD: an Auditor is shown no one's name: the screen says "a member of the organisation".
		expect(auditorView.names).toEqual({});
		expect(mockDb.user.findMany).not.toHaveBeenCalled();
		expect((await raise()).response.status).toBe(403);
		expect((await step(json.data.finding.id, { action: "contain", containment: "x" })).status).toBe(403);
	});
});

describe("GET /api/governance/findings/<id> names", () => {
	it("names each step's actor by name, else email, and never another id", async () => {
		asPermissions(role("compliance"));
		const { json } = await raise();
		const one = await One.GET(get(`/api/governance/findings/${json.data.finding.id}`), routeContext(ctx(json.data.finding.id)));
		const data = (await one.json()).data;
		expect(data.finding.events.map((e: Row) => e.actorUserId)).toContain("user_a");
		expect(data.names).toEqual({ user_a: "Ana Admin" });
	});
});

describe("GET /api/governance/findings", () => {
	it("lists the caller's own environment only, whatever the request names, with counts", async () => {
		await raise();
		const response = await List.GET(get("/api/governance/findings?databaseConfigId=cfg_b"));
		const { data } = await response.json();
		expect(data.findings.map((f: Row) => f.title)).toEqual(["Agent approvals bypassed"]);
		expect(data.summary).toEqual(expect.objectContaining({ total: 1, open: 1, overdue: 0 }));
		expect(data.canManage).toBe(true);
		expect(mockDb.complianceFinding.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a" });
	});

	it("filters, and refuses filters it does not know", async () => {
		await raise({ severity: "low" });
		await raise({ severity: "critical", title: "Second" });
		const { data } = await (await List.GET(get("/api/governance/findings?severity=critical"))).json();
		expect(data.findings.map((f: Row) => f.title)).toEqual(["Second"]);
		expect(data.summary.total).toBe(2);
		expect((await List.GET(get("/api/governance/findings?status=bogus"))).status).toBe(400);
	});
});

describe("POST /api/governance/findings", () => {
	it("refuses malformed JSON and invalid fields with 400", async () => {
		expect((await List.POST(send("POST", "/api/governance/findings", "{not json"))).status).toBe(400);
		expect((await raise({ title: "" })).response.status).toBe(400);
		expect((await raise({ controlIds: ["A.99.99"] })).response.status).toBe(400);
		expect((await raise({ dueDate: "yesterday" })).response.status).toBe(400);
		expect(mockDb.complianceFinding.create).not.toHaveBeenCalled();
	});

	it("raises a finding in the caller's own environment, ignoring a config id in the body, and records who raised it", async () => {
		const { response, json } = await raise({ databaseConfigId: "cfg_b", owner: "Ana Lima", description: "Seen in the audit log" });
		expect(response.status).toBe(201);
		expect(json.data.finding).toEqual(expect.objectContaining({ status: "open", severity: "medium", controlIds: [C1] }));
		expect(mockStore.findings.at(-1)).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", createdByUserId: "user_a" }));
		expect(mockStore.events).toEqual([expect.objectContaining({ action: "create", toStatus: "open", actorUserId: "user_a", databaseConfigId: "cfg_a" })]);
		const [event] = auditEvents();
		expect(event).toEqual(expect.objectContaining({ action: "findings.create", targetType: "compliance_finding" }));
		// Never the free text: the title, description and owner may name a person.
		expect(JSON.stringify(event.metadata)).not.toMatch(/Ana Lima|approvals bypassed|audit log/);
	});

	it("links a risk only from the caller's own register", async () => {
		expect((await raise({ riskId: "riskB0000001" })).response.status).toBe(400);
		expect((await raise({ riskId: "riskA0000001" })).response.status).toBe(201);
	});

	it("refuses to raise a suggestion again while a finding covers its control", async () => {
		const first = await raise({ source: "control_gap", suggestionKey: `control_gap:iso_42001:${C1}` });
		expect(first.response.status).toBe(201);
		const again = await raise({ source: "control_gap", suggestionKey: `control_gap:iso_42001:${C1}` });
		expect(again.response.status).toBe(409);
		// A finding raised by hand about the same control is a separate matter.
		expect((await raise({ source: "internal_audit" })).response.status).toBe(201);
	});
});

describe("PATCH /api/governance/findings/<id>", () => {
	it("refuses a bad id, malformed JSON, and another environment's finding", async () => {
		expect((await step("../x", { action: "contain", containment: "x" })).status).toBe(400);
		const bad = await One.PATCH(send("PATCH", "/api/governance/findings/cotherorgfinding000000001", "{"), routeContext(ctx("cotherorgfinding000000001")));
		expect(bad.status).toBe(400);
		expect((await step("cotherorgfinding000000001", { action: "contain", containment: "Paused" })).status).toBe(404);
		expect((await One.GET(get("/api/governance/findings/cotherorgfinding000000001"), routeContext(ctx("cotherorgfinding000000001")))).status).toBe(404);
		expect(mockStore.findings[0].status).toBe("open");
	});

	it("walks the workflow, refusing illegal steps with 409, and keeps who took each step", async () => {
		const { json } = await raise({ owner: "Platform team" });
		const id = json.data.finding.id;
		expect((await step(id, { action: "close" })).status).toBe(409);
		expect((await step(id, { action: "record_root_cause", rootCause: "x" })).status).toBe(409);
		expect((await step(id, { action: "contain" })).status).toBe(400);
		expect((await step(id, { action: "contain", containment: "Paused the agent" })).status).toBe(200);
		expect((await step(id, { action: "record_root_cause", rootCause: "No second approver" })).status).toBe(200);
		expect((await step(id, { action: "plan_action", actionPlan: "Add a second approver" })).status).toBe(200);
		const done = await step(id, { action: "complete_action", reviewDays: 30 });
		expect(done.json.data.finding.status).toBe("action_done");
		expect(done.json.data.finding.effectivenessReviewAt).toBeTruthy();
		// The review date has not passed: the history cannot settle it, and nothing closes.
		expect((await step(id, { action: "verify_effectiveness", basis: "history" })).status).toBe(409);
		expect((await step(id, { action: "close" })).status).toBe(409);

		const detail = await (await One.GET(get(`/api/governance/findings/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.finding.effectiveness).toEqual(expect.objectContaining({ due: false, blocked: "not_due" }));
		expect(detail.data.nextActions).toEqual(["verify_effectiveness"]);
		expect(detail.data.finding.events.map((e: Row) => [e.action, e.fromStatus, e.toStatus, e.actorUserId])).toEqual([
			["create", null, "open", "user_a"],
			["contain", "open", "contained", "user_a"],
			["record_root_cause", "contained", "root_cause_recorded", "user_a"],
			["plan_action", "root_cause_recorded", "action_planned", "user_a"],
			["complete_action", "action_planned", "action_done", "user_a"],
		]);

		expect((await step(id, { action: "verify_effectiveness", basis: "manual", effective: true, reason: "Reviewed a month of approvals" })).status).toBe(200);
		const closed = await step(id, { action: "close" });
		expect(closed.json.data.finding.status).toBe("closed");
		expect((await step(id, { owner: "Someone else" })).status).toBe(409);

		const actions = auditEvents().map((e) => e.action);
		expect(actions).toEqual(expect.arrayContaining(["findings.contain", "findings.record_root_cause", "findings.plan_action", "findings.complete_action", "findings.verify_effectiveness", "findings.close"]));
		const text = JSON.stringify(auditEvents().map((e) => e.metadata));
		for (const typed of ["Paused the agent", "No second approver", "Add a second approver", "Reviewed a month", "Platform team"]) expect(text).not.toContain(typed);
	});

	it("verifies from the control history once the review date has passed and every linked control was met", async () => {
		const { json } = await raise({ owner: "Platform team" });
		const id = json.data.finding.id;
		const row = mockStore.findings.find((f) => f.id === id)!;
		// The action was done 40 days ago, with a 30-day review.
		const doneAt = new Date(Date.now() - 40 * 86_400_000);
		const reviewAt = new Date(Date.UTC(doneAt.getUTCFullYear(), doneAt.getUTCMonth(), doneAt.getUTCDate()) + 31 * 86_400_000);
		Object.assign(row, { status: "action_done", actionDoneAt: doneAt, effectivenessReviewAt: reviewAt });
		const days: Date[] = [];
		for (let t = Date.UTC(doneAt.getUTCFullYear(), doneAt.getUTCMonth(), doneAt.getUTCDate()) + 86_400_000; t < reviewAt.getTime(); t += 86_400_000) days.push(new Date(t));
		mockStore.snapshots = days.map((d, i) => ({ databaseConfigId: "cfg_a", framework: "iso_42001", controlId: C1, day: d, status: i === 3 ? "gap" : "met", checksMet: 1, checksGap: 0, checksNoEvidence: 0, checksNotApplicable: 0, reasons: [] }));
		expect((await step(id, { action: "verify_effectiveness", basis: "history" })).status).toBe(409);
		mockStore.snapshots[3].status = "met";
		const verified = await step(id, { action: "verify_effectiveness", basis: "history" });
		expect(verified.status).toBe(200);
		expect(verified.json.data.finding).toEqual(expect.objectContaining({ status: "effectiveness_verified", effectivenessBasis: "history" }));
		expect(mockStore.events.at(-1)).toEqual(expect.objectContaining({ action: "verify_effectiveness", basis: "history" }));
	});

	it("refuses a step that lost a race with another", async () => {
		const { json } = await raise();
		const id = json.data.finding.id;
		mockDb.complianceFinding.updateMany.mockResolvedValueOnce({ count: 0 });
		expect((await step(id, { action: "contain", containment: "Paused" })).status).toBe(409);
	});
});

describe("GET /api/governance/findings/suggestions", () => {
	it("suggests a control at a gap yesterday, and stops once a finding covers it", async () => {
		const yesterday = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) - 86_400_000);
		mockStore.snapshots = [{ databaseConfigId: "cfg_a", framework: "iso_42001", controlId: C1, day: yesterday, status: "gap", checksMet: 0, checksGap: 1, checksNoEvidence: 0, checksNotApplicable: 0, reasons: ["audit.active"] }];
		const first = await (await Suggestions.GET(get("/api/governance/findings/suggestions?framework=iso_42001"))).json();
		const suggestion = first.data.suggestions.find((s: Row) => s.controlId === C1);
		expect(suggestion).toEqual(expect.objectContaining({ source: "control_gap" }));
		// Suggested, not created.
		expect(mockDb.complianceFinding.create).not.toHaveBeenCalled();
		expect((await raise(suggestion.prefill)).response.status).toBe(201);
		const second = await (await Suggestions.GET(get("/api/governance/findings/suggestions?framework=iso_42001"))).json();
		expect(second.data.suggestions.find((s: Row) => s.controlId === C1)).toBeUndefined();
		expect((await Suggestions.GET(get("/api/governance/findings/suggestions?framework=bogus"))).status).toBe(400);
	});
});
