/**
 * @jest-environment node
 *
 * SHIELD: our networks routes (app/api/security/networks): the authorization
 * boundary.
 *   - Reading needs the live map's permission (compliance.dataprotection.view);
 *     every change needs collector.manage, and a refusal changes nothing.
 *   - The organization is the session environment's; an environment of
 *     another organization is refused, and another organization's entry is
 *     not found.
 *   - Malformed JSON, a bad name and a bad or whole-family CIDR are 400s.
 *   - The caller's address comes from the trusted proxy hop, not the
 *     leftmost X-Forwarded-For entry a client wrote.
 *   - Changes are audited.
 */

const { model } = require("../../../fixtures/alerts-db.js");

const mockDb: Record<string, any> = {};
function resetDb() {
	for (const name of ["organisationNetwork", "auditEvent"]) {
		mockDb[name] = model(name, { defaults: () => ({ createdAt: new Date() }), unique: name === "organisationNetwork" ? [["organisationId", "cidr"]] : [] });
	}
	mockDb.databaseConfig = {
		findUnique: async ({ where }: any) =>
			({ db_a: { id: "db_a", projectId: "proj_a", project: { organisationId: "org_a" } }, db_b: { id: "db_b", projectId: "proj_b", project: { organisationId: "org_b" } } })[where.id as string] ?? null,
	};
}
resetDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
const requireRouteAccess = jest.fn();
jest.mock("@/lib/access/route-access", () => ({
	requireRouteAccess: (...a: unknown[]) => requireRouteAccess(...a),
	withRouteAccess: (access: string, handler: (r: Request, c: unknown) => Promise<Response>, options?: unknown) => async (r: Request, c: unknown) => {
		const denied = await requireRouteAccess(access, r, options);
		return denied ?? handler(r, c);
	},
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
const principal = { userId: "user_admin", organisationId: "org_a", permissions: ["*"] };
const mockPermissions = { currentPrincipal: jest.fn(async () => principal), allows: jest.fn(() => true) };
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: (...a: unknown[]) => (mockPermissions.currentPrincipal as any)(...a),
	allows: (...a: unknown[]) => (mockPermissions.allows as any)(...a),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_admin", organisationId: "org_a" })),
	organisationOfConfig: jest.fn(async () => "org_a"),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as Nets from "@/app/api/security/networks/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const BASE = "https://app.shield360.ai/api/security/networks";
type Handler = (r: Request, c: unknown) => Promise<Response>;
const req = (method: string, path = "", body?: unknown, headers: Record<string, string> = {}) =>
	new Request(`${BASE}${path}`, { method, headers: { "content-type": "application/json", ...headers }, ...(body === undefined ? {} : { body: typeof body === "string" ? body : JSON.stringify(body) }) });
const call = (h: unknown, r: Request) => (h as Handler)(r, { params: {} });
const audited = () => mocked(writeAuditEvent).mock.calls.map((c) => (c[0] as { action: string }).action);

beforeEach(() => {
	resetDb();
	jest.clearAllMocks();
	delete process.env.SHIELD360_TRUSTED_PROXY_HOPS;
	requireRouteAccess.mockResolvedValue(null);
	mockPermissions.currentPrincipal.mockResolvedValue(principal);
	mockPermissions.allows.mockReturnValue(true);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_a" }]);
});

describe("our networks routes", () => {
	it("reads with the live map's permission and changes with collector.manage", async () => {
		await call(Nets.GET, req("GET"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("compliance.dataprotection.view", expect.anything(), { requireDbConfig: true });
		await call(Nets.POST, req("POST", "", { name: "Office", cidr: "203.0.113.0/24" }));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
		await call(Nets.DELETE, req("DELETE", "?id=x"));
		expect(requireRouteAccess).toHaveBeenLastCalledWith("collector.manage", expect.anything());
	});

	it("changes nothing when refused", async () => {
		requireRouteAccess.mockResolvedValue(Response.json({ err: "no" }, { status: 403 }));
		expect((await call(Nets.POST, req("POST", "", { name: "Office", cidr: "203.0.113.0/24" }))).status).toBe(403);
		expect(mockDb.organisationNetwork.rows).toHaveLength(0);
	});

	it("adds, lists and removes the organization's own networks, audited", async () => {
		const added = await call(Nets.POST, req("POST", "", { name: " Office ", cidr: "203.0.113.0/24" }));
		expect(added.status).toBe(201);
		expect(mockDb.organisationNetwork.rows[0]).toEqual(expect.objectContaining({ organisationId: "org_a", name: "Office", cidr: "203.0.113.0/24", createdByUserId: "user_admin" }));
		const home = await call(Nets.POST, req("POST", "", { name: "Home", cidr: "198.51.100.7" }));
		expect(((await home.json()) as { data: { cidr: string } }).data.cidr).toBe("198.51.100.7/32");
		const list = (await (await call(Nets.GET, req("GET"))).json()) as { data: { networks: { name: string }[]; can: { manage: boolean } } };
		expect(list.data.networks.map((n) => n.name)).toEqual(["Home", "Office"]);
		expect(list.data.can.manage).toBe(true);
		const id = mockDb.organisationNetwork.rows[0].id;
		expect((await call(Nets.DELETE, req("DELETE", `?id=${id}`))).status).toBe(200);
		expect(mockDb.organisationNetwork.rows).toHaveLength(1);
		expect(audited()).toEqual(expect.arrayContaining(["security.our_networks.add", "security.our_networks.remove"]));
	});

	it("returns 400 for malformed JSON, a bad name and a bad or whole-family network", async () => {
		expect((await call(Nets.POST, req("POST", "", "{not json"))).status).toBe(400);
		expect((await call(Nets.POST, req("POST", "", { name: "", cidr: "203.0.113.0/24" }))).status).toBe(400);
		expect((await call(Nets.POST, req("POST", "", { name: "x".repeat(65), cidr: "203.0.113.0/24" }))).status).toBe(400);
		for (const cidr of ["203.0.113.0/33", "not-an-ip", "0.0.0.0/0", "::/0", "203.0.113.0/24' OR 1=1"]) expect((await call(Nets.POST, req("POST", "", { name: "Bad", cidr }))).status).toBe(400);
		expect((await call(Nets.DELETE, req("DELETE", "?id=../../x"))).status).toBe(400);
		expect(mockDb.organisationNetwork.rows).toHaveLength(0);
	});

	it("refuses an environment of another organization and cannot reach another organization's entry", async () => {
		const other = await mockDb.organisationNetwork.create({ data: { organisationId: "org_b", name: "Theirs", cidr: "192.0.2.0/24" } });
		expect((await call(Nets.DELETE, req("DELETE", `?id=${other.id}`))).status).toBe(404);
		const listed = (await (await call(Nets.GET, req("GET"))).json()) as { data: { networks: unknown[] } };
		expect(listed.data.networks).toHaveLength(0);
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_admin", databaseConfigId: "db_b" }]);
		expect((await call(Nets.GET, req("GET"))).status).toBe(403);
		expect((await call(Nets.POST, req("POST", "", { name: "Office", cidr: "203.0.113.0/24" }))).status).toBe(403);
		expect(mockDb.organisationNetwork.rows).toHaveLength(1);
	});

	it("takes the caller's address from the trusted proxy hop, never the client-written entry", async () => {
		const res = await call(Nets.GET, req("GET", "", undefined, { "x-forwarded-for": "6.6.6.6, 198.51.100.7" }));
		const body = (await res.json()) as { data: { you: { address: string; cidr: string } } };
		expect(body.data.you).toEqual({ address: "198.51.100.7", cidr: "198.51.100.7/32" });
	});

	it("says a role without collector.manage cannot change the list", async () => {
		mockPermissions.allows.mockReturnValue(false);
		const body = (await (await call(Nets.GET, req("GET"))).json()) as { data: { can: { manage: boolean } } };
		expect(body.data.can.manage).toBe(false);
	});
});
