/**
 * @jest-environment node
 *
 * SHIELD: block everywhere routes (/api/blocks/**).
 *
 *   - Creating, undoing and retrying need collector.manage; reading needs
 *     collector.read. The scope is checked on the server: chosen environments
 *     must be the organization's, with the permission in each project; every
 *     project needs it from the organization role.
 *   - Malformed JSON and invalid ids are 400; another organization's block is
 *     404; every create and undo is audited.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockPrisma: any = {};
function resetDb() {
	mockPrisma.blockAction = model("blockAction", { defaults: () => ({ undoneAt: null, paths: [], databaseConfigIds: [], widenPaths: false, createdAt: new Date(), updatedAt: new Date() }) });
	mockPrisma.blockActionTarget = model("blockActionTarget", { defaults: () => ({ attempts: 0, createdAt: new Date(), updatedAt: new Date() }) });
	mockPrisma.project = model("project", { defaults: () => ({}) });
	mockPrisma.databaseConfig = model("databaseConfig", { defaults: () => ({}) });
	mockPrisma.organisationUser = model("organisationUser", { defaults: () => ({}) });
	mockPrisma.project.rows.push({ id: "p1", organisationId: "org_a", name: "Shop" }, { id: "p2", organisationId: "org_a", name: "Blog" }, { id: "px", organisationId: "org_b", name: "Theirs" });
	mockPrisma.databaseConfig.rows.push({ id: "db1", name: "production", projectId: "p1" }, { id: "db3", name: "production", projectId: "p2" }, { id: "dbx", name: "production", projectId: "px" });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));

type Principal = { kind: "user"; userId: string; organisationId?: string; roleKey: string; permissions: Set<string>; organisationPermissions?: Set<string>; projectId?: string } | null;
let principal: Principal = null;
let projectGrants: Record<string, string[]> = {};
jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return {
		...actual,
		currentPrincipal: async () => principal,
		grantsInProjects: async (_u: string, _o: string, ids: string[]) => new Map(ids.filter((id) => projectGrants[id]).map((id) => [id, new Set(projectGrants[id])])),
	};
});
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: async () => [null, { userId: "user_a", databaseConfigId: "db1" }] }));
const audit = jest.fn();
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: (...a: unknown[]) => audit(...a),
	resolveActor: async () => ({ actorType: "user", actorId: principal?.userId, organisationId: principal?.organisationId }),
	organisationOfConfig: async () => undefined,
	outcomeOf: (s: number) => (s === 401 || s === 403 ? "denied" : s < 400 ? "success" : "failed"),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: async () => null }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const placeBlock = jest.fn();
const actOn = jest.fn();
jest.mock("@/lib/platform/security-command/act", () => ({ placeBlock: (...a: unknown[]) => placeBlock(...a) }));
jest.mock("@/lib/platform/response-rules/store", () => ({ actOn: (...a: unknown[]) => actOn(...a) }));

import { GET as listGET, POST as createPOST } from "@/app/api/blocks/route";
import { GET as oneGET } from "@/app/api/blocks/[id]/route";
import { POST as undoPOST } from "@/app/api/blocks/[id]/undo/route";
import { POST as retryPOST } from "@/app/api/blocks/[id]/targets/[targetId]/retry/route";
import { GET as scopeGET } from "@/app/api/blocks/scope/route";

const BASE = "https://app.shield360.ai/api/blocks";
const MANAGE = ["collector.read", "collector.enroll", "collector.policy", "collector.manage"];
const user = (perms: string[], orgPerms?: string[], organisationId = "org_a"): Principal => ({ kind: "user", userId: "user_a", organisationId, roleKey: "custom", permissions: new Set(perms), projectId: "p1", ...(orgPerms ? { organisationPermissions: new Set(orgPerms) } : {}) });
const call = (handler: unknown, url: string, init: RequestInit = {}, params: Record<string, string> = {}) =>
	(handler as (r: Request, c: unknown) => Promise<Response>)(new Request(url, { headers: { "content-type": "application/json" }, ...init }), { params: Promise.resolve(params) });
const create = (body: unknown) => call(createPOST, BASE, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const ip = { actor: { kind: "ip", value: "203.0.113.7" } };

beforeEach(() => {
	jest.clearAllMocks();
	resetDb();
	principal = user(MANAGE);
	projectGrants = { p1: MANAGE };
	placeBlock.mockResolvedValue({ ok: true, action: { id: "ra1" }, existing: false, network: "203.0.113.0/24" });
	actOn.mockResolvedValue({ ok: true });
});

describe("creating", () => {
	it("needs collector.manage and refuses malformed input", async () => {
		principal = null;
		expect((await create(ip)).status).toBe(401);
		principal = user(["collector.read"]);
		expect((await create(ip)).status).toBe(403);
		principal = user(MANAGE);
		expect((await create("{nope")).status).toBe(400);
		const bad = await create({ actor: { kind: "ip", value: "nope" } });
		expect(bad.status).toBe(400);
		expect((await bad.json()).field).toBe("actor");
		expect(placeBlock).not.toHaveBeenCalled();
	});

	it("blocks in the current environment, records each target and audits it", async () => {
		const res = await create(ip);
		expect(res.status).toBe(201);
		const { block } = await res.json();
		expect(block.targets.map((t: any) => [t.layer, t.status])).toEqual([["edge", "applied"], ["defend_sdk", "not_supported"], ["rasp", "not_supported"]]);
		expect(placeBlock).toHaveBeenCalledWith({ databaseConfigId: "db1", projectId: "p1", organisationId: "org_a" }, expect.objectContaining({ op: "block", target: "203.0.113.7" }), "user_a", null);
		expect(audit.mock.calls.map((c) => c[0].action)).toContain("block.create");
	});

	it("checks chosen environments and the organization scope on the server", async () => {
		expect((await create({ ...ip, scope: { kind: "environments", databaseConfigIds: ["db1", "dbx"] } })).status).toBe(400);
		expect((await create({ ...ip, scope: { kind: "environments", databaseConfigIds: ["db1", "db3"] } })).status).toBe(403);
		principal = user(MANAGE, ["collector.read"]);
		expect((await create({ ...ip, scope: { kind: "organization" } })).status).toBe(403);
		expect(placeBlock).not.toHaveBeenCalled();
		principal = user(MANAGE, MANAGE);
		const ok = await create({ ...ip, scope: { kind: "organization" } });
		expect(ok.status).toBe(201);
		expect(placeBlock).toHaveBeenCalledTimes(2);
	});
});

describe("one block", () => {
	async function seed() {
		return (await (await create(ip)).json()).block as { id: string; targets: { id: string; layer: string }[] };
	}

	it("refuses invalid ids and hides another organization's block", async () => {
		const block = await seed();
		expect((await call(oneGET, `${BASE}/x`, {}, { id: "../x" })).status).toBe(400);
		expect((await call(retryPOST, `${BASE}/x`, { method: "POST" }, { id: block.id, targetId: "../x" })).status).toBe(400);
		principal = user(MANAGE, undefined, "org_b");
		expect((await call(oneGET, `${BASE}/${block.id}`, {}, { id: block.id })).status).toBe(404);
		expect((await call(undoPOST, `${BASE}/${block.id}/undo`, { method: "POST" }, { id: block.id })).status).toBe(404);
		expect(actOn).not.toHaveBeenCalled();
	});

	it("undo needs the permission where the block reached, and is audited", async () => {
		const block = await seed();
		projectGrants = { p1: ["collector.read"] };
		expect((await call(undoPOST, `${BASE}/${block.id}/undo`, { method: "POST" }, { id: block.id })).status).toBe(403);
		projectGrants = { p1: MANAGE };
		const res = await call(undoPOST, `${BASE}/${block.id}/undo`, { method: "POST" }, { id: block.id });
		expect(res.status).toBe(200);
		expect((await res.json()).block.targets.find((t: any) => t.layer === "edge").status).toBe("removed");
		expect(actOn).toHaveBeenCalledWith(expect.objectContaining({ databaseConfigId: "db1" }), "ra1", "undo", "user_a", null);
		expect(audit.mock.calls.map((c) => c[0].action)).toContain("block.undo");
	});

	it("retries only a failed, retryable target", async () => {
		placeBlock.mockResolvedValueOnce({ ok: false, reason: "conflict" });
		const block = await seed();
		const edge = block.targets.find((t) => t.layer === "edge")!;
		const rasp = block.targets.find((t) => t.layer === "rasp")!;
		expect((await call(retryPOST, `${BASE}/x`, { method: "POST" }, { id: block.id, targetId: rasp.id })).status).toBe(409);
		const res = await call(retryPOST, `${BASE}/x`, { method: "POST" }, { id: block.id, targetId: edge.id });
		expect(res.status).toBe(200);
		expect((await res.json()).block.targets.find((t: any) => t.layer === "edge").status).toBe("applied");
	});

	it("lists blocks for the current environment and offers the scopes the caller may use", async () => {
		await seed();
		expect((await (await call(listGET, BASE)).json()).blocks).toHaveLength(1);
		principal = user(MANAGE, ["collector.read"]);
		const scope = await (await call(scopeGET, `${BASE}/scope`)).json();
		expect(scope).toMatchObject({ current: { databaseConfigId: "db1" }, canBlockOrganization: false, environments: [{ id: "db1", projectName: "Shop" }] });
	});
});
