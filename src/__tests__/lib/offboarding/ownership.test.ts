/**
 * @jest-environment node
 */
const mockOrganisationUser = { findUnique: jest.fn(), findFirst: jest.fn() };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { organisationUser: mockOrganisationUser };
	},
}));
const mockUser = jest.fn();
jest.mock("@/lib/session", () => ({ getCurrentUser: () => mockUser() }));

import { currentOrganisationOwner, isOrganisationOwner } from "@/lib/offboarding/ownership";

const membership = (over: Record<string, unknown>) => ({
	role: "member",
	assignedRole: null,
	organisation: { createdByUserId: "someone-else" },
	...over,
});

beforeEach(() => jest.clearAllMocks());

describe("isOrganisationOwner", () => {
	it("is true for an owner, the owner system role, or the creator", async () => {
		mockOrganisationUser.findUnique.mockResolvedValueOnce(membership({ role: "owner" }));
		expect(await isOrganisationOwner("org1", "u1")).toBe(true);
		mockOrganisationUser.findUnique.mockResolvedValueOnce(membership({ assignedRole: { key: "owner", isSystem: true } }));
		expect(await isOrganisationOwner("org1", "u1")).toBe(true);
		mockOrganisationUser.findUnique.mockResolvedValueOnce(membership({ organisation: { createdByUserId: "u1" } }));
		expect(await isOrganisationOwner("org1", "u1")).toBe(true);
	});

	it("is false for an admin, a member, a custom role named owner, and a non-member", async () => {
		mockOrganisationUser.findUnique.mockResolvedValueOnce(membership({ role: "admin" }));
		expect(await isOrganisationOwner("org1", "u1")).toBe(false);
		mockOrganisationUser.findUnique.mockResolvedValueOnce(membership({}));
		expect(await isOrganisationOwner("org1", "u1")).toBe(false);
		mockOrganisationUser.findUnique.mockResolvedValueOnce(membership({ assignedRole: { key: "owner", isSystem: false } }));
		expect(await isOrganisationOwner("org1", "u1")).toBe(false);
		// Cross-organisation: an owner elsewhere has no membership here.
		mockOrganisationUser.findUnique.mockResolvedValueOnce(null);
		expect(await isOrganisationOwner("org2", "u1")).toBe(false);
		expect(mockOrganisationUser.findUnique.mock.calls[3][0].where).toEqual({
			organisationId_userId: { organisationId: "org2", userId: "u1" },
		});
	});
});

describe("currentOrganisationOwner", () => {
	it("resolves the organization from the session, never from the request", async () => {
		mockUser.mockResolvedValue({ id: "u1", email: "o@acme.test" });
		mockOrganisationUser.findFirst.mockResolvedValue({ organisationId: "org1" });
		mockOrganisationUser.findUnique.mockResolvedValue(membership({ role: "owner" }));
		expect(await currentOrganisationOwner()).toEqual({ organisationId: "org1", userId: "u1", email: "o@acme.test" });
		expect(mockOrganisationUser.findFirst.mock.calls[0][0].where).toEqual({ userId: "u1", isCurrent: true });
	});

	it("is null when nobody is signed in, or the caller is not the owner", async () => {
		mockUser.mockResolvedValue(null);
		expect(await currentOrganisationOwner()).toBeNull();
		mockUser.mockResolvedValue({ id: "u2" });
		mockOrganisationUser.findFirst.mockResolvedValue({ organisationId: "org1" });
		mockOrganisationUser.findUnique.mockResolvedValue(membership({ role: "admin" }));
		expect(await currentOrganisationOwner()).toBeNull();
	});
});
