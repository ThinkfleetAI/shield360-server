import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the AI intake API: who may submit (intake.submit, every member
 * role), review (intake.manage, administrators and compliance officers) and
 * read (intake.read; only one's own requests without the right to review or
 * read the compliance views; an Auditor reads every request and changes
 * nothing); that nobody decides their own request; that every read and write
 * is the caller's own database config; that malformed JSON and bad ids are
 * refused; that illegal steps are refused with 409; that a decision takes
 * effect on the AI inventory and the approved-model list; and that the audit
 * log and alerts never carry the text people typed.
 */
type Row = Record<string, any>;

const mockStore: { requests: Row[]; events: Row[]; records: Row[]; policies: Row[]; risks: Row[] } = { requests: [], events: [], records: [], policies: [], risks: [] };
let mockSeq = 0;
const eq = (a: unknown, b: unknown) => (a instanceof Date && b instanceof Date ? a.getTime() === b.getTime() : a === b);
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
			if ("lt" in v || "gte" in v || "lte" in v || "gt" in v) {
				const t = row[k] instanceof Date ? row[k].getTime() : row[k];
				const n = (x: unknown) => (x instanceof Date ? x.getTime() : (x as number));
				return (!("lt" in v) || t < n(v.lt)) && (!("gt" in v) || t > n(v.gt)) && (!("gte" in v) || t >= n(v.gte)) && (!("lte" in v) || t <= n(v.lte));
			}
		}
		return eq(row[k], v);
	});
}
const mockDb = {
	aiIntakeRequest: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.requests.filter((r) => mockMatches(r, where))),
		findFirst: jest.fn(async ({ where }: Row) => mockStore.requests.find((r) => mockMatches(r, where)) ?? null),
		create: jest.fn(async ({ data }: Row) => {
			const now = new Date();
			const row = {
				id: `cintake${String(++mockSeq).padStart(18, "0")}`,
				assetKey: null,
				vendor: "",
				useCase: "",
				users: "",
				dataCategories: [],
				infoQuestion: "",
				infoAnswer: "",
				riskRating: null,
				owner: "",
				conditions: "",
				decisionExpiresAt: null,
				rejectionReason: "",
				reviewerUserId: null,
				decidedAt: null,
				effects: null,
				riskId: null,
				createdAt: now,
				updatedAt: now,
				...data,
			};
			mockStore.requests.push(row);
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = mockStore.requests.filter((r) => mockMatches(r, where));
			for (const r of rows) Object.assign(r, data, { updatedAt: new Date(r.updatedAt.getTime() + 1) });
			return { count: rows.length };
		}),
		update: jest.fn(async ({ where, data }: Row) => {
			const row = mockStore.requests.find((r) => r.id === where.id)!;
			Object.assign(row, data);
			return row;
		}),
	},
	aiIntakeEvent: {
		create: jest.fn(async ({ data }: Row) => {
			const row = { id: `ev${++mockSeq}`, createdAt: new Date(), ...data };
			mockStore.events.push(row);
			return row;
		}),
		findMany: jest.fn(async ({ where }: Row) => mockStore.events.filter((r) => mockMatches(r, where))),
	},
	aiInventoryRecord: {
		findUnique: jest.fn(async ({ where }: Row) => {
			const k = where.databaseConfigId_assetKey;
			return mockStore.records.find((r) => r.databaseConfigId === k.databaseConfigId && r.assetKey === k.assetKey) ?? null;
		}),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			const k = where.databaseConfigId_assetKey;
			let row = mockStore.records.find((r) => r.databaseConfigId === k.databaseConfigId && r.assetKey === k.assetKey);
			const blank = { owner: "", businessOwner: "", purpose: "", useCase: "", riskRating: null, riskRationale: "", notes: "", reviewedAt: null, statusOverride: null, decidedByUserId: null, decidedAt: null, conditions: "", decisionExpiresAt: null, detectedAt: null, updatedByUserId: null };
			if (row) Object.assign(row, update, { updatedAt: new Date() });
			else {
				const created: Row = { ...blank, ...create, updatedAt: new Date() };
				mockStore.records.push(created);
				row = created;
			}
			return row;
		}),
	},
	approvedModelsPolicy: {
		findUnique: jest.fn(async ({ where }: Row) => mockStore.policies.find((p) => p.databaseConfigId === where.databaseConfigId) ?? null),
		upsert: jest.fn(async ({ where, create, update }: Row) => {
			let row = mockStore.policies.find((p) => p.databaseConfigId === where.databaseConfigId);
			if (row) Object.assign(row, update);
			else mockStore.policies.push((row = { ...create }));
			return row;
		}),
	},
	aiRisk: {
		create: jest.fn(async ({ data }: Row) => {
			const now = new Date();
			const row = { id: `crisk${String(++mockSeq).padStart(18, "0")}`, createdAt: now, updatedAt: now, acceptedAt: null, acceptanceExpiresAt: null, acceptanceRationale: "", closedAt: null, evidence: null, ruleKey: null, ...data };
			mockStore.risks.push(row);
			return row;
		}),
	},
	user: {
		findMany: jest.fn(async () => [{ id: "user_req", name: "Requester Person", email: "req@acme.test" }]),
		findUnique: jest.fn(async () => ({ email: "req@acme.test" })),
	},
	databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj_a", project: { organisationId: "org_a" } })) },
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
jest.mock("@/lib/alerts/emit", () => ({ emitAlertEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/platform/governance/intake/risk-view", () => ({
	...jest.requireActual("@/lib/platform/governance/intake/risk-view"),
	readRiskView: jest.fn(async () => ({ assetKey: "tool:cursor", known: true, inUse: true, people: 4, machines: 5, suggestedRating: "medium", reasons: ["outside_approved_list"] })),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/mail/intake-screening", () => ({ sendScreeningRequest: jest.fn(async () => true) }));

import * as List from "@/app/api/governance/intake/route";
import * as One from "@/app/api/governance/intake/[id]/route";
import * as Review from "@/app/api/governance/intake/[id]/review/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { emitAlertEvent } from "@/lib/alerts/emit";
import { sendScreeningRequest } from "@/lib/mail/intake-screening";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { auditorMayRequest } from "@/lib/auditor/policy";
import { isApproved } from "@/lib/platform/governance/approved-models-policy";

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
/** Signs in as `userId` holding `permissions`, in environment cfg_a. */
function as(userId: string | null, permissions: string[] = [], extra: Record<string, unknown> = {}) {
	mocked(currentPrincipal).mockResolvedValue(userId ? { kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...extra } : null);
	mocked(requireCollectorSession).mockResolvedValue(userId ? [null, { userId, databaseConfigId: "cfg_a" }] : [Response.json({ err: "Unauthorized" }, { status: 401 }), null]);
}
const asAuditor = () => as("user_aud", AUDITOR_PERMISSIONS, { roleKey: "auditor", auditor: { databaseConfigId: "cfg_a", ended: false } });

const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(`http://localhost${path}`, { method, body, headers: { "Content-Type": "application/json" } });
const ctx = (id: string) => ({ params: { id } });
const auditEvents = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

// SHIELD: EU AI Act Art. 5 — every request answers the screening.
const CLEAR = { manipulation: false, exploiting_vulnerabilities: false, social_scoring: false, crime_prediction: false, facial_scraping: false, emotion_workplace_education: false, biometric_categorisation: false, realtime_remote_biometric_id: false };
const TOOL = { prohibitedScreening: CLEAR, assetType: "tool", assetKey: "tool:cursor", name: "Cursor", purpose: "Write code with Ana Lima's team", justification: "Saves the platform team hours a week", users: "Platform team", dataCategories: ["email"], requestedDays: 90 };
const MODEL = { prohibitedScreening: CLEAR, assetType: "model", name: "claude-sonnet-4", vendor: "anthropic", purpose: "Summarize support tickets", justification: "Faster first response", requestedDays: 180 };

async function submit(body: Record<string, unknown> = TOOL) {
	const response = await List.POST(send("POST", "/api/governance/intake", JSON.stringify(body)));
	return { response, json: await response.json() };
}
const patch = async (id: string, body: Record<string, unknown> | string) => {
	const response = await One.PATCH(send("PATCH", `/api/governance/intake/${id}`, typeof body === "string" ? body : JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
};
const review = async (id: string, body: Record<string, unknown> | string) => {
	const response = await Review.POST(send("POST", `/api/governance/intake/${id}/review`, typeof body === "string" ? body : JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
};
const approval = (extra: Record<string, unknown> = {}) => ({ action: "approve", riskRating: "medium", owner: "Platform team", conditions: "No customer data", expiresOn: day(90), ...extra });

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.requests = [
		{
			id: "cotherenvrequest000000001",
			databaseConfigId: "cfg_b",
			requesterUserId: "user_b",
			assetType: "tool",
			assetKey: null,
			name: "Other",
			vendor: "",
			purpose: "x",
			useCase: "",
			dataCategories: [],
			users: "",
			justification: "y",
			requestedDays: 30,
			status: "submitted",
			infoQuestion: "",
			infoAnswer: "",
			riskRating: null,
			owner: "",
			conditions: "",
			decisionExpiresAt: null,
			rejectionReason: "",
			reviewerUserId: null,
			decidedAt: null,
			effects: null,
			riskId: null,
			createdAt: new Date("2026-01-01T00:00:00Z"),
			updatedAt: new Date("2026-01-01T00:00:00Z"),
		},
	];
	mockStore.events = [];
	mockStore.records = [];
	mockStore.policies = [{ databaseConfigId: "cfg_a", enabled: true, providers: JSON.stringify(["openai", "anthropic"]), models: JSON.stringify(["gpt-4o", "claude-3-5-*"]) }];
	mockStore.risks = [];
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	as("user_req", role("member"));
});

describe("permissions", () => {
	it("give every member role submit and read, reviewers manage, and an Auditor read only", () => {
		for (const key of ["compliance", "analyst", "member", "viewer"]) expect(role(key)).toEqual(expect.arrayContaining(["intake.read", "intake.submit"]));
		expect(role("compliance")).toContain("intake.manage");
		expect(role("admin")).toEqual(expect.arrayContaining(["intake.read", "intake.submit", "intake.manage"]));
		for (const key of ["analyst", "member", "viewer"]) expect(role(key)).not.toContain("intake.manage");
		expect(AUDITOR_PERMISSIONS).toContain("intake.read");
		expect(AUDITOR_PERMISSIONS).not.toEqual(expect.arrayContaining(["intake.submit"]));
		expect(AUDITOR_PERMISSIONS).not.toEqual(expect.arrayContaining(["intake.manage"]));
	});

	it("open exactly the list and one request to an Auditor, never the review route or a write", () => {
		expect(auditorMayRequest("/api/governance/intake", "GET")).toBe(true);
		expect(auditorMayRequest("/api/governance/intake/cintake000000000000000001", "GET")).toBe(true);
		expect(auditorMayRequest("/api/governance/intake", "POST")).toBe(false);
		expect(auditorMayRequest("/api/governance/intake/cintake000000000000000001", "PATCH")).toBe(false);
		expect(auditorMayRequest("/api/governance/intake/cintake000000000000000001/review", "POST")).toBe(false);
		expect(auditorMayRequest("/api/governance/intake/cintake000000000000000001/review", "GET")).toBe(false);
		expect(auditorMayRequest("/api/governance/intake/../controls", "GET")).toBe(false);
	});

	it("refuse submitting without intake.submit and reviewing without intake.manage", async () => {
		as("user_x", ["intake.read"]);
		expect((await submit()).response.status).toBe(403);
		as("user_req", role("member"));
		const { json } = await submit();
		as("user_x", role("member"));
		expect((await review(json.data.request.id, approval())).status).toBe(403);
		as(null);
		expect((await List.GET(get("/api/governance/intake"))).status).toBe(401);
	});

	it("let an Auditor read every request with its steps, offer no steps, and refuse every change", async () => {
		const { json } = await submit();
		const id = json.data.request.id;
		asAuditor();
		const list = await (await List.GET(get("/api/governance/intake"))).json();
		expect(list.data.requests.map((r: Row) => r.id)).toEqual([id]);
		expect(list.data).toEqual(expect.objectContaining({ canReview: false, canSubmit: false, readsAll: true, names: {} }));
		const one = await (await One.GET(get(`/api/governance/intake/${id}`), routeContext(ctx(id)))).json();
		expect(one.data.nextActions).toEqual([]);
		expect(one.data.request.events.map((e: Row) => e.action)).toEqual(["submit"]);
		expect((await submit()).response.status).toBe(403);
		expect((await patch(id, { action: "withdraw" })).status).toBe(403);
		expect((await review(id, approval())).status).toBe(403);
	});
});

describe("GET /api/governance/intake", () => {
	it("shows a requester only their own requests, and a reviewer every request of the environment only", async () => {
		await submit();
		as("user_other", role("member"));
		await submit({ ...TOOL, assetKey: "tool:windsurf", name: "Windsurf" });
		const mine = await (await List.GET(get("/api/governance/intake?databaseConfigId=cfg_b"))).json();
		expect(mine.data.requests.map((r: Row) => r.name)).toEqual(["Windsurf"]);
		expect(mine.data.readsAll).toBe(false);
		as("user_rev", role("compliance"));
		const all = await (await List.GET(get("/api/governance/intake"))).json();
		expect(all.data.requests.map((r: Row) => r.name).sort()).toEqual(["Cursor", "Windsurf"]);
		expect(all.data.summary).toEqual(expect.objectContaining({ total: 2, awaitingReview: 2 }));
		for (const [args] of mockDb.aiIntakeRequest.findMany.mock.calls) expect(args.where.databaseConfigId).toBe("cfg_a");
	});

	it("filters, and refuses filters it does not know", async () => {
		await submit();
		expect((await (await List.GET(get("/api/governance/intake?status=approved"))).json()).data.requests).toEqual([]);
		expect((await (await List.GET(get("/api/governance/intake?status=open&mine=1"))).json()).data.requests).toHaveLength(1);
		expect((await List.GET(get("/api/governance/intake?status=bogus"))).status).toBe(400);
		expect((await List.GET(get("/api/governance/intake?type=api_key"))).status).toBe(400);
	});
});

describe("POST /api/governance/intake", () => {
	it("refuses malformed JSON and invalid fields with 400", async () => {
		expect((await List.POST(send("POST", "/api/governance/intake", "{not json"))).status).toBe(400);
		expect((await submit({ ...TOOL, assetType: "api_key" })).response.status).toBe(400);
		expect((await submit({ ...TOOL, name: "" })).response.status).toBe(400);
		expect((await submit({ ...TOOL, purpose: "x".repeat(501) })).response.status).toBe(400);
		expect((await submit({ ...TOOL, dataCategories: ["dna"] })).response.status).toBe(400);
		expect((await submit({ ...TOOL, requestedDays: 0 })).response.status).toBe(400);
		expect((await submit({ ...TOOL, assetKey: "model:gpt-4o" })).response.status).toBe(400);
		expect((await submit({ ...MODEL, vendor: "" })).response.status).toBe(400);
		expect(mockDb.aiIntakeRequest.create).not.toHaveBeenCalled();
	});

	it("submits as the signed-in user in their own environment, whatever the body says, and alerts without free text", async () => {
		const { response, json } = await submit({ ...TOOL, databaseConfigId: "cfg_b", requesterUserId: "user_admin" });
		expect(response.status).toBe(201);
		expect(json.data.request).toEqual(expect.objectContaining({ status: "submitted", requesterUserId: "user_req", assetKey: "tool:cursor" }));
		expect(mockStore.requests.at(-1)).toEqual(expect.objectContaining({ databaseConfigId: "cfg_a", requesterUserId: "user_req" }));
		expect(mockStore.events).toEqual([expect.objectContaining({ action: "submit", toStatus: "submitted", actorUserId: "user_req" })]);
		const [event] = auditEvents();
		expect(event).toEqual(expect.objectContaining({ action: "intake.submit", targetType: "ai_intake_request" }));
		const [alert] = mocked(emitAlertEvent).mock.calls.map(([a]) => a);
		expect(alert).toEqual(expect.objectContaining({ kind: "intake.submitted", organisationId: "org_a" }));
		for (const text of [JSON.stringify(event.metadata), JSON.stringify(alert)]) expect(text).not.toMatch(/Ana Lima|Saves the platform|Platform team/);
		// SHIELD: the asset is named as the inventory names it; the request's own text stays out.
		expect(alert.title).toContain("Cursor");
		expect(JSON.stringify(event.metadata)).not.toMatch(/Cursor/);
	});

	it("refuses a second open request for the same inventory asset", async () => {
		expect((await submit()).response.status).toBe(201);
		expect((await submit()).response.status).toBe(409);
	});
});

describe("the workflow", () => {
	it("refuses a bad id, malformed JSON and another environment's request", async () => {
		expect((await patch("../x", { action: "withdraw" })).status).toBe(400);
		expect((await patch("cotherenvrequest000000001", "{")).status).toBe(400);
		expect((await patch("cotherenvrequest000000001", { action: "withdraw" })).status).toBe(404);
		as("user_rev", role("compliance"));
		expect((await review("cotherenvrequest000000001", "{")).status).toBe(400);
		expect((await review("cotherenvrequest000000001", approval())).status).toBe(404);
		expect((await One.GET(get("/api/governance/intake/cotherenvrequest000000001"), routeContext(ctx("cotherenvrequest000000001")))).status).toBe(404);
		expect(mockStore.requests[0].status).toBe("submitted");
	});

	it("hides someone else's request from a requester who may not read them all", async () => {
		const { json } = await submit();
		as("user_other", role("member"));
		expect((await One.GET(get(`/api/governance/intake/${json.data.request.id}`), routeContext(ctx(json.data.request.id)))).status).toBe(404);
		expect((await patch(json.data.request.id, { action: "withdraw" })).status).toBe(403);
	});

	it("SHIELD: refuses a request without the Art. 5 screening, and never approves one that flags a prohibited practice", async () => {
		const { prohibitedScreening: _drop, ...unscreened } = TOOL;
		expect((await submit(unscreened)).response.status).toBe(400);
		const { json } = await submit({ ...TOOL, prohibitedScreening: { ...CLEAR, social_scoring: true } });
		const id = json.data.request.id;
		expect(json.data.request.prohibitedScreening.flagged).toEqual(["social_scoring"]);
		as("user_rev", role("compliance"));
		const refused = await review(id, approval());
		expect(refused.status).toBe(409);
		expect(refused.json.err).toMatch(/prohibited AI practice/);
		expect(mockStore.requests.at(-1)!.status).toBe("submitted");
		expect((await review(id, { action: "reject", reason: "Social scoring is prohibited" })).status).toBe(200);
	});

	it("SHIELD: holds approval of a request filed without the screening (from Copilot or Office) until the requester answers it", async () => {
		const { json } = await submit();
		const row = mockStore.requests.find((r) => r.id === json.data.request.id)!;
		delete row.prohibitedScreening;
		as("user_rev", role("compliance"));
		const refused = await review(row.id, approval());
		expect(refused.status).toBe(409);
		expect(refused.json.err).toMatch(/not answered the prohibited-practice screening/);
		// The requester is asked to answer it (email, with the link to the questions) and the alert channels are told; never the text.
		expect(mocked(sendScreeningRequest)).toHaveBeenCalledWith({ to: "req@acme.test", assetType: "tool", path: `/compliance/ai-requests?request=${row.id}&screening=1` });
		const held = mocked(emitAlertEvent).mock.calls.map(([a]) => a).filter((a) => a.kind === "intake.screening_needed");
		expect(held).toHaveLength(1);
		expect(JSON.stringify(held)).not.toMatch(/Ana Lima|hours a week/);
	});

	it("SHIELD: lets the requester answer a held screening, in review too, and nothing else then", async () => {
		const { json } = await submit();
		const row = mockStore.requests.find((r) => r.id === json.data.request.id)!;
		delete row.prohibitedScreening;
		as("user_rev", role("compliance"));
		const seen = await One.GET(get(`/api/governance/intake/${row.id}`), routeContext(ctx(row.id)));
		expect((await seen.json()).data.answerScreening).toBe(false);
		expect((await review(row.id, { action: "start_review" })).status).toBe(200);
		expect(row.status).toBe("in_review");

		as("user_req", role("member"));
		const mine = await One.GET(get(`/api/governance/intake/${row.id}`), routeContext(ctx(row.id)));
		expect((await mine.json()).data.answerScreening).toBe(true);
		// While in review, the other details stay locked; a malformed answer is refused.
		expect((await patch(row.id, { action: "update", purpose: "Something else", prohibitedScreening: CLEAR })).status).toBe(409);
		expect((await patch(row.id, { action: "update", prohibitedScreening: { ...CLEAR, social_scoring: "no" } })).status).toBe(400);
		mocked(emitAlertEvent).mockClear();
		const answered = await patch(row.id, { action: "update", prohibitedScreening: CLEAR });
		expect(answered.status).toBe(200);
		expect(answered.json.data.request.prohibitedScreening.flagged).toEqual([]);
		// The reviewers hear it is ready again.
		expect(mocked(emitAlertEvent).mock.calls.map(([a]) => a.kind)).toContain("intake.submitted");
		// Answered once, it is no longer the requester's to change in review.
		expect((await patch(row.id, { action: "update", prohibitedScreening: { ...CLEAR, manipulation: true } })).status).toBe(409);

		as("user_rev", role("compliance"));
		expect((await review(row.id, approval())).status).toBe(200);
	});

	it("SHIELD: never lets anyone but the requester answer a held screening", async () => {
		const { json } = await submit();
		const row = mockStore.requests.find((r) => r.id === json.data.request.id)!;
		delete row.prohibitedScreening;
		as("user_rev", role("compliance"));
		expect((await patch(row.id, { action: "update", prohibitedScreening: CLEAR })).status).toBe(403);
		expect(row.prohibitedScreening).toBeUndefined();
	});

	it("never lets a reviewer decide their own request", async () => {
		as("user_rev", role("compliance"));
		const { json } = await submit();
		const id = json.data.request.id;
		const detail = await (await One.GET(get(`/api/governance/intake/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.nextActions).toEqual(["withdraw", "update"]);
		for (const body of [approval(), { action: "reject", reason: "Not needed after all" }, { action: "start_review" }]) {
			const refused = await review(id, body);
			expect(refused.status).toBe(403);
			expect(refused.json.err).toMatch(/your own request/);
		}
		expect(mockStore.requests.at(-1)!.status).toBe("submitted");
		expect(mockStore.records).toEqual([]);
		expect(auditEvents().some((e) => e.metadata?.reason === "separation_of_duties")).toBe(true);
	});

	it("walks more information, refuses illegal steps with 409, and keeps who took each step", async () => {
		const { json } = await submit();
		const id = json.data.request.id;
		as("user_rev", role("compliance"));
		expect((await review(id, { action: "request_info" })).status).toBe(400);
		expect((await review(id, { action: "request_info", question: "Which repositories?" })).status).toBe(200);
		expect((await review(id, approval())).status).toBe(409);
		as("user_req", role("member"));
		expect((await patch(id, { action: "respond", answer: "Only the web app" })).status).toBe(200);
		as("user_rev", role("compliance"));
		expect((await review(id, { action: "start_review" })).status).toBe(200);
		expect((await review(id, { ...approval(), expiresOn: day(-1) })).status).toBe(400);
		expect((await review(id, { ...approval(), owner: "" })).status).toBe(400);
		expect((await review(id, approval())).status).toBe(200);
		expect((await review(id, { action: "reject", reason: "Changed my mind" })).status).toBe(409);
		as("user_req", role("member"));
		expect((await patch(id, { action: "withdraw" })).status).toBe(409);

		as("user_rev", role("compliance"));
		const detail = await (await One.GET(get(`/api/governance/intake/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.request.events.map((e: Row) => [e.action, e.fromStatus, e.toStatus, e.actorUserId])).toEqual([
			["submit", null, "submitted", "user_req"],
			["request_info", "submitted", "more_info", "user_rev"],
			["respond", "more_info", "submitted", "user_req"],
			["start_review", "submitted", "in_review", "user_rev"],
			["approve", "in_review", "approved", "user_rev"],
		]);
		expect(detail.data.riskView).toEqual(expect.objectContaining({ people: 4, suggestedRating: "medium" }));
		expect(detail.data.nextActions).toEqual([]);
		const text = JSON.stringify(auditEvents().map((e) => e.metadata));
		for (const typed of ["Which repositories", "Only the web app", "No customer data", "Platform team", "Ana Lima"]) expect(text).not.toContain(typed);
	});

	it("lets the requester withdraw, and only the requester", async () => {
		const { json } = await submit();
		const id = json.data.request.id;
		as("user_rev", role("compliance"));
		expect((await patch(id, { action: "withdraw" })).status).toBe(403);
		as("user_req", role("member"));
		expect((await patch(id, { action: "withdraw" })).json.data.request.status).toBe("withdrawn");
		expect(mockStore.records).toEqual([]);
	});

	it("refuses a step that lost a race with another", async () => {
		const { json } = await submit();
		as("user_rev", role("compliance"));
		mockDb.aiIntakeRequest.updateMany.mockResolvedValueOnce({ count: 0 });
		expect((await review(json.data.request.id, { action: "start_review" })).status).toBe(409);
	});
});

describe("what a decision does", () => {
	it("approving a tool records the inventory decision with owner, purpose, rating, conditions and expiry, audited as an effect", async () => {
		const { json } = await submit();
		const id = json.data.request.id;
		as("user_rev", role("compliance"));
		const approved = await review(id, approval());
		expect(approved.status).toBe(200);
		expect(approved.json.data.effects).toEqual([{ kind: "inventory", outcome: "applied", code: "approved_by_exception" }]);
		const record = mockStore.records.find((r) => r.assetKey === "tool:cursor");
		expect(record).toEqual(
			expect.objectContaining({
				databaseConfigId: "cfg_a",
				statusOverride: "exception",
				owner: "Platform team",
				purpose: TOOL.purpose,
				riskRating: "medium",
				conditions: "No customer data",
				decidedByUserId: "user_rev",
			})
		);
		expect(record!.decisionExpiresAt.toISOString().slice(0, 10)).toBe(day(90));
		expect(auditEvents().map((e) => e.action)).toEqual(expect.arrayContaining(["intake.approve", "intake.effect.inventory"]));
		const alert = mocked(emitAlertEvent).mock.calls.map(([a]) => a).find((a) => a.kind === "intake.decided");
		expect(alert).toBeDefined();
		expect(JSON.stringify(alert)).not.toMatch(/No customer data|Platform team/);
		expect(alert!.title).toContain("Cursor");
	});

	it("approving a model adds it to the approved list the AI proxy enforces, and nothing else", async () => {
		const { json } = await submit(MODEL);
		as("user_rev", role("compliance"));
		const before = { enabled: true, providers: ["openai", "anthropic"], models: ["gpt-4o", "claude-3-5-*"] };
		expect(isApproved(before, "anthropic", "claude-sonnet-4")).toBe(false);
		const approved = await review(json.data.request.id, approval());
		expect(approved.json.data.effects).toEqual([
			{ kind: "inventory", outcome: "applied", code: "approved_by_exception" },
			{ kind: "approved_models", outcome: "applied", code: "model_added" },
		]);
		const policy = mockStore.policies[0];
		const after = { enabled: policy.enabled, providers: JSON.parse(policy.providers), models: JSON.parse(policy.models) };
		expect(after).toEqual({ enabled: true, providers: ["openai", "anthropic"], models: ["gpt-4o", "claude-3-5-*", "claude-sonnet-4"] });
		expect(isApproved(after, "anthropic", "claude-sonnet-4")).toBe(true);
		expect(isApproved(after, "anthropic", "claude-opus-4")).toBe(false);
		expect(mockStore.records.find((r) => r.assetKey === "model:claude-sonnet-4")?.statusOverride).toBe("exception");
		expect(auditEvents().map((e) => e.action)).toEqual(expect.arrayContaining(["intake.effect.approved_models"]));
	});

	it("rejecting records the asset as rejected, which the inventory then reports as rejected in use", async () => {
		const { json } = await submit({ ...TOOL, assetKey: "tool:v0", name: "v0" });
		as("user_rev", role("compliance"));
		expect((await review(json.data.request.id, { action: "reject", reason: "short" })).status).toBe(400);
		const rejected = await review(json.data.request.id, { action: "reject", reason: "Code would go to an unvetted vendor" });
		expect(rejected.json.data.request).toEqual(expect.objectContaining({ status: "rejected", reviewerUserId: "user_rev" }));
		expect(rejected.json.data.effects).toEqual([{ kind: "inventory", outcome: "applied", code: "rejected" }]);
		expect(mockStore.records.find((r) => r.assetKey === "tool:v0")).toEqual(expect.objectContaining({ statusOverride: "rejected", decisionExpiresAt: null }));
		expect(mockStore.policies[0].models).toBe(JSON.stringify(["gpt-4o", "claude-3-5-*"]));
	});

	it("raises a risk for a high-risk approval only when the reviewer asks", async () => {
		const first = await submit();
		as("user_rev", role("compliance"));
		await review(first.json.data.request.id, approval({ riskRating: "high" }));
		expect(mockStore.risks).toEqual([]);
		as("user_req", role("member"));
		const second = await submit({ ...TOOL, assetKey: "tool:windsurf", name: "Windsurf" });
		as("user_rev", role("compliance"));
		const approved = await review(second.json.data.request.id, approval({ riskRating: "high", raiseRisk: true }));
		expect(approved.json.data.effects).toEqual(expect.arrayContaining([{ kind: "risk", outcome: "applied", code: "risk_raised" }]));
		expect(mockStore.risks).toEqual([expect.objectContaining({ databaseConfigId: "cfg_a", assetKeys: ["tool:windsurf"], source: "manual" })]);
		expect(approved.json.data.request.riskId).toBe(mockStore.risks[0].id);
		expect(mockStore.risks[0].title).not.toMatch(/Windsurf/);
	});
});
