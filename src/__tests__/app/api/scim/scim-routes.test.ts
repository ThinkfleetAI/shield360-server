import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: SCIM 2.0 — the security boundary of /api/scim/v2. The bearer token
 * (hashed at rest, compared in constant time) is the only thing that names an
 * organisation; a resource of another organisation is never found; writes are
 * rate limited, parse JSON safely, respect a closing organisation and are
 * audited without the token; deactivation goes through deprovisioning.
 */
import { createHash } from "crypto";

// jest.response-polyfill.ts installs a Response with status and json only;
// these routes also set headers (Retry-After, Location, the SCIM media type).
class FetchResponse {
	status: number;
	headers: Headers;
	private readonly body: unknown;

	constructor(body?: unknown, init: { status?: number; headers?: HeadersInit } = {}) {
		this.status = init.status ?? 200;
		this.headers = new Headers(init.headers);
		this.body = body ?? null;
	}

	get ok() {
		return this.status >= 200 && this.status < 300;
	}

	static json(body: unknown, init: { status?: number; headers?: HeadersInit } = {}) {
		const headers = new Headers(init.headers);
		if (!headers.has("content-type")) headers.set("content-type", "application/json");
		return new FetchResponse(JSON.stringify(body), { ...init, headers });
	}

	static redirect(url: string, status = 302) {
		return new FetchResponse(null, { status, headers: { location: url } });
	}

	async text() {
		return typeof this.body === "string" ? this.body : this.body === null ? "" : JSON.stringify(this.body);
	}

	async json() {
		return typeof this.body === "string" ? JSON.parse(this.body) : this.body;
	}
}

function installFetchResponse() {
	(globalThis as { Response: unknown }).Response = FetchResponse;
}

installFetchResponse();

const TOKEN = ["s360", "scim", "A".repeat(43)].join("_");
const HASH = createHash("sha256").update(TOKEN).digest("hex");
const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_USER_ID = "22222222-2222-4222-8222-222222222222";

const prisma = {
	scimToken: { findUnique: jest.fn(), update: jest.fn(async () => ({})) },
	scimUser: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn(), findUnique: jest.fn() },
	scimGroup: { findFirst: jest.fn(), findMany: jest.fn(), count: jest.fn(), create: jest.fn(), update: jest.fn(), delete: jest.fn() },
	scimGroupMember: { findMany: jest.fn(async () => []), deleteMany: jest.fn(), createMany: jest.fn() },
	user: { findUnique: jest.fn() },
	organisationUser: { findMany: jest.fn() },
	organisationSsoDomain: { findUnique: jest.fn() },
	organisationSsoConfig: { findUnique: jest.fn(async () => null) },
};
const limiter = { consume: jest.fn() };

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: prisma }));
jest.mock("@/lib/ratelimit/limiter", () => ({ getLimiter: () => limiter }));
jest.mock("@/lib/audit/record", () => ({
	writeAuditEvent: jest.fn(async () => undefined),
	outcomeOf: (status: number) => (status === 401 || status === 403 ? "denied" : status < 400 ? "success" : "failed"),
}));
jest.mock("@/lib/offboarding/lifecycle", () => ({ isOrganisationReadOnly: jest.fn(async () => false) }));
jest.mock("@/lib/licensing/enforcement", () => ({ withLicensedChange: (handler: unknown) => handler }));
jest.mock("@/lib/sso/membership", () => ({
	ensureMembership: jest.fn(async () => ({ status: "created" })),
	deprovisionMember: jest.fn(async () => ({ status: "removed", revokedApiKeys: 1, sessionsRevoked: true })),
	isProtectedMember: jest.fn(async () => false),
}));
jest.mock("@/lib/scim/roles", () => ({ syncScimRoles: jest.fn(async () => 0) }));
jest.mock("@/lib/user", () => ({ createFederatedUser: jest.fn(async ({ email }: { email: string }) => ({ id: `new:${email}` })) }));

import * as GroupItem from "@/app/api/scim/v2/Groups/[id]/route";
import * as Users from "@/app/api/scim/v2/Users/route";
import * as UserItem from "@/app/api/scim/v2/Users/[id]/route";
import * as Config from "@/app/api/scim/v2/ServiceProviderConfig/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { isOrganisationReadOnly } from "@/lib/offboarding/lifecycle";
import { deprovisionMember, isProtectedMember } from "@/lib/sso/membership";
import { syncScimRoles } from "@/lib/scim/roles";

const BASE = "https://app.shield360.test/api/scim/v2";
const req = (path: string, init: RequestInit & { token?: string | null } = {}) => {
	const headers = new Headers(init.headers);
	const token = init.token === undefined ? TOKEN : init.token;
	if (token) headers.set("Authorization", `Bearer ${token}`);
	if (init.body) headers.set("Content-Type", "application/scim+json");
	return new Request(`${BASE}${path}`, { ...init, headers });
};
const row = (overrides: Record<string, unknown> = {}) => ({
	id: USER_ID,
	organisationId: "org-acme",
	userId: "u1",
	userName: "ana@acme.test",
	externalId: null,
	givenName: "Ana",
	familyName: "Lima",
	displayName: null,
	active: true,
	createdAt: new Date(),
	updatedAt: new Date(),
	user: { email: "ana@acme.test" },
	groups: [],
	...overrides,
});
const params = (id: string) => ({ params: { id } });

beforeEach(() => {
	jest.clearAllMocks();
	process.env.NEXTAUTH_URL = "https://app.shield360.test";
	limiter.consume.mockResolvedValue({ allowed: true, remaining: 10, resetMs: 1000 });
	prisma.scimToken.findUnique.mockImplementation(async ({ where }: { where: { tokenHash: string } }) =>
		where.tokenHash === HASH ? { id: "tok-1", organisationId: "org-acme", tokenHash: HASH, hint: "AAAA", revokedAt: null, lastUsedAt: new Date() } : null
	);
	(isOrganisationReadOnly as jest.Mock).mockResolvedValue(false);
	(isProtectedMember as jest.Mock).mockResolvedValue(false);
});

describe("authentication", () => {
	it("refuses a request with no token, a wrong token or a revoked one", async () => {
		expect((await Users.GET(req("/Users", { token: null }), {} as never)).status).toBe(401);
		expect((await Users.GET(req("/Users", { token: ["s360", "scim", "B".repeat(43)].join("_") }), {} as never)).status).toBe(401);
		expect((await Users.GET(req("/Users", { token: "not-a-scim-token" }), {} as never)).status).toBe(401);
		prisma.scimToken.findUnique.mockResolvedValue({ id: "tok-1", organisationId: "org-acme", tokenHash: HASH, hint: "AAAA", revokedAt: new Date(), lastUsedAt: null });
		expect((await Users.GET(req("/Users"), {} as never)).status).toBe(401);
	});

	it("looks the token up by its hash, never by the token itself", async () => {
		prisma.scimUser.count.mockResolvedValue(0);
		prisma.scimUser.findMany.mockResolvedValue([]);
		await Users.GET(req("/Users"), {} as never);
		expect(prisma.scimToken.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { tokenHash: HASH } }));
		expect(JSON.stringify(prisma.scimToken.findUnique.mock.calls)).not.toContain(TOKEN);
	});

	it("protects the discovery endpoints too", async () => {
		expect((await Config.GET(req("/ServiceProviderConfig", { token: null }), {} as never)).status).toBe(401);
		const res = await Config.GET(req("/ServiceProviderConfig"), {} as never);
		expect(res.status).toBe(200);
		expect(res.headers.get("content-type")).toContain("application/scim+json");
	});

	it("rate limits, with Retry-After", async () => {
		limiter.consume.mockResolvedValue({ allowed: false, remaining: 0, resetMs: 30_000 });
		const res = await Users.GET(req("/Users"), {} as never);
		expect(res.status).toBe(429);
		expect(res.headers.get("retry-after")).toBe("30");
	});
});

describe("organization isolation", () => {
	it("scopes every lookup to the token's organization", async () => {
		prisma.scimUser.findFirst.mockResolvedValue(null);
		const res = await UserItem.GET(req(`/Users/${OTHER_USER_ID}`), routeContext(params(OTHER_USER_ID)));
		expect(res.status).toBe(404);
		expect(prisma.scimUser.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: OTHER_USER_ID, organisationId: "org-acme" } }));
	});

	it("filters within the organization and refuses filters it does not support", async () => {
		prisma.scimUser.count.mockResolvedValue(1);
		prisma.scimUser.findMany.mockResolvedValue([row()]);
		const ok = await Users.GET(req(`/Users?filter=${encodeURIComponent('userName eq "ana@acme.test"')}`), {} as never);
		expect(ok.status).toBe(200);
		const body = await ok.json();
		expect(body.totalResults).toBe(1);
		expect(body.Resources[0]).toMatchObject({ userName: "ana@acme.test", active: true });
		expect(prisma.scimUser.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: { organisationId: "org-acme", userName: { equals: "ana@acme.test", mode: "insensitive" } } })
		);
		expect((await Users.GET(req(`/Users?filter=${encodeURIComponent('emails co "@"')}`), {} as never)).status).toBe(400);
		expect((await Users.GET(req(`/Users?filter=${encodeURIComponent('userName eq "a" or userName pr')}`), {} as never)).status).toBe(400);
	});

	it("will not add a member from another organization to a group", async () => {
		prisma.scimGroup.findFirst.mockResolvedValue({ id: USER_ID, organisationId: "org-acme", displayName: "Security", externalId: null, createdAt: new Date(), updatedAt: new Date(), members: [] });
		prisma.scimUser.count.mockResolvedValue(0);
		const res = await GroupItem.PATCH(
			req(`/Groups/${USER_ID}`, {
				method: "PATCH",
				body: JSON.stringify({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "add", path: "members", value: [{ value: OTHER_USER_ID }] }] }),
			}),
			routeContext(params(USER_ID))
		);
		expect(res.status).toBe(400);
		expect(prisma.scimUser.count).toHaveBeenCalledWith({ where: { organisationId: "org-acme", id: { in: [OTHER_USER_ID] } } });
		expect(prisma.scimGroupMember.createMany).not.toHaveBeenCalled();
	});
});

describe("writes", () => {
	it("answers malformed JSON with 400, and audits the attempt", async () => {
		const res = await Users.POST(req("/Users", { method: "POST", body: "{not json" }), {} as never);
		expect(res.status).toBe(400);
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "scim.user.create", outcome: "failed", status: 400 }),
			expect.objectContaining({ actorType: "system", actorId: "tok-1", organisationId: "org-acme" }),
			expect.anything()
		);
	});

	it("refuses writes while the organization is closing", async () => {
		(isOrganisationReadOnly as jest.Mock).mockResolvedValue(true);
		const res = await Users.POST(req("/Users", { method: "POST", body: JSON.stringify({ userName: "a@acme.test" }) }), {} as never);
		expect(res.status).toBe(403);
		expect(prisma.scimUser.create).not.toHaveBeenCalled();
	});

	it("will not link an account that belongs to another organization without a verified domain", async () => {
		prisma.scimUser.findFirst.mockResolvedValue(null);
		prisma.user.findUnique.mockResolvedValue({ id: "victim" });
		prisma.organisationUser.findMany.mockResolvedValue([{ organisationId: "org-victim" }]);
		prisma.organisationSsoDomain.findUnique.mockResolvedValue(null);
		const res = await Users.POST(req("/Users", { method: "POST", body: JSON.stringify({ userName: "ceo@victim.test" }) }), {} as never);
		expect(res.status).toBe(403);
		expect(prisma.scimUser.create).not.toHaveBeenCalled();
	});

	it("will not link an existing account with no memberships without a verified domain", async () => {
		prisma.scimUser.findFirst.mockResolvedValue(null);
		prisma.user.findUnique.mockResolvedValue({ id: "loner" });
		prisma.organisationUser.findMany.mockResolvedValue([]);
		prisma.organisationSsoDomain.findUnique.mockResolvedValue(null);
		const res = await Users.POST(req("/Users", { method: "POST", body: JSON.stringify({ userName: "solo@gmail.test" }) }), {} as never);
		expect(res.status).toBe(403);
		expect(prisma.scimUser.create).not.toHaveBeenCalled();
	});

	it("will not link an account on a domain another organization verified", async () => {
		prisma.scimUser.findFirst.mockResolvedValue(null);
		prisma.user.findUnique.mockResolvedValue({ id: "loner" });
		prisma.organisationUser.findMany.mockResolvedValue([]);
		prisma.organisationSsoDomain.findUnique.mockResolvedValue({ organisationId: "org-other", verifiedAt: new Date() });
		const res = await Users.POST(req("/Users", { method: "POST", body: JSON.stringify({ userName: "a@other.test" }) }), {} as never);
		expect(res.status).toBe(403);
		expect(prisma.scimUser.create).not.toHaveBeenCalled();
	});

	it("will not create an account for an address on an unverified domain", async () => {
		const { createFederatedUser } = jest.requireMock("@/lib/user") as { createFederatedUser: jest.Mock };
		prisma.scimUser.findFirst.mockResolvedValue(null);
		prisma.user.findUnique.mockResolvedValue(null);
		prisma.organisationSsoDomain.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ organisationId: "org-acme", verifiedAt: null });
		for (const userName of ["new@unverified.test", "new@pending.test"]) {
			const res = await Users.POST(req("/Users", { method: "POST", body: JSON.stringify({ userName }) }), {} as never);
			expect(res.status).toBe(403);
		}
		expect(createFederatedUser).not.toHaveBeenCalled();
		expect(prisma.scimUser.create).not.toHaveBeenCalled();
	});

	it("creates or links an account on a domain this organization verified", async () => {
		const { createFederatedUser } = jest.requireMock("@/lib/user") as { createFederatedUser: jest.Mock };
		prisma.scimUser.findFirst.mockResolvedValueOnce(null).mockResolvedValue(row({ userId: "new:new@acme.test", userName: "new@acme.test" }));
		prisma.scimUser.findUnique.mockResolvedValue(null);
		prisma.scimUser.create.mockResolvedValue({ id: USER_ID, userId: "new:new@acme.test" });
		prisma.user.findUnique.mockResolvedValue(null);
		prisma.organisationSsoDomain.findUnique.mockResolvedValue({ organisationId: "org-acme", verifiedAt: new Date() });
		const res = await Users.POST(req("/Users", { method: "POST", body: JSON.stringify({ userName: "new@acme.test" }) }), {} as never);
		expect(res.status).toBe(201);
		expect(createFederatedUser).toHaveBeenCalledWith({ email: "new@acme.test", name: null });
		expect(prisma.organisationSsoDomain.findUnique).toHaveBeenCalledWith(expect.objectContaining({ where: { domain: "acme.test" } }));
	});

	it("deactivates through deprovisioning (Entra's PATCH form) and audits it without the token", async () => {
		prisma.scimUser.findFirst.mockResolvedValueOnce(row()).mockResolvedValueOnce(row({ active: false }));
		const res = await UserItem.PATCH(
			req(`/Users/${USER_ID}`, {
				method: "PATCH",
				body: JSON.stringify({ schemas: ["urn:ietf:params:scim:api:messages:2.0:PatchOp"], Operations: [{ op: "Replace", path: "active", value: "False" }] }),
			}),
			routeContext(params(USER_ID))
		);
		expect(res.status).toBe(200);
		expect((await res.json()).active).toBe(false);
		expect(deprovisionMember).toHaveBeenCalledWith("org-acme", "u1");
		expect(writeAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({ action: "scim.user.deactivate", outcome: "success", targetId: "u1" }),
			expect.anything(),
			expect.anything()
		);
		expect(JSON.stringify((writeAuditEvent as jest.Mock).mock.calls)).not.toContain(TOKEN);
	});

	it("refuses to deactivate or delete the owner or break-glass account", async () => {
		(deprovisionMember as jest.Mock).mockResolvedValueOnce({ status: "protected" });
		prisma.scimUser.findFirst.mockResolvedValue(row());
		const patched = await UserItem.PATCH(
			req(`/Users/${USER_ID}`, { method: "PATCH", body: JSON.stringify({ Operations: [{ op: "replace", value: { active: false } }] }) }),
			routeContext(params(USER_ID))
		);
		expect(patched.status).toBe(400);
		expect(prisma.scimUser.update).not.toHaveBeenCalled();

		(isProtectedMember as jest.Mock).mockResolvedValue(true);
		prisma.scimUser.findFirst.mockResolvedValue(row({ active: false }));
		const deleted = await UserItem.DELETE(req(`/Users/${USER_ID}`, { method: "DELETE" }), routeContext(params(USER_ID)));
		expect(deleted.status).toBe(400);
		expect(prisma.scimUser.delete).not.toHaveBeenCalled();
	});

	it("deletes by deprovisioning first", async () => {
		prisma.scimUser.findFirst.mockResolvedValue(row());
		const res = await UserItem.DELETE(req(`/Users/${USER_ID}`, { method: "DELETE" }), routeContext(params(USER_ID)));
		expect(res.status).toBe(204);
		expect(deprovisionMember).toHaveBeenCalledWith("org-acme", "u1");
		expect(prisma.scimUser.delete).toHaveBeenCalledWith({ where: { id: USER_ID } });
	});

	it("re-applies the role mapping when group membership changes", async () => {
		prisma.scimGroup.findFirst.mockResolvedValue({ id: USER_ID, organisationId: "org-acme", displayName: "Security", externalId: null, createdAt: new Date(), updatedAt: new Date(), members: [] });
		prisma.scimUser.count.mockResolvedValue(1);
		const res = await GroupItem.PATCH(
			req(`/Groups/${USER_ID}`, { method: "PATCH", body: JSON.stringify({ Operations: [{ op: "add", path: "members", value: [{ value: OTHER_USER_ID }] }] }) }),
			routeContext(params(USER_ID))
		);
		expect(res.status).toBe(200);
		expect(prisma.scimGroupMember.createMany).toHaveBeenCalledWith({ data: [{ groupId: USER_ID, scimUserId: OTHER_USER_ID }], skipDuplicates: true });
		expect(syncScimRoles).toHaveBeenCalledWith("org-acme", [OTHER_USER_ID]);
	});
});
