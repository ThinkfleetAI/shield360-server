import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the impact assessments API: who may read and change assessments
 * (compliance.read to read, compliance.impact.manage to change; an Auditor
 * reads only); that every read and write is the caller's own database config,
 * whatever the request says; that malformed JSON, bad ids and invalid
 * sections are refused; the workflow, with the author unable to approve their
 * own assessment; versioning, with a later approval superseding the earlier
 * one; what approving changes elsewhere (the inventory's risk rating, risks
 * for high residual harms); the PDF and HTML export; and that every step
 * reaches the audit log without the text people typed.
 */
type Row = Record<string, any>;

const mockStore: { assessments: Row[]; events: Row[]; records: Row[] } = { assessments: [], events: [], records: [] };
let mockSeq = 0;
const eq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "NOT") return !mockMatches(row, v);
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			if ("has" in v) return (row[k] ?? []).includes(v.has);
			if ("lt" in v) return row[k] instanceof Date && row[k].getTime() < (v.lt as Date).getTime();
		}
		return eq(row[k], v);
	});
}
const order = (rows: Row[], orderBy: Row | Row[] | undefined) => {
	const keys = (Array.isArray(orderBy) ? orderBy : orderBy ? [orderBy] : []).flatMap((o) => Object.entries(o));
	return [...rows].sort((a, b) => {
		for (const [k, dir] of keys) {
			const x = a[k] instanceof Date ? a[k].getTime() : a[k];
			const y = b[k] instanceof Date ? b[k].getTime() : b[k];
			if (x === y) continue;
			return (x < y ? -1 : 1) * (dir === "desc" ? -1 : 1);
		}
		return 0;
	});
};
const mockDb = {
	impactAssessment: {
		findMany: jest.fn(async ({ where, orderBy, take }: Row) => order(mockStore.assessments.filter((r) => mockMatches(r, where)), orderBy).slice(0, take ?? 10_000)),
		findFirst: jest.fn(async ({ where }: Row) => mockStore.assessments.find((r) => mockMatches(r, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			if (mockStore.assessments.some((r) => r.databaseConfigId === data.databaseConfigId && r.assetKey === data.assetKey && r.version === data.version)) throw Object.assign(new Error("unique"), { code: "P2002" });
			const now = new Date();
			const row = {
				id: `cimpact${String(++mockSeq).padStart(18, "0")}`,
				factsFrozenAt: null,
				submittedByUserId: null,
				submittedAt: null,
				approvedByUserId: null,
				approvedAt: null,
				nextReviewDate: null,
				supersededAt: null,
				supersededById: null,
				riskIds: [],
				createdAt: now,
				updatedAt: now,
				...data,
			};
			mockStore.assessments.push(row);
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = mockStore.assessments.filter((r) => mockMatches(r, where));
			for (const r of rows) Object.assign(r, data, { updatedAt: new Date(r.updatedAt.getTime() + 1) });
			return { count: rows.length };
		}),
	},
	impactAssessmentEvent: {
		create: jest.fn(async ({ data }: Row) => {
			const row = { id: `ev${++mockSeq}`, createdAt: new Date(Date.now() + mockSeq), ...data };
			mockStore.events.push(row);
			return row;
		}),
		findMany: jest.fn(async ({ where }: Row) => mockStore.events.filter((r) => mockMatches(r, where))),
	},
	aiInventoryRecord: { findUnique: jest.fn(async ({ where }: Row) => mockStore.records.find((r) => r.databaseConfigId === where.databaseConfigId_assetKey.databaseConfigId && r.assetKey === where.databaseConfigId_assetKey.assetKey) ?? null) },
	databaseConfig: { findUnique: jest.fn(async () => ({ environment: "production", project: { name: "Acme" } })) },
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
// The pre-fill reads every source; its own tests cover them (impact/facts.test.ts). Here it returns what it was told.
const mockReadFacts = jest.fn();
// SHIELD: the risks and findings linked to the asset now, beside the frozen facts.
const mockLinkedNow = jest.fn(async () => ({ risks: [{ id: "risk1", category: "compliance", level: "medium", status: "treating" }], findings: [{ id: "finding1", severity: "medium", status: "contained" }] }));
jest.mock("@/lib/platform/governance/impact/sources", () => ({ readFacts: (...a: unknown[]) => mockReadFacts(...a), liveReaders: { risks: (...a: unknown[]) => (mockLinkedNow as (...x: unknown[]) => unknown)(...a) } }));
const mockGetInventory = jest.fn();
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: (...a: unknown[]) => mockGetInventory(...a) }));
const mockSaveRecord = jest.fn();
jest.mock("@/lib/platform/governance/inventory/records", () => ({ ...jest.requireActual("@/lib/platform/governance/inventory/records"), saveRecord: (...a: unknown[]) => mockSaveRecord(...a) }));
const mockCreateRisk = jest.fn();
jest.mock("@/lib/platform/governance/risk/records", () => ({ createRisk: (...a: unknown[]) => mockCreateRisk(...a) }));

import * as List from "@/app/api/governance/impact-assessments/route";
import * as One from "@/app/api/governance/impact-assessments/[id]/route";
import * as Export from "@/app/api/governance/impact-assessments/[id]/export/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { isReadAccessKey } from "@/lib/licensing/enforcement";
import { buildFacts } from "@/lib/platform/governance/impact/facts";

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
	async text() {
		return typeof this.body === "string" ? this.body : Buffer.isBuffer(this.body) ? this.body.toString("latin1") : JSON.stringify(this.body);
	}
}
(globalThis as any).Response = FullResponse;

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (userId: string, permissions: string[] | null, extra: Record<string, unknown> = {}) => {
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...extra } : null);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId, databaseConfigId: "cfg_a" }]);
};
const AUDITOR = () => as("user_aud", AUDITOR_PERMISSIONS, { roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", ended: false } });

const KEY = "otel:support0001";
const ASSET = {
	key: KEY,
	type: "application",
	name: "support-assistant",
	vendor: "openai",
	active: true,
	firstSeen: "2026-09-01T00:00:00.000Z",
	lastSeen: "2026-10-10T00:00:00.000Z",
	usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 900, calls: 0 },
	people: ["ana", "ben", "cleo"],
	machines: [],
	reportedUsers: 3,
	evidence: [{ source: "traces", name: "support-assistant", count: 900, unit: "requests", first: null, last: null }],
	approval: "approved",
	approvalReason: "inside",
	outside: [],
	status: "approved",
	decisionExpired: false,
	record: null,
	findings: {},
	related: [],
};

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(`http://localhost${path}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: { id } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

async function start(body: Record<string, unknown> = {}) {
	const response = await List.POST(send("POST", "/api/governance/impact-assessments", JSON.stringify({ assetKey: KEY, ...body })));
	return { status: response.status, json: await response.json() };
}
const patch = async (id: string, body: Record<string, unknown> | string) => {
	const response = await One.PATCH(send("PATCH", `/api/governance/impact-assessments/${id}`, typeof body === "string" ? body : JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
};
const COMPLETE = {
	action: "update",
	purpose: "Drafts replies to support tickets",
	context: "Ana Lima reviews every reply",
	affectedGroups: ["customers", "employees"],
	harms: [
		{ category: "privacy", likelihood: 3, severity: 4, residual: "high", notes: "Ask Ana about the export" },
		{ category: "misinformation", likelihood: 2, severity: 3, residual: "low" },
	],
	mitigations: [
		{ kind: "guard", ref: "sensitive_data" },
		{ kind: "control", ref: "iso_42001/A.9.2" },
	],
	residualRisk: "medium",
	oversight: "human_in_the_loop",
	societalImpact: "limited",
	decision: "proceed_with_conditions",
	decisionNotes: "Mask attachments first",
};

/** Started by user_a, filled in and submitted; returns its id. */
async function submitted() {
	as("user_a", role("compliance"));
	const { json } = await start();
	const id = json.data.assessment.id;
	expect((await patch(id, COMPLETE)).status).toBe(200);
	expect((await patch(id, { action: "submit" })).status).toBe(200);
	return id;
}

beforeEach(() => {
	jest.clearAllMocks();
	mockSeq = 0;
	mockStore.assessments = [
		{
			id: "cotherenvassessment00001",
			databaseConfigId: "cfg_b",
			assetKey: KEY,
			assetName: "other",
			assetType: "application",
			version: 1,
			status: "draft",
			periodDays: 30,
			facts: null,
			factsAt: null,
			factsFrozenAt: null,
			purpose: "Org B's text",
			context: "",
			affectedGroups: [],
			affectedNotes: "",
			harms: [],
			mitigations: [],
			mitigationNotes: "",
			residualRisk: null,
			residualNotes: "",
			oversight: null,
			oversightNotes: "",
			societalImpact: null,
			societalNotes: "",
			decision: null,
			decisionNotes: "",
			createdByUserId: "user_b",
			submittedByUserId: null,
			submittedAt: null,
			approvedByUserId: null,
			approvedAt: null,
			nextReviewDate: null,
			supersededAt: null,
			supersededById: null,
			riskIds: [],
			createdAt: new Date("2026-01-01T00:00:00Z"),
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		},
	];
	mockStore.events = [];
	mockStore.records = [];
	mockReadFacts.mockImplementation(async (_tenant: string, assetKey: string, periodDays: number, now: Date) =>
		buildFacts({ key: assetKey, periodDays, now, assets: assetKey === KEY ? [ASSET as never] : [], departments: new Map([["ana", "Support"], ["ben", "Support"], ["cleo", "Support"]]), guard: { outcomes: [], kinds: [] }, injection: [], access: "not_applicable", evaluations: [], risks: [], findings: [] })
	);
	mockGetInventory.mockResolvedValue({ assets: [ASSET] });
	mockSaveRecord.mockImplementation(async () => [null, { before: { riskRating: "low" }, after: { riskRating: "medium" }, changed: ["riskRating"] }]);
	mockCreateRisk.mockImplementation(async () => ({ id: `risk${++mockSeq}` }));
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as("user_a", role("compliance"));
});

describe("permissions", () => {
	it("are compliance.read to read and compliance.impact.manage to change, held by administrators and compliance officers, and a change key the read-only demo refuses", () => {
		for (const key of ["admin", "compliance"]) expect(role(key)).toContain("compliance.impact.manage");
		for (const key of ["member", "analyst", "auditor"]) expect(SYSTEM_ROLES.find((r) => r.key === key)?.permissions ?? []).not.toContain("compliance.impact.manage");
		expect(AUDITOR_PERMISSIONS).toContain("compliance.read");
		expect(AUDITOR_PERMISSIONS).not.toContain("compliance.impact.manage");
		// Not a read key: the permission wrapper refuses it in the read-only demo (demo-read-only-coverage.test.ts).
		expect(isReadAccessKey("compliance.impact.manage")).toBe(false);
	});

	it("refuse a change to a role that may only read, and anyone signed out", async () => {
		as("user_r", ["compliance.read"]);
		expect((await List.GET(get("/api/governance/impact-assessments"))).status).toBe(200);
		expect((await start()).status).toBe(403);
		expect((await patch("cotherenvassessment00001", { action: "submit" })).status).toBe(403);
		as("user_r", null);
		expect((await List.GET(get("/api/governance/impact-assessments"))).status).toBe(401);
		expect(mockDb.impactAssessment.create).not.toHaveBeenCalled();
	});

	it("let an Auditor read the list, an assessment and its export, offer no forms, and refuse every change", async () => {
		const id = await submitted();
		AUDITOR();
		const list = await List.GET(get("/api/governance/impact-assessments"));
		expect(list.status).toBe(200);
		expect((await list.json()).data.canManage).toBe(false);
		const one = await One.GET(get(`/api/governance/impact-assessments/${id}`), routeContext(ctx(id)));
		expect(one.status).toBe(200);
		const oneData = (await one.json()).data;
		expect(oneData).toEqual(expect.objectContaining({ canManage: false, canApprove: false }));
		// SHIELD: an Auditor is shown no names; the asset's live links come with the version.
		expect(oneData.names).toEqual({});
		expect(oneData.linkedNow).toEqual(expect.objectContaining({ findings: [expect.objectContaining({ id: "finding1" })] }));
		expect((await Export.GET(get(`/api/governance/impact-assessments/${id}/export?format=html`), routeContext(ctx(id)))).status).toBe(200);
		expect((await start()).status).toBe(403);
		expect((await patch(id, { action: "approve", nextReviewDate: day(300) })).status).toBe(403);
	});
});

describe("GET /api/governance/impact-assessments", () => {
	it("lists the caller's own environment: every in-scope asset, assessed or not, with counts", async () => {
		const response = await List.GET(get("/api/governance/impact-assessments?databaseConfigId=cfg_b"));
		const { data } = await response.json();
		expect(data.assets).toEqual([expect.objectContaining({ assetKey: KEY, inScope: true, current: null, open: null, latestStatus: null })]);
		expect(data.summary).toEqual(expect.objectContaining({ inScope: 1, missing: 1, assessed: 0 }));
		expect(data.canManage).toBe(true);
		expect(mockDb.impactAssessment.findMany.mock.calls[0][0].where).toEqual({ databaseConfigId: "cfg_a" });
	});

	it("still lists the assessments when the inventory cannot be read, and says scope is unknown", async () => {
		await submitted();
		mockGetInventory.mockRejectedValue(new Error("down"));
		const { data } = await (await List.GET(get("/api/governance/impact-assessments"))).json();
		expect(data.scopeUnavailable).toBe(true);
		expect(data.assets).toEqual([expect.objectContaining({ assetKey: KEY, inScope: false, open: expect.objectContaining({ status: "in_review" }) })]);
	});

	it("narrows to one asset, and refuses a malformed asset key", async () => {
		const { data } = await (await List.GET(get(`/api/governance/impact-assessments?asset=${encodeURIComponent("tool:other")}`))).json();
		expect(data.assets).toEqual([]);
		expect((await List.GET(get("/api/governance/impact-assessments?asset=nope"))).status).toBe(400);
	});
});

describe("POST /api/governance/impact-assessments", () => {
	it("refuses malformed JSON, a bad key, a bad period and an asset the inventory does not know", async () => {
		expect((await List.POST(send("POST", "/api/governance/impact-assessments", "{not json"))).status).toBe(400);
		expect((await start({ assetKey: "nope" })).status).toBe(400);
		expect((await start({ periodDays: 45 })).status).toBe(400);
		expect((await start({ assetKey: "tool:unknown" })).status).toBe(404);
		expect(mockDb.impactAssessment.create).not.toHaveBeenCalled();
	});

	it("starts version 1 in the caller's own environment, pre-filled, ignoring a config id in the body, and audits it without text", async () => {
		const { status, json } = await start({ databaseConfigId: "cfg_b", periodDays: 90 });
		expect(status).toBe(201);
		const a = json.data.assessment;
		expect(a).toEqual(expect.objectContaining({ version: 1, status: "draft", assetKey: KEY, assetName: "support-assistant", periodDays: 90 }));
		expect(mockStore.assessments.find((r) => r.id === a.id)?.databaseConfigId).toBe("cfg_a");
		expect(mockReadFacts).toHaveBeenCalledWith("cfg_a", KEY, 90, expect.any(Date));
		const usage = a.facts.facts.find((f: Row) => f.id === "usage");
		expect(usage.data.usersByTeam).toEqual([{ team: "Support", users: 3 }]);
		expect(JSON.stringify(a.facts)).not.toMatch(/"ana"|"ben"|"cleo"/);
		const [event] = auditEvents();
		expect(event).toEqual(expect.objectContaining({ action: "impact_assessments.create", targetType: "impact_assessment", targetId: a.id }));
		expect(event.metadata).toEqual(expect.objectContaining({ tenantId: "cfg_a", assetKey: KEY, version: 1, periodDays: 90 }));
	});

	it("refuses a second version while one is being worked on", async () => {
		expect((await start()).status).toBe(201);
		const again = await start();
		expect(again.status).toBe(409);
	});
});

describe("PATCH /api/governance/impact-assessments/<id>", () => {
	it("refuses a bad id, malformed JSON, an unknown action and another environment's assessment", async () => {
		expect((await patch("not-an-id", { action: "submit" })).status).toBe(400);
		const { json } = await start();
		const id = json.data.assessment.id;
		expect((await patch(id, "{nope")).status).toBe(400);
		expect((await patch(id, { action: "delete" })).status).toBe(400);
		expect((await patch("cotherenvassessment00001", { action: "update", purpose: "x" })).status).toBe(404);
		expect(mockStore.assessments[0].purpose).toBe("Org B's text");
	});

	it("validates the sections: choices from their lists, harms rated 1 to 5 once each, capped text, known controls", async () => {
		const id = (await start()).json.data.assessment.id;
		expect((await patch(id, { action: "update", harms: [{ category: "astrology", likelihood: 1, severity: 1, residual: "low" }] })).status).toBe(400);
		expect((await patch(id, { action: "update", harms: [{ category: "privacy", likelihood: 6, severity: 1, residual: "low" }] })).status).toBe(400);
		expect((await patch(id, { action: "update", harms: [{ category: "privacy", likelihood: 1, severity: 1, residual: "low" }, { category: "privacy", likelihood: 2, severity: 2, residual: "low" }] })).status).toBe(400);
		expect((await patch(id, { action: "update", oversight: "robots" })).status).toBe(400);
		expect((await patch(id, { action: "update", purpose: "x".repeat(2001) })).status).toBe(400);
		expect((await patch(id, { action: "update", mitigations: [{ kind: "control", ref: "iso_42001/A.99" }] })).status).toBe(400);
		expect((await patch(id, { action: "update", affectedGroups: ["martians"] })).status).toBe(400);
		expect((await patch(id, { action: "update" })).status).toBe(400);
	});

	it("runs the workflow: refuses an incomplete submission, and the author or submitter cannot approve", async () => {
		const id = (await start()).json.data.assessment.id;
		const incomplete = await patch(id, { action: "submit" });
		expect(incomplete.status).toBe(400);
		expect(incomplete.json.err).toMatch(/Intended purpose/);
		const saved = await patch(id, COMPLETE);
		expect(saved.json.data.changed).toEqual(expect.arrayContaining(["purpose", "harms", "residualRisk", "decision"]));
		expect((await patch(id, { action: "approve", nextReviewDate: day(200) })).status).toBe(409);
		expect((await patch(id, { action: "submit" })).json.data.assessment.status).toBe("in_review");
		// Locked while in review.
		expect((await patch(id, { action: "update", purpose: "changed" })).status).toBe(409);

		const own = await patch(id, { action: "approve", nextReviewDate: day(200) });
		expect(own.status).toBe(403);
		expect(auditEvents().find((e) => e.action === "impact_assessments.approve")?.metadata).toEqual(expect.objectContaining({ outcome: "refused", reason: "self_approval" }));
		const detail = await (await One.GET(get(`/api/governance/impact-assessments/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.canApprove).toBe(false);

		// Returned to draft and submitted by someone else: neither the author nor the submitter may approve.
		as("user_b", role("compliance"));
		expect((await patch(id, { action: "return" })).json.data.assessment.status).toBe("draft");
		expect((await patch(id, { action: "submit" })).status).toBe(200);
		expect((await patch(id, { action: "approve", nextReviewDate: day(200) })).status).toBe(403);
		as("user_a", role("compliance"));
		expect((await patch(id, { action: "approve", nextReviewDate: day(200) })).status).toBe(403);
		as("user_c", role("admin"));
		expect((await patch(id, { action: "approve", nextReviewDate: "2020-01-01" })).status).toBe(400);
		expect((await patch(id, { action: "approve", nextReviewDate: day(200) })).status).toBe(200);
	});

	it("approving records the residual risk in the inventory, opens a risk for each high residual harm, freezes the facts, and audits it without text", async () => {
		const id = await submitted();
		as("user_c", role("compliance"));
		const { status, json } = await patch(id, { action: "approve", nextReviewDate: day(365), createRisks: true });
		expect(status).toBe(200);
		const a = json.data.assessment;
		expect(a).toEqual(expect.objectContaining({ status: "approved", approvedByUserId: "user_c", nextReviewDate: day(365), overdue: false }));
		expect(a.factsFrozenAt).not.toBeNull();
		expect(mockSaveRecord).toHaveBeenCalledWith("cfg_a", KEY, expect.objectContaining({ riskRating: "medium", riskRationale: expect.stringMatching(/impact assessment v1/), reviewedAt: expect.any(Date) }), "user_c", expect.any(Date));
		expect(mockCreateRisk).toHaveBeenCalledTimes(1);
		expect(mockCreateRisk.mock.calls[0][1]).toEqual(expect.objectContaining({ category: "data_leakage", likelihood: 3, impact: 4, assetKeys: [KEY], status: "open" }));
		expect(a.riskIds).toHaveLength(1);
		expect(json.data.effects).toEqual(expect.objectContaining({ failed: [], superseded: [] }));
		const approve = auditEvents().find((e) => e.action === "impact_assessments.approve")!;
		expect(approve.metadata).toEqual(expect.objectContaining({ status: "approved", previousStatus: "in_review", residualRisk: "medium", inventoryRiskRating: "medium", previousInventoryRiskRating: "low" }));
		expect(auditEvents().find((e) => e.action === "inventory.asset.update")?.metadata).toEqual(expect.objectContaining({ via: "impact_assessment", riskRating: "medium" }));
		const text = JSON.stringify(auditEvents());
		expect(text).not.toContain("Ana");
		expect(text).not.toContain("Drafts replies");
		// Approved is final: no further change.
		expect((await patch(id, { action: "update", purpose: "x" })).status).toBe(409);
		expect((await patch(id, { action: "refresh_facts" })).status).toBe(409);
	});

	it("still approves when the inventory cannot be updated, and says what failed", async () => {
		const id = await submitted();
		mockSaveRecord.mockRejectedValue(new Error("db down"));
		as("user_c", role("compliance"));
		const { status, json } = await patch(id, { action: "approve", nextReviewDate: day(100) });
		expect(status).toBe(200);
		expect(json.data.assessment.status).toBe("approved");
		expect(json.data.effects.failed).toEqual(["inventory"]);
		expect(mockCreateRisk).not.toHaveBeenCalled();
	});

	it("refreshes a draft's facts over a new period", async () => {
		const id = (await start()).json.data.assessment.id;
		const { json } = await patch(id, { action: "refresh_facts", periodDays: 7 });
		expect(json.data.changed).toEqual(["facts", "periodDays"]);
		expect(json.data.assessment.facts.period.days).toBe(7);
		expect((await patch(id, { action: "refresh_facts", periodDays: 12 })).status).toBe(400);
	});
});

describe("versions", () => {
	it("a new version starts from the last one's judgements with fresh facts, and approving it supersedes the old one; every version is kept", async () => {
		const v1 = await submitted();
		as("user_c", role("compliance"));
		await patch(v1, { action: "approve", nextReviewDate: day(30) });

		as("user_a", role("compliance"));
		const { status, json } = await start();
		expect(status).toBe(201);
		const v2 = json.data.assessment;
		expect(v2).toEqual(expect.objectContaining({ version: 2, status: "draft", purpose: COMPLETE.purpose, residualRisk: "medium" }));
		expect(v2.harms).toHaveLength(2);
		expect(mockStore.events.find((e) => e.assessmentId === v2.id && e.action === "create")?.changed).toEqual(["carriedFrom"]);

		// While v2 is worked on, v1 stays the current approved one.
		let list = (await (await List.GET(get("/api/governance/impact-assessments"))).json()).data;
		expect(list.assets[0]).toEqual(expect.objectContaining({ current: expect.objectContaining({ id: v1, version: 1 }), open: expect.objectContaining({ id: v2.id, status: "draft" }), versions: 2 }));

		await patch(v2.id, { action: "submit" });
		as("user_c", role("compliance"));
		const approved = await patch(v2.id, { action: "approve", nextReviewDate: day(365) });
		expect(approved.json.data.effects.superseded).toEqual([v1]);
		const old = await (await One.GET(get(`/api/governance/impact-assessments/${v1}`), routeContext(ctx(v1)))).json();
		expect(old.data.assessment).toEqual(expect.objectContaining({ status: "superseded", supersededById: v2.id }));
		expect(old.data.assessment.events.map((e: Row) => e.action)).toEqual(["create", "update", "submit", "approve", "supersede"]);
		expect(old.data.assessment.versions.map((v: Row) => [v.version, v.status])).toEqual([
			[2, "approved"],
			[1, "superseded"],
		]);
		list = (await (await List.GET(get("/api/governance/impact-assessments"))).json()).data;
		expect(list.assets[0]).toEqual(expect.objectContaining({ current: expect.objectContaining({ id: v2.id, version: 2 }), open: null }));
		expect(list.summary).toEqual(expect.objectContaining({ inScope: 1, assessed: 1, missing: 0 }));
	});
});

describe("GET /api/governance/impact-assessments/<id>/export", () => {
	it("downloads one assessment as a PDF or one HTML page with its facts and judgements, recorded as data access", async () => {
		const id = await submitted();
		const pdf = await Export.GET(get(`/api/governance/impact-assessments/${id}/export?format=pdf`), routeContext(ctx(id)));
		expect(pdf.status).toBe(200);
		expect(pdf.headers.get("Content-Type")).toBe("application/pdf");
		expect(pdf.headers.get("Content-Disposition")).toMatch(/shield360-impact-assessment_support-assistant_v1_\d{4}-\d{2}-\d{2}\.pdf/);
		expect((await (pdf as unknown as FullResponse).text()).slice(0, 5)).toBe("%PDF-");
		const html = await Export.GET(get(`/api/governance/impact-assessments/${id}/export?format=html`), routeContext(ctx(id)));
		const page = await (html as unknown as FullResponse).text();
		expect(page).toContain("AI impact assessment: support-assistant (v1)");
		expect(page).toContain("What Shield360 observed");
		expect(page).toContain("Privacy");
		expect(auditEvents().filter((e) => e.action === "impact_assessments.export").map((e) => e.metadata.format)).toEqual(["pdf", "html"]);
		expect((await Export.GET(get(`/api/governance/impact-assessments/${id}/export?format=docx`), routeContext(ctx(id)))).status).toBe(400);
		expect((await Export.GET(get("/api/governance/impact-assessments/cotherenvassessment00001/export"), routeContext(ctx("cotherenvassessment00001")))).status).toBe(404);
	});
});
