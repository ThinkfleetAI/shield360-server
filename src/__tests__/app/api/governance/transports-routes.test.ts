import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: the transports API: who may read (transports.read), put
 * transports together (transports.request) and approve, reject, release and
 * roll back (transports.manage); that nobody approves their own transport;
 * that both environments must be the caller's project's; that a transport of
 * another project is not found; that malformed JSON and bad ids are refused;
 * that release and rollback write the approved states through the artifact
 * writers; that an Auditor reads exactly the list and one transport and
 * changes nothing; and that the audit log carries ids and statuses only.
 */
type Row = Record<string, any>;

const mockStore: { transports: Row[]; events: Row[] } = { transports: [], events: [] };
let mockSeq = 0;
function mockMatches(row: Row, where: Row = {}): boolean {
	return Object.entries(where).every(([k, v]) => {
		if (k === "OR") return (v as Row[]).some((w) => mockMatches(row, w));
		if (v && typeof v === "object" && !(v instanceof Date)) {
			if ("in" in v) return (v.in as unknown[]).includes(row[k]);
		}
		if (v instanceof Date) return row[k] instanceof Date && row[k].getTime() === v.getTime();
		return row[k] === v;
	});
}
const mockDb: Row = {
	transport: {
		findMany: jest.fn(async ({ where }: Row) => mockStore.transports.filter((r) => mockMatches(r, where))),
		findFirst: jest.fn(async ({ where, orderBy }: Row) => {
			const rows = mockStore.transports.filter((r) => mockMatches(r, where));
			if (orderBy?.number === "desc") rows.sort((a, b) => b.number - a.number);
			return rows[0] ?? null;
		}),
		findUnique: jest.fn(async ({ where }: Row) => mockStore.transports.find((r) => r.id === where.id) ?? null),
		groupBy: jest.fn(async ({ where }: Row) => {
			const counts = new Map<string, number>();
			for (const r of mockStore.transports.filter((r) => mockMatches(r, where))) counts.set(r.status, (counts.get(r.status) ?? 0) + 1);
			return Array.from(counts.entries()).map(([status, n]) => ({ status, _count: { _all: n } }));
		}),
		create: jest.fn(async ({ data }: Row) => {
			const now = new Date();
			const row = {
				id: `ctransport${String(++mockSeq).padStart(16, "0")}`,
				description: "",
				approverUserId: null,
				decisionReason: "",
				rollbackReason: "",
				releasedByUserId: null,
				rolledBackByUserId: null,
				submittedAt: null,
				decidedAt: null,
				releasedAt: null,
				rolledBackAt: null,
				releaseLog: null,
				createdAt: now,
				updatedAt: now,
				...data,
			};
			mockStore.transports.push(row);
			return row;
		}),
		updateMany: jest.fn(async ({ where, data }: Row) => {
			const rows = mockStore.transports.filter((r) => mockMatches(r, where));
			for (const r of rows) Object.assign(r, data, { updatedAt: new Date(r.updatedAt.getTime() + 1) });
			return { count: rows.length };
		}),
	},
	transportEvent: {
		create: jest.fn(async ({ data }: Row) => {
			const row = { id: `ev${++mockSeq}`, createdAt: new Date(), ...data };
			mockStore.events.push(row);
			return row;
		}),
		findMany: jest.fn(async ({ where }: Row) => mockStore.events.filter((r) => mockMatches(r, where))),
	},
	databaseConfig: {
		findUnique: jest.fn(async ({ where }: Row) => (where.id.startsWith("cfg_a") ? { projectId: "proj_a", project: { organisationId: "org_a" } } : { projectId: "proj_b", project: { organisationId: "org_b" } })),
		findMany: jest.fn(async () => [
			{ id: "cfg_a_prod", name: "Prod DB", environment: "production" },
			{ id: "cfg_a_dev", name: "Dev DB", environment: "development" },
		]),
	},
	user: { findMany: jest.fn(async () => []) },
	policyChangeControl: { findUnique: jest.fn(async () => null) },
};
mockDb.$transaction = jest.fn(async (work: (tx: Row) => unknown) => work(mockDb));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));

// The artifacts of two environments, in memory: what release and rollback write.
const mockEnvs: Record<string, Map<string, unknown>> = {};
const mockWrites: unknown[][] = [];
jest.mock("@/lib/platform/governance/transports/artifacts", () => ({
	defaultArtifactIO: {
		read: jest.fn(async (type: string, key: string, config: string) => mockEnvs[config]?.get(`${type}:${key}`) ?? null),
		write: jest.fn(async (type: string, key: string, config: string, snapshot: unknown) => {
			mockWrites.push([type, key, config, snapshot]);
			mockEnvs[config].set(`${type}:${key}`, snapshot);
			return "saved";
		}),
	},
	servedPrompts: jest.fn(async () => new Map()),
}));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/transports/route";
import * as One from "@/app/api/governance/transports/[id]/route";
import * as Review from "@/app/api/governance/transports/[id]/review/route";
import * as Changes from "@/app/api/governance/transports/changes/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { AUDITOR_PERMISSIONS, SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { auditorMayRequest } from "@/lib/auditor/policy";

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
function as(userId: string, permissions: string[], extra: Record<string, unknown> = {}, config = "cfg_a_prod") {
	mocked(currentPrincipal).mockResolvedValue({ kind: "user", userId, organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions), ...extra });
	mocked(requireCollectorSession).mockResolvedValue([null, { userId, databaseConfigId: config }]);
}
const send = (method: string, path: string, body: string) => new Request(`http://localhost${path}`, { method, body, headers: { "Content-Type": "application/json" } });
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });
const ctx = (id: string) => ({ params: { id } });
const audits = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);

const MODELS_PROD = { enabled: true, providers: ["anthropic"], models: ["claude-sonnet-4-5"] };
const MODELS_DEV = { enabled: true, providers: ["anthropic"], models: ["claude-haiku-4-5"] };
const BODY = { title: "Haiku for the classifier", description: "Same accuracy, cheaper.", sourceDatabaseConfigId: "cfg_a_dev", targetDatabaseConfigId: "cfg_a_prod", items: [{ artifactType: "approved_models" }] };

async function create(body: unknown = BODY) {
	const response = await List.POST(send("POST", "/api/governance/transports", typeof body === "string" ? body : JSON.stringify(body)));
	return { status: response.status, json: await response.json() };
}
async function review(id: string, body: unknown) {
	const response = await Review.POST(send("POST", `/api/governance/transports/${id}/review`, typeof body === "string" ? body : JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
}
async function patch(id: string, body: unknown) {
	const response = await One.PATCH(send("PATCH", `/api/governance/transports/${id}`, JSON.stringify(body)), routeContext(ctx(id)));
	return { status: response.status, json: await response.json() };
}

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.transports = [];
	mockStore.events = [];
	mockWrites.length = 0;
	mockEnvs.cfg_a_prod = new Map([["approved_models:approved-models", MODELS_PROD]]);
	mockEnvs.cfg_a_dev = new Map([["approved_models:approved-models", MODELS_DEV]]);
	as("user_req", role("analyst"));
});

describe("permissions", () => {
	it("give analysts read and request, compliance officers and admins manage, and an Auditor read only", () => {
		expect(role("analyst")).toEqual(expect.arrayContaining(["transports.read", "transports.request"]));
		expect(role("analyst")).not.toContain("transports.manage");
		expect(role("compliance")).toEqual(expect.arrayContaining(["transports.read", "transports.manage"]));
		expect(role("admin")).toEqual(expect.arrayContaining(["transports.read", "transports.request", "transports.manage"]));
		for (const key of ["member", "viewer"]) {
			expect(role(key)).toContain("transports.read");
			expect(role(key)).not.toEqual(expect.arrayContaining(["transports.manage"]));
		}
		expect(AUDITOR_PERMISSIONS).toContain("transports.read");
		expect(AUDITOR_PERMISSIONS.filter((p) => p.startsWith("transports.") && p !== "transports.read")).toEqual([]);
	});

	it("refuse a member creating, and a requester-only role reviewing", async () => {
		as("user_member", role("member"));
		expect((await create()).status).toBe(403);
		as("user_req", role("analyst"));
		const { json } = await create();
		expect((await review(json.data.transport.id, { action: "approve" })).status).toBe(403);
	});

	it("open exactly the list and one transport to an Auditor, never a step, impact or the changes", () => {
		const id = "ctransport0000000000000001";
		expect(auditorMayRequest("/api/governance/transports", "GET")).toBe(true);
		expect(auditorMayRequest(`/api/governance/transports/${id}`, "GET")).toBe(true);
		expect(auditorMayRequest("/api/governance/transports", "POST")).toBe(false);
		expect(auditorMayRequest(`/api/governance/transports/${id}`, "PATCH")).toBe(false);
		expect(auditorMayRequest(`/api/governance/transports/${id}/review`, "POST")).toBe(false);
		expect(auditorMayRequest(`/api/governance/transports/${id}/impact`, "GET")).toBe(false);
		expect(auditorMayRequest("/api/governance/transports/changes", "GET")).toBe(false);
		expect(auditorMayRequest(`/api/governance/transports/../controls`, "GET")).toBe(false);
	});
});

describe("creating", () => {
	it("refuses malformed JSON, a bad body and environments outside the project", async () => {
		expect((await create("{nope")).status).toBe(400);
		expect((await create({ ...BODY, items: [] })).status).toBe(400);
		expect((await create({ ...BODY, targetDatabaseConfigId: "cfg_b_prod" })).status).toBe(404);
		expect(mockStore.transports).toEqual([]);
	});

	it("reads both states on the server and records ids only", async () => {
		const { status, json } = await create({ ...BODY, submit: true });
		expect(status).toBe(201);
		expect(json.data.transport).toMatchObject({ reference: "TR-0001", status: "submitted", sourceEnvironment: "development", targetEnvironment: "production" });
		const stored = mockStore.transports[0];
		expect(stored.items[0]).toMatchObject({ artifactType: "approved_models", before: MODELS_PROD, after: MODELS_DEV });
		expect(mockStore.events.map((e) => e.action)).toEqual(["create", "submit"]);
		const [event] = audits();
		expect(event).toMatchObject({ action: "transport.create", targetType: "transport" });
		expect(JSON.stringify(event)).not.toContain("Haiku for the classifier");
		expect(JSON.stringify(event)).not.toContain("Same accuracy");
	});
});

describe("the workflow through the API", () => {
	async function submitted() {
		const { json } = await create({ ...BODY, submit: true });
		return json.data.transport.id as string;
	}

	it("never lets the requester approve their own transport, even as an administrator", async () => {
		as("user_req", role("admin"));
		const id = await submitted();
		const { status } = await review(id, { action: "approve" });
		expect(status).toBe(403);
		expect(audits().find((e) => e.action === "transport.approve")).toMatchObject({ outcome: "denied" });
	});

	it("approves, releases and rolls back, writing the approved states to the target only", async () => {
		const id = await submitted();
		as("user_mgr", role("compliance"));
		expect((await review(id, { action: "release" })).status).toBe(409);
		expect((await review(id, { action: "approve", reason: "Eval set holds." })).status).toBe(200);
		const released = await review(id, { action: "release" });
		expect(released.status).toBe(200);
		expect(released.json.data.transport.status).toBe("released");
		expect(mockWrites).toEqual([["approved_models", "approved-models", "cfg_a_prod", MODELS_DEV]]);
		expect(mockEnvs.cfg_a_dev.get("approved_models:approved-models")).toEqual(MODELS_DEV);

		expect((await review(id, { action: "rollback" })).status).toBe(400);
		const rolled = await review(id, { action: "rollback", reason: "eval regression" });
		expect(rolled.status).toBe(200);
		expect(mockEnvs.cfg_a_prod.get("approved_models:approved-models")).toEqual(MODELS_PROD);
		expect(mockStore.events.map((e) => e.action)).toEqual(["create", "submit", "approve", "release", "rollback"]);
		const items = audits().filter((e) => e.action.endsWith(".item"));
		expect(items.map((e) => e.action)).toEqual(["transport.release.item", "transport.rollback.item"]);
		for (const event of audits()) expect(JSON.stringify(event)).not.toContain("claude-");
	});

	it("stops a release when the target changed since the transport was made, writing nothing", async () => {
		const id = await submitted();
		as("user_mgr", role("compliance"));
		await review(id, { action: "approve" });
		mockEnvs.cfg_a_prod.set("approved_models:approved-models", { enabled: false, providers: [], models: [] });
		const { status, json } = await review(id, { action: "release" });
		expect(status).toBe(409);
		expect(json.code).toBe("conflict");
		expect(mockWrites).toEqual([]);
		expect(mockStore.transports[0].status).toBe("approved");
	});

	it("lets only the requester withdraw, and refuses an unknown step and bad ids", async () => {
		const id = await submitted();
		as("user_other", role("analyst"));
		expect((await patch(id, { action: "withdraw" })).status).toBe(403);
		as("user_req", role("analyst"));
		expect((await patch(id, { action: "approve" })).status).toBe(400);
		expect((await patch(id, { action: "withdraw" })).status).toBe(200);
		as("user_mgr", role("compliance"));
		expect((await review("not-an-id", { action: "approve" })).status).toBe(400);
		expect((await review(id, "{bad")).status).toBe(400);
	});

	it("does not find another project's transport", async () => {
		const id = await submitted();
		mockStore.transports[0].projectId = "proj_b";
		as("user_mgr", role("compliance"));
		expect((await review(id, { action: "approve" })).status).toBe(404);
		const one = await One.GET(get(`/api/governance/transports/${id}`), routeContext(ctx(id)));
		expect(one.status).toBe(404);
	});
});

describe("reading", () => {
	it("lists the project's transports and environments, and gives an Auditor no steps", async () => {
		const { json } = await create({ ...BODY, submit: true });
		const id = json.data.transport.id;
		const list = await (await List.GET(get("/api/governance/transports"))).json();
		expect(list.data.transports.map((t: Row) => t.id)).toEqual([id]);
		expect(list.data.transports[0].items[0].before).toEqual({});
		expect(list.data.environments.map((e: Row) => e.environment)).toEqual(["development", "production"]);
		as("user_aud", AUDITOR_PERMISSIONS, { roleKey: "auditor" });
		const detail = await (await One.GET(get(`/api/governance/transports/${id}`), routeContext(ctx(id)))).json();
		expect(detail.data.nextActions).toEqual([]);
		expect(detail.data.transport.items[0].after).toEqual(MODELS_DEV);
	});

	it("compares two of the project's environments for the create form", async () => {
		const response = await Changes.GET(get("/api/governance/transports/changes?source=cfg_a_dev&target=cfg_a_prod"));
		const json = await response.json();
		expect(json.data.changes).toEqual([{ artifactType: "approved_models", artifactKey: "approved-models", sourceVersion: "", targetVersion: "", kind: "differs" }]);
		expect((await Changes.GET(get("/api/governance/transports/changes?source=cfg_a_dev&target=cfg_b_prod"))).status).toBe(404);
	});
});
