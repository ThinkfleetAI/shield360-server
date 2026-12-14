/**
 * @jest-environment node
 *
 * SHIELD: managed services — what the resolver gives a provider's staff
 * member: the provider role's grants while their grant is current and this
 * organisation's, nothing after, and nothing at all through an API key.
 */
const mockState: { membership: Record<string, unknown> | null } = { membership: null };
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "user_1", email: "ana@shield360.ai" })) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		organisationUser: {
			findFirst: jest.fn(async () => mockState.membership),
			findUnique: jest.fn(async () => mockState.membership),
		},
		databaseConfig: { findUnique: jest.fn(async () => ({ projectId: "proj_a", project: { organisationId: "org_a" } })) },
		role: { findUnique: jest.fn(async () => null) },
		project: { findFirst: jest.fn(async () => null) },
	},
}));

import { currentPrincipal, principalForBoundConfig } from "@/lib/rbac/permissions";
import { permissionsForUserInOrganisation } from "@/lib/rbac/organisation";
import { PROVIDER_PERMISSIONS } from "@/lib/rbac/catalog";

const membership = (grant: Record<string, unknown> | null) => ({
	organisationId: "org_a",
	roleId: null,
	role: "provider",
	currentProjectId: "proj_a",
	projects: [],
	accessExpiresAt: null,
	scopeDatabaseConfigId: null,
	providerGrant: grant,
});
const grant = (over: Record<string, unknown> = {}) => ({
	id: "grant_1",
	organisationId: "org_a",
	providerKey: "shield360",
	expiresAt: new Date(Date.now() + 86_400_000),
	revokedAt: null,
	...over,
});

describe("a provider's staff member", () => {
	it("holds exactly the provider role's grants while the grant is current", async () => {
		mockState.membership = membership(grant());
		const principal = await currentPrincipal();
		expect(principal?.roleKey).toBe("provider");
		expect(Array.from(principal!.permissions).sort()).toEqual([...PROVIDER_PERMISSIONS].sort());
		expect(principal!.provider).toEqual(expect.objectContaining({ key: "shield360", grantId: "grant_1", ended: false }));
	});

	it("holds nothing once revoked or expired, without a grant, or with another organization's", async () => {
		for (const g of [grant({ revokedAt: new Date() }), grant({ expiresAt: new Date(Date.now() - 1) }), null, grant({ organisationId: "org_x" })]) {
			mockState.membership = membership(g);
			const principal = await currentPrincipal();
			expect(principal!.permissions.size).toBe(0);
			expect(principal!.provider!.ended).toBe(true);
		}
	});

	it("is nobody through an API key or any other bound sign-in", async () => {
		mockState.membership = membership(grant());
		expect(await principalForBoundConfig("api_key", "user_1", "cfg_a")).toBeNull();
		expect(await principalForBoundConfig("user", "user_1", "cfg_a")).toBeNull();
	});

	it("holds nothing when asked about outside a signed-in request", async () => {
		mockState.membership = membership(grant());
		expect(await permissionsForUserInOrganisation("user_1", "org_a")).toBeNull();
	});
});
