/**
 * @jest-environment node
 *
 * SHIELD: external firewalls routes (/api/external-firewalls/**).
 *
 *   - Reading needs collector.read, changing needs collector.manage, both from
 *     the organization role alone: a project role cannot widen or narrow them.
 *   - Everything is scoped to the caller's organization: another one's
 *     firewall is not found, and its environments cannot be attached.
 *   - Malformed JSON and invalid ids are 400; the secret is stored encrypted
 *     and never returned or audited.
 *   - Removing a firewall takes Shield360's rules off first, and keeps the
 *     firewall (409) when that fails, unless keepRules=1.
 */
const { model } = require("../../../fixtures/alerts-db.js");

const mockPrisma: any = {};
function resetDb() {
	mockPrisma.externalFirewall = model("externalFirewall", { defaults: () => ({ enabled: true, status: "unchecked", lockedUntil: null, lastError: null, lastErrorDetail: null, lastCheckedAt: null, lastSyncedAt: null, externalId: null, createdAt: new Date(), updatedAt: new Date() }) });
	mockPrisma.externalFirewallEnvironment = model("externalFirewallEnvironment", { defaults: () => ({ createdAt: new Date() }), unique: [["firewallId", "databaseConfigId"]] });
	mockPrisma.externalFirewallEntry = model("externalFirewallEntry", { defaults: () => ({ paths: [], sources: [], status: "pending", attempts: 0, createdAt: new Date(), updatedAt: new Date() }), unique: [["firewallId", "key"]] });
	mockPrisma.project = model("project", { defaults: () => ({ createdAt: new Date() }) });
	mockPrisma.databaseConfig = model("databaseConfig", { defaults: () => ({ createdAt: new Date() }) });
	mockPrisma.$transaction = jest.fn(async (fn: (tx: unknown) => unknown) => fn(mockPrisma));
	mockPrisma.project.rows.push({ id: "proj_a", organisationId: "org_a", name: "Shop", createdAt: new Date() }, { id: "proj_b", organisationId: "org_b", name: "Other", createdAt: new Date() });
	mockPrisma.databaseConfig.rows.push({ id: "db_a", name: "production", projectId: "proj_a" }, { id: "db_b", name: "production", projectId: "proj_b" });
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));

type Principal = { kind: "user"; userId: string; organisationId?: string; roleKey: string; permissions: Set<string>; organisationPermissions?: Set<string> } | null;
let principal: Principal = null;
jest.mock("@/lib/rbac/permissions", () => {
	const actual = jest.requireActual("@/lib/rbac/permissions");
	return { ...actual, currentPrincipal: async () => principal };
});
const audit = jest.fn();
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: (...a: unknown[]) => audit(...a),
	resolveActor: async () => ({ actorType: "user", actorId: principal?.userId, organisationId: principal?.organisationId }),
	organisationOfConfig: async () => undefined,
	outcomeOf: (s: number) => (s === 401 || s === 403 ? "denied" : s < 400 ? "success" : "failed"),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: async () => null }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
const testFirewall = jest.fn();
const readRemoteRules = jest.fn();
const syncFirewall = jest.fn();
jest.mock("@/lib/platform/external-firewalls/service", () => ({
	testFirewall: (...a: unknown[]) => testFirewall(...a),
	readRemoteRules: (...a: unknown[]) => readRemoteRules(...a),
	syncFirewall: (...a: unknown[]) => syncFirewall(...a),
}));

import { GET as listGET, POST as createPOST } from "@/app/api/external-firewalls/route";
import { DELETE as oneDELETE, GET as oneGET, PATCH as onePATCH } from "@/app/api/external-firewalls/[id]/route";
import { POST as testPOST } from "@/app/api/external-firewalls/[id]/test/route";
import { GET as rulesGET } from "@/app/api/external-firewalls/[id]/rules/route";
import { POST as syncPOST } from "@/app/api/external-firewalls/[id]/sync/route";

const ZONE = "0123456789abcdef0123456789abcdef";
const TOKEN = ["cf", "route", "fixture", "0123456789abcdef"].join("_");
const BASE = "https://app.shield360.ai/api/external-firewalls";

const user = (perms: string[], organisationId = "org_a", orgPerms?: string[]): Principal => ({
	kind: "user",
	userId: `user_${organisationId}`,
	organisationId,
	roleKey: "custom",
	permissions: new Set(perms),
	...(orgPerms ? { organisationPermissions: new Set(orgPerms) } : {}),
});
const MANAGER = ["collector.read", "collector.enroll", "collector.policy"];

const call = (handler: unknown, url: string, init: RequestInit = {}, params: Record<string, string> = {}) =>
	(handler as (r: Request, c: unknown) => Promise<Response>)(new Request(url, { headers: { "content-type": "application/json" }, ...init }), { params: Promise.resolve(params) });
const create = (body: unknown) => call(createPOST, BASE, { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) });
const cfBody = (over: Record<string, unknown> = {}) => ({ name: "Edge", provider: "cloudflare", config: { zoneId: ZONE }, secret: TOKEN, environmentIds: ["db_a"], ...over });

beforeAll(() => {
	process.env.SHIELD360_VAULT_ENCRYPTION_KEY = "unit-test-encryption-key";
});
beforeEach(() => {
	jest.clearAllMocks();
	resetDb();
	principal = user(MANAGER);
});

describe("permissions", () => {
	it("needs collector.read to list and collector.manage to attach", async () => {
		principal = null;
		expect((await call(listGET, BASE)).status).toBe(401);
		principal = user([]);
		expect((await call(listGET, BASE)).status).toBe(403);
		principal = user(["collector.read"]);
		const list = await call(listGET, BASE);
		expect(list.status).toBe(200);
		expect((await list.json()).canManage).toBe(false);
		expect((await create(cfBody())).status).toBe(403);
		expect(mockPrisma.externalFirewall.rows).toHaveLength(0);
	});

	it("checks the organization role alone: a project role cannot grant it", async () => {
		principal = user(MANAGER, "org_a", ["collector.read"]);
		expect((await create(cfBody())).status).toBe(403);
		principal = user(["collector.read"], "org_a", MANAGER);
		expect((await create(cfBody())).status).toBe(201);
	});

	it("refuses every change route without collector.manage", async () => {
		const fw = await mockPrisma.externalFirewall.create({ data: { organisationId: "org_a", name: "x", provider: "cloudflare", config: { zoneId: ZONE } } });
		principal = user(["collector.read"]);
		const p = { id: fw.id };
		expect((await call(onePATCH, `${BASE}/${fw.id}`, { method: "PATCH", body: JSON.stringify(cfBody()) }, p)).status).toBe(403);
		expect((await call(oneDELETE, `${BASE}/${fw.id}`, { method: "DELETE" }, p)).status).toBe(403);
		expect((await call(testPOST, `${BASE}/${fw.id}/test`, { method: "POST" }, p)).status).toBe(403);
		expect((await call(syncPOST, `${BASE}/${fw.id}/sync`, { method: "POST", body: "{}" }, p)).status).toBe(403);
		expect(testFirewall).not.toHaveBeenCalled();
		expect(syncFirewall).not.toHaveBeenCalled();
		expect(mockPrisma.externalFirewall.rows).toHaveLength(1);
	});
});

describe("attaching", () => {
	it("stores the secret encrypted, never returns or audits it, and attaches environments", async () => {
		const res = await create(cfBody());
		expect(res.status).toBe(201);
		const text = await res.text();
		expect(text).not.toContain(TOKEN);
		const { firewall } = JSON.parse(text);
		expect(firewall).toMatchObject({ name: "Edge", provider: "cloudflare", hasSecret: true, status: "unchecked", environments: [{ id: "db_a", name: "production", projectName: "Shop" }] });
		const row = mockPrisma.externalFirewall.rows[0];
		expect(row.secretEncrypted).toMatch(/^enc:v1:/);
		expect(row.secretEncrypted).not.toContain(TOKEN);
		expect(JSON.stringify(audit.mock.calls)).not.toContain(TOKEN);
		expect(audit.mock.calls.map((c) => c[0].action)).toContain("external_firewall.create");
		expect(JSON.stringify(await (await call(listGET, BASE)).json())).not.toContain(TOKEN);
	});

	it("gives AWS firewalls an external id and no secret", async () => {
		const res = await create({ name: "WAF", provider: "aws_waf", config: { region: "eu-west-1", roleArn: "arn:aws:iam::123456789012:role/S", scope: "REGIONAL", webAclName: "main", webAclId: "acl-1" } });
		expect(res.status).toBe(201);
		const { firewall } = await res.json();
		expect(firewall.externalId).toMatch(/^shield360-org_a-[a-f0-9]{24}$/);
		expect(firewall.hasSecret).toBe(false);
	});

	it("refuses malformed JSON, bad fields and another organization's environments", async () => {
		expect((await create("{not json")).status).toBe(400);
		const bad = await create(cfBody({ config: { zoneId: "x" } }));
		expect(bad.status).toBe(400);
		expect(await bad.json()).toMatchObject({ field: "zoneId", problem: "invalid" });
		const foreign = await create(cfBody({ environmentIds: ["db_b"] }));
		expect(foreign.status).toBe(400);
		expect(mockPrisma.externalFirewall.rows).toHaveLength(0);
	});
});

describe("one firewall", () => {
	async function seed(organisationId = "org_a") {
		principal = user(MANAGER, organisationId);
		const res = await create(cfBody({ environmentIds: [organisationId === "org_a" ? "db_a" : "db_b"] }));
		principal = user(MANAGER);
		return (await res.json()).firewall as { id: string };
	}

	it("refuses invalid ids and hides another organization's firewall", async () => {
		const theirs = await seed("org_b");
		for (const [handler, method] of [
			[oneGET, "GET"],
			[onePATCH, "PATCH"],
			[oneDELETE, "DELETE"],
			[testPOST, "POST"],
			[rulesGET, "GET"],
		] as const) {
			const body = method === "PATCH" ? JSON.stringify(cfBody()) : undefined;
			expect((await call(handler, `${BASE}/x`, { method, body }, { id: "../etc" })).status).toBe(400);
			expect((await call(handler, `${BASE}/${theirs.id}`, { method, body }, { id: theirs.id })).status).toBe(404);
		}
		expect((await call(syncPOST, `${BASE}/${theirs.id}/sync`, { method: "POST", body: "{}" }, { id: theirs.id })).status).toBe(404);
		expect(testFirewall).not.toHaveBeenCalled();
		expect(mockPrisma.externalFirewall.rows).toHaveLength(1);
	});

	it("updates without the secret (kept) and refuses malformed JSON", async () => {
		const fw = await seed();
		const before = mockPrisma.externalFirewall.rows[0].secretEncrypted;
		const res = await call(onePATCH, `${BASE}/${fw.id}`, { method: "PATCH", body: JSON.stringify({ name: "Renamed", config: { zoneId: ZONE }, environmentIds: [] }) }, { id: fw.id });
		expect(res.status).toBe(200);
		expect((await res.json()).firewall).toMatchObject({ name: "Renamed", environments: [] });
		expect(mockPrisma.externalFirewall.rows[0].secretEncrypted).toBe(before);
		expect((await call(onePATCH, `${BASE}/${fw.id}`, { method: "PATCH", body: "{" }, { id: fw.id })).status).toBe(400);
	});

	it("tests, reads rules and syncs through the service, auditing the outcome", async () => {
		const fw = await seed();
		testFirewall.mockResolvedValue({ ok: false, code: "forbidden", detail: "AccessDenied" });
		const tested = await call(testPOST, `${BASE}/${fw.id}/test`, { method: "POST" }, { id: fw.id });
		expect(await tested.json()).toEqual({ ok: false, code: "forbidden", detail: "AccessDenied" });
		readRemoteRules.mockResolvedValue({ ok: false, code: "unavailable", detail: null });
		expect((await call(rulesGET, `${BASE}/${fw.id}/rules`, {}, { id: fw.id })).status).toBe(502);
		expect((await call(syncPOST, `${BASE}/${fw.id}/sync`, { method: "POST", body: "{bad" }, { id: fw.id })).status).toBe(400);
		expect((await call(syncPOST, `${BASE}/${fw.id}/sync`, { method: "POST", body: JSON.stringify({ apply: "yes" }) }, { id: fw.id })).status).toBe(400);
		syncFirewall.mockResolvedValue({ ok: true, add: [{ key: "k", label: "l" }], remove: [], failed: [], applied: true });
		const synced = await call(syncPOST, `${BASE}/${fw.id}/sync`, { method: "POST", body: JSON.stringify({ apply: true }) }, { id: fw.id });
		expect(synced.status).toBe(200);
		expect(syncFirewall).toHaveBeenLastCalledWith(expect.objectContaining({ id: fw.id }), { apply: true });
		const actions = audit.mock.calls.map((c) => c[0].action);
		expect(actions).toEqual(expect.arrayContaining(["external_firewall.test", "external_firewall.sync"]));
		syncFirewall.mockResolvedValue({ ok: false, locked: true, add: [], remove: [], failed: [], applied: false });
		expect((await call(syncPOST, `${BASE}/${fw.id}/sync`, { method: "POST", body: JSON.stringify({ apply: true }) }, { id: fw.id })).status).toBe(409);
	});

	it("takes Shield360's rules off before removing, keeps the firewall when that fails", async () => {
		const fw = await seed();
		await mockPrisma.externalFirewallEntry.create({ data: { firewallId: fw.id, key: "0123456789abcdef", actorKind: "ip", actorValue: "203.0.113.7", action: "block", sources: ["block:b1"], status: "applied" } });
		syncFirewall.mockResolvedValue({ ok: false, code: "unavailable", add: [], remove: [{ ref: "r", name: "n" }], failed: [{ key: "0123456789abcdef", code: "unavailable", detail: null }], applied: true });
		const kept = await call(oneDELETE, `${BASE}/${fw.id}`, { method: "DELETE" }, { id: fw.id });
		expect(kept.status).toBe(409);
		expect(mockPrisma.externalFirewall.rows).toHaveLength(1);
		expect(mockPrisma.externalFirewallEntry.rows[0]).toMatchObject({ sources: [], status: "removing" });
		const gone = await call(oneDELETE, `${BASE}/${fw.id}?keepRules=1`, { method: "DELETE" }, { id: fw.id });
		expect(gone.status).toBe(200);
		expect(mockPrisma.externalFirewall.rows).toHaveLength(0);
	});
});
