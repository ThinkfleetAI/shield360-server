/**
 * @jest-environment node
 *
 * SHIELD: managed services — granting, changing and revoking a provider's
 * access: one grant per provider at a time; an organisation's own member is
 * never turned into provider staff; somebody without an account gets an
 * invitation; revoking removes everyone at once; an invitation is accepted
 * only while its grant is current and by the provider's own address.
 */
type Row = Record<string, any>;
const store: { users: Row[]; members: Row[]; invites: Row[]; grants: Row[] } = { users: [], members: [], invites: [], grants: [] };
const findMember = (where: Row) =>
	store.members.find((m) => m.organisationId === where.organisationId_userId.organisationId && m.userId === where.organisationId_userId.userId) ?? null;
const mockDb: Row = {
	user: {
		findUnique: jest.fn(async ({ where }: { where: Row }) => store.users.find((u) => (where.email ? u.email === where.email : u.id === where.id)) ?? null),
	},
	organisationUser: {
		findUnique: jest.fn(async ({ where }: { where: Row }) => findMember(where)),
		findFirst: jest.fn(async ({ where }: { where: Row }) =>
			store.members.find((m) => m.providerGrantId === where.providerGrantId && store.users.find((u) => u.id === m.userId)?.email === where.user.email) ?? null
		),
		findMany: jest.fn(async ({ where }: { where: Row }) => store.members.filter((m) => m.providerGrantId === where.providerGrantId)),
		count: jest.fn(async ({ where }: { where: Row }) => store.members.filter((m) => m.providerGrantId === where.providerGrantId).length),
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `ou_${store.members.length}`, createdAt: new Date(), ...data };
			store.members.push(row);
			return row;
		}),
		update: jest.fn(async () => ({})),
	},
	organisationInvitedUser: {
		findUnique: jest.fn(
			async ({ where }: { where: Row }) =>
				store.invites.find((i) => i.organisationId === where.organisationId_email.organisationId && i.email === where.organisationId_email.email) ?? null
		),
		count: jest.fn(async ({ where }: { where: Row }) => store.invites.filter((i) => i.providerGrantId === where.providerGrantId).length),
		create: jest.fn(async ({ data }: { data: Row }) => {
			store.invites.push({ id: `inv_${store.invites.length}`, ...data });
			return { id: "inv" };
		}),
		deleteMany: jest.fn(async ({ where }: { where: Row }) => {
			store.invites = store.invites.filter((i) => !(i.providerGrantId === where.providerGrantId && (!where.email || i.email === where.email)));
			return { count: 1 };
		}),
	},
	providerGrant: {
		findMany: jest.fn(async ({ where }: { where: Row }) =>
			store.grants.filter((g) => g.organisationId === where.organisationId && g.providerKey === where.providerKey && !g.revokedAt && g.expiresAt > where.expiresAt.gt)
		),
		findUnique: jest.fn(async ({ where }: { where: Row }) => store.grants.find((g) => g.id === where.id) ?? null),
		create: jest.fn(async ({ data }: { data: Row }) => {
			const row = { id: `grant_${store.grants.length}`, revokedAt: null, ...data };
			store.grants.push(row);
			return row;
		}),
		update: jest.fn(async ({ where, data }: { where: Row; data: Row }) => Object.assign(store.grants.find((g) => g.id === where.id)!, data)),
	},
	project: { findMany: jest.fn(async () => [{ id: "proj_a" }]) },
	projectUser: { upsert: jest.fn(async () => ({})) },
	databaseConfig: { findMany: jest.fn(async () => [{ id: "cfg_a" }]) },
	databaseConfigUser: { upsert: jest.fn(async () => ({})) },
	$executeRaw: jest.fn(async () => 1),
};
mockDb.$transaction = jest.fn(async (fn: (tx: Row) => unknown) => fn(mockDb));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
jest.mock("@/lib/tenancy/platform-config", () => ({ refusesPlatformConfigLink: jest.fn(async () => false) }));
jest.mock("@/lib/demo/membership", () => ({ refusesDemoUserTarget: jest.fn(() => false) }));
const mockRemoved: string[] = [];
jest.mock("@/lib/organisation", () => ({
	removeOrganisationMemberAsSystem: jest.fn(async (_org: string, userId: string) => {
		mockRemoved.push(userId);
		return { removed: true };
	}),
}));

import { ManagedError, acceptProviderInvitation, createGrant, revokeGrant, updateGrant } from "@/lib/managed/grants";
import { managedProvider } from "@/lib/managed/providers";

const provider = managedProvider("shield360")!;
const inDays = (days: number) => new Date(Date.now() + days * 86_400_000);

beforeEach(() => {
	jest.clearAllMocks();
	store.users = [
		{ id: "staff_1", email: "ana@shield360.ai" },
		{ id: "own_1", email: "own@shield360.ai" },
		{ id: "outsider", email: "eve@customer.example" },
	];
	store.members = [{ id: "ou_own", organisationId: "org_a", userId: "own_1", role: "member", providerGrantId: null }];
	store.invites = [];
	store.grants = [];
	mockRemoved.length = 0;
});

describe("createGrant", () => {
	it("adds staff with an account at once, invites the rest, and links them read-only", async () => {
		const result = await createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["ana@shield360.ai", "new@shield360.ai"] });
		expect(result.staff).toEqual([
			{ email: "ana@shield360.ai", added: true },
			{ email: "new@shield360.ai", added: false },
		]);
		expect(store.members.find((m) => m.userId === "staff_1")).toEqual(expect.objectContaining({ role: "provider", roleId: null, providerGrantId: "grant_0" }));
		expect(store.invites).toEqual([expect.objectContaining({ email: "new@shield360.ai", role: "provider", providerGrantId: "grant_0" })]);
		expect(mockDb.databaseConfigUser.upsert).toHaveBeenCalledWith(
			expect.objectContaining({ create: expect.objectContaining({ canEdit: false, canShare: false, canDelete: false }) })
		);
	});

	it("refuses a second grant for the same provider while one is current", async () => {
		await createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["ana@shield360.ai"] });
		await expect(createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["new@shield360.ai"] })).rejects.toMatchObject({ status: 409 });
	});

	it("never turns one of the organization's own members into provider staff", async () => {
		await expect(createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["own@shield360.ai"] })).rejects.toBeInstanceOf(ManagedError);
		expect(store.members.find((m) => m.userId === "own_1")!.role).toBe("member");
	});
});

describe("updateGrant and revokeGrant", () => {
	it("refuses another organization's grant, and a revoked one", async () => {
		await createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["ana@shield360.ai"] });
		await expect(updateGrant("org_x", "grant_0", "admin_x", { addStaff: [], removeStaff: ["ana@shield360.ai"] })).rejects.toMatchObject({ status: 404 });
		await expect(revokeGrant("org_x", "grant_0", "admin_x")).rejects.toMatchObject({ status: 404 });
		await revokeGrant("org_a", "grant_0", "admin_1");
		await expect(updateGrant("org_a", "grant_0", "admin_1", { expiresAt: inDays(60), addStaff: [], removeStaff: [] })).rejects.toMatchObject({ status: 409 });
	});

	it("revoking marks the grant and removes every member and invitation under it", async () => {
		await createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["ana@shield360.ai", "new@shield360.ai"] });
		const result = await revokeGrant("org_a", "grant_0", "admin_1");
		expect(store.grants[0].revokedAt).toBeInstanceOf(Date);
		expect(store.grants[0].revokedByUserId).toBe("admin_1");
		expect(mockRemoved).toEqual(["staff_1"]);
		expect(store.invites).toHaveLength(0);
		expect(result.removed).toBe(1);
	});

	it("removing a person removes their membership", async () => {
		await createGrant("org_a", "admin_1", { provider, tier: "watch" as const, responseTargets: null, expiresAt: inDays(30), staff: ["ana@shield360.ai"] });
		await updateGrant("org_a", "grant_0", "admin_1", { addStaff: [], removeStaff: ["ana@shield360.ai"] });
		expect(mockRemoved).toEqual(["staff_1"]);
	});
});

describe("acceptProviderInvitation", () => {
	const invitation = (grantId: string | null) => ({ organisationId: "org_a", email: "ana@shield360.ai", providerGrantId: grantId });

	it("makes the membership while the grant is current", async () => {
		store.grants = [{ id: "g1", organisationId: "org_a", providerKey: "shield360", expiresAt: inDays(5), revokedAt: null }];
		expect(await acceptProviderInvitation(invitation("g1"), "staff_1")).toBe("added");
		expect(store.members.find((m) => m.userId === "staff_1")).toEqual(expect.objectContaining({ role: "provider", providerGrantId: "g1" }));
	});

	it("makes nothing once the grant has ended, for another organization's grant, or for an address not the provider's", async () => {
		store.grants = [
			{ id: "revoked", organisationId: "org_a", providerKey: "shield360", expiresAt: inDays(5), revokedAt: new Date() },
			{ id: "expired", organisationId: "org_a", providerKey: "shield360", expiresAt: inDays(-1), revokedAt: null },
			{ id: "theirs", organisationId: "org_x", providerKey: "shield360", expiresAt: inDays(5), revokedAt: null },
			{ id: "g1", organisationId: "org_a", providerKey: "shield360", expiresAt: inDays(5), revokedAt: null },
		];
		for (const id of ["revoked", "expired", "theirs", null]) expect(await acceptProviderInvitation(invitation(id), "staff_1")).toBe("ended");
		expect(await acceptProviderInvitation(invitation("g1"), "outsider")).toBe("ended");
		expect(store.members.some((m) => m.role === "provider")).toBe(false);
	});

	it("leaves an existing member as they are", async () => {
		store.grants = [{ id: "g1", organisationId: "org_a", providerKey: "shield360", expiresAt: inDays(5), revokedAt: null }];
		expect(await acceptProviderInvitation({ ...invitation("g1"), email: "own@shield360.ai" }, "own_1")).toBe("already_member");
		expect(store.members.find((m) => m.userId === "own_1")!.role).toBe("member");
	});
});
