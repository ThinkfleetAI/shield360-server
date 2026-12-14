import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: Organisation → Security routes. The organisation is always the
 * caller's own; changing sign-in needs the permission that manages members,
 * held by a signed-in person (never an API key); malformed JSON is a 400; a
 * domain or token of another organisation is never found; a SCIM token is
 * returned once and only its hash is stored or audited.
 */
const prisma = {
	organisationSsoDomain: { findFirst: jest.fn(), findUnique: jest.fn(), count: jest.fn(), create: jest.fn(), delete: jest.fn(), update: jest.fn() },
	organisationSsoConfig: { findUnique: jest.fn(async () => null), upsert: jest.fn() },
	scimToken: { updateMany: jest.fn(), create: jest.fn() },
	$transaction: jest.fn(async (ops: Promise<unknown>[]) => Promise.all(ops)),
};
const principal = { current: null as null | Record<string, unknown>, allowed: true };

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: prisma }));
jest.mock("@/lib/access/route-access", () => ({ withRouteAccess: (_key: string, handler: unknown) => handler }));
jest.mock("@/lib/rbac/permissions", () => ({
	currentPrincipal: jest.fn(async () => principal.current),
	allowsOrganisationWide: jest.fn(() => principal.allowed),
}));
jest.mock("@/lib/audit/route", () => ({ recordAuditEvent: jest.fn(async () => undefined) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));

import { DELETE as REMOVE_DOMAIN } from "@/app/api/organisation/sso/domains/[id]/route";
import { POST as VERIFY_DOMAIN } from "@/app/api/organisation/sso/domains/[id]/verify/route";
import { POST as ADD_DOMAIN } from "@/app/api/organisation/sso/domains/route";
import { PUT } from "@/app/api/organisation/sso/route";
import { POST as NEW_TOKEN } from "@/app/api/organisation/scim/tokens/route";
import { recordAuditEvent } from "@/lib/audit/route";

const ADMIN = { kind: "user", userId: "admin-1", organisationId: "org-acme", permissions: new Set(), roleKey: "admin" };
const json = (body: string) => new Request("https://app.shield360.test/api/organisation/sso", { method: "PUT", body, headers: { "Content-Type": "application/json" } });
const params = (id: string) => ({ params: { id } });

beforeEach(() => {
	jest.clearAllMocks();
	principal.current = ADMIN;
	principal.allowed = true;
});

describe("who may change sign-in", () => {
	it("answers malformed JSON with 400", async () => {
		expect((await PUT(json("{oops"))).status).toBe(400);
		expect((await ADD_DOMAIN(json("not json"))).status).toBe(400);
	});

	it("refuses a role without the permission to manage members", async () => {
		principal.allowed = false;
		expect((await PUT(json(JSON.stringify({ enforceSso: true })))).status).toBe(403);
		expect(prisma.organisationSsoConfig.upsert).not.toHaveBeenCalled();
	});

	it("refuses an API key, whatever its creator may do", async () => {
		principal.current = { ...ADMIN, kind: "api_key" };
		expect((await PUT(json(JSON.stringify({ samlEnabled: false })))).status).toBe(403);
		expect((await NEW_TOKEN(new Request("https://x/api/organisation/scim/tokens", { method: "POST" }))).status).toBe(403);
	});

	it("refuses somebody signed out", async () => {
		principal.current = null;
		expect((await PUT(json("{}"))).status).toBe(401);
	});

	it("will not require SSO before SAML is set up", async () => {
		const res = await PUT(json(JSON.stringify({ enforceSso: true })));
		expect(res.status).toBe(400);
	});

	it("will not turn SAML on without metadata", async () => {
		const res = await PUT(json(JSON.stringify({ samlEnabled: true })));
		expect(res.status).toBe(400);
		expect(prisma.organisationSsoConfig.upsert).not.toHaveBeenCalled();
	});
});

describe("domains", () => {
	it("refuses a domain another organization has claimed", async () => {
		prisma.organisationSsoDomain.findUnique.mockResolvedValue({ id: "d-other" });
		expect((await ADD_DOMAIN(json(JSON.stringify({ domain: "victim.test" })))).status).toBe(409);
		expect(prisma.organisationSsoDomain.create).not.toHaveBeenCalled();
	});

	it("never finds another organization's domain to verify or remove", async () => {
		prisma.organisationSsoDomain.findFirst.mockResolvedValue(null);
		expect((await VERIFY_DOMAIN(json("{}"), routeContext(params("d-other")))).status).toBe(404);
		expect((await REMOVE_DOMAIN(json("{}"), routeContext(params("d-other")))).status).toBe(404);
		for (const [args] of prisma.organisationSsoDomain.findFirst.mock.calls) {
			expect(args.where).toEqual({ id: "d-other", organisationId: "org-acme" });
		}
		expect(prisma.organisationSsoDomain.delete).not.toHaveBeenCalled();
	});
});

describe("SCIM tokens", () => {
	it("returns a new token once, stores only its hash, revokes the old ones and audits without it", async () => {
		prisma.scimToken.updateMany.mockResolvedValue({ count: 1 });
		prisma.scimToken.create.mockResolvedValue({ id: "tok-2" });
		const res = await NEW_TOKEN(new Request("https://x/api/organisation/scim/tokens", { method: "POST" }));
		expect(res.status).toBe(201);
		const { data } = await res.json();
		expect(data.token).toMatch(/^s360_scim_[A-Za-z0-9_-]{43}$/);
		expect(data.revoked).toBe(1);

		const stored = prisma.scimToken.create.mock.calls[0][0].data;
		expect(stored.organisationId).toBe("org-acme");
		expect(stored.tokenHash).toMatch(/^[0-9a-f]{64}$/);
		expect(JSON.stringify(stored)).not.toContain(data.token);
		expect(prisma.scimToken.updateMany).toHaveBeenCalledWith({ where: { organisationId: "org-acme", revokedAt: null }, data: { revokedAt: expect.any(Date) } });
		expect(JSON.stringify((recordAuditEvent as jest.Mock).mock.calls)).not.toContain(data.token);
	});
});
