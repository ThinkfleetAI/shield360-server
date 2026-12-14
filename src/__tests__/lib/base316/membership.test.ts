/**
 * @jest-environment node
 */
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));
const mockPrisma = {
	organisationPlan: { findUnique: jest.fn(), updateMany: jest.fn() },
	organisation: { findUnique: jest.fn() },
	organisationUser: { findUnique: jest.fn() },
	organisationInvitedUser: { findUnique: jest.fn(), create: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() },
	user: { findUnique: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
const mockCheck = jest.fn();
jest.mock("@/lib/billing/limits", () => ({ checkPlanLimit: (...a: unknown[]) => mockCheck(...a) }));
const mockAdd = jest.fn();
const mockRemove = jest.fn();
jest.mock("@/lib/organisation", () => ({
	addOrganisationMemberAsSystem: (...a: unknown[]) => mockAdd(...a),
	removeOrganisationMemberAsSystem: (...a: unknown[]) => mockRemove(...a),
}));

import { handleMemberAdded, handleMemberRemoved, linkBase316Tenant, removeFromBase316Tenant } from "@/lib/base316/membership";

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;
const reply = (body: unknown, status = 200) =>
	Promise.resolve({ ok: status < 400, status, json: async () => body } as Response);

const added = { id: "evt_1", type: "organization.member_added", data: { organizationId: "ten_1", userId: "usr_1" } };
const removed = { id: "evt_2", type: "organization.member_removed", data: { organizationId: "ten_1", userId: "usr_1" } };

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.organisationPlan.findUnique.mockResolvedValue({ organisationId: "org-1" });
	mockPrisma.organisation.findUnique.mockResolvedValue({ createdByUserId: "owner" });
	mockPrisma.organisationUser.findUnique.mockResolvedValue(null);
	mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue(null);
	mockPrisma.user.findUnique.mockResolvedValue({ id: "u-ada" });
	mockCheck.mockResolvedValue(null);
	mockAdd.mockResolvedValue({ added: true });
	mockPrisma.organisationInvitedUser.delete.mockResolvedValue({});
	fetchMock.mockReturnValue(reply({ id: "usr_1", email: "Ada@Example.com" }));
});

describe("a member added in Base316", () => {
	it("adds the Shield360 user with that email, mapped through the tenant id", async () => {
		const outcome = await handleMemberAdded(added);
		expect(outcome.action).toBe("member-added");
		expect(mockPrisma.organisationPlan.findUnique).toHaveBeenCalledWith({
			where: { base316OrganizationId: "ten_1" },
			select: { organisationId: true },
		});
		expect(String(fetchMock.mock.calls[0][0])).toBe("https://api.base316.test/v1/users/usr_1");
		expect(mockPrisma.user.findUnique).toHaveBeenCalledWith({ where: { email: "ada@example.com" }, select: { id: true } });
		expect(mockCheck).toHaveBeenCalledWith("org-1", "seats", 1);
		expect(mockAdd).toHaveBeenCalledWith("org-1", "u-ada", undefined);
	});

	it("refuses when the seats are full, and audits it, adding nobody", async () => {
		mockCheck.mockResolvedValue({ resource: "seats", allowed: 1, used: 1 });
		expect((await handleMemberAdded(added)).action).toBe("over-seats");
		expect(mockAdd).not.toHaveBeenCalled();
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ outcome: "denied" }), expect.anything());
	});

	it("does not count a seat twice for someone already invited", async () => {
		mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue({ id: "inv-1" });
		await handleMemberAdded(added);
		expect(mockCheck).toHaveBeenCalledWith("org-1", "seats", 0);
		expect(mockPrisma.organisationInvitedUser.delete).toHaveBeenCalledWith({ where: { id: "inv-1" } });
	});

	it("leaves an invitation for somebody who has not signed in to Shield360 yet", async () => {
		mockPrisma.user.findUnique.mockResolvedValue(null);
		expect((await handleMemberAdded(added)).action).toBe("invited");
		expect(mockPrisma.organisationInvitedUser.create).toHaveBeenCalledWith({
			data: { organisationId: "org-1", email: "ada@example.com", invitedByUserId: "owner" },
		});
	});

	it("is a no-op for an existing member (a role change)", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "ou-1" });
		expect((await handleMemberAdded(added)).action).toBe("already-member");
		expect(mockAdd).not.toHaveBeenCalled();
	});

	it("ignores a tenant that is not one of ours", async () => {
		mockPrisma.organisationPlan.findUnique.mockResolvedValue(null);
		expect((await handleMemberAdded(added)).action).toBe("no-organisation");
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("rejects ids that are not plain identifiers before any lookup", async () => {
		const bad = { ...added, data: { organizationId: "../x", userId: "usr_1" } };
		expect((await handleMemberAdded(bad)).action).toBe("no-organisation");
		expect(mockPrisma.organisationPlan.findUnique).not.toHaveBeenCalled();
	});
});

describe("a member removed in Base316", () => {
	it("removes the membership and any outstanding invitation", async () => {
		mockRemove.mockResolvedValue({ removed: true, reason: "removed" });
		expect((await handleMemberRemoved(removed)).action).toBe("removed");
		expect(mockPrisma.organisationInvitedUser.deleteMany).toHaveBeenCalledWith({
			where: { organisationId: "org-1", email: "ada@example.com" },
		});
		expect(mockRemove).toHaveBeenCalledWith("org-1", "u-ada");
	});

	it("never removes an owner", async () => {
		mockRemove.mockResolvedValue({ removed: false, reason: "owner-kept" });
		expect((await handleMemberRemoved(removed)).action).toBe("owner-kept");
		expect(mockAudit).not.toHaveBeenCalled();
	});
});

describe("linking an organization to its Base316 tenant", () => {
	it("creates the tenant with our id, records it, adds the creator and links billing", async () => {
		fetchMock
			.mockReturnValueOnce(reply({ data: [] })) // search: none yet
			.mockReturnValueOnce(reply({ id: "ten_9", externalId: "org-1", name: "Acme" }, 201))
			.mockReturnValueOnce(reply({ id: "mem_1" }, 201))
			.mockReturnValueOnce(reply({ data: [{ id: "cus_1", externalId: "org-1", runtimeOrganizationId: null }] }))
			.mockReturnValueOnce(reply({ id: "cus_1" }));
		expect(await linkBase316Tenant({ organisationId: "org-1", name: "Acme", creatorBase316UserId: "usr_7" })).toBe("ten_9");
		expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ name: "Acme", externalId: "org-1" });
		expect(mockPrisma.organisationPlan.updateMany).toHaveBeenCalledWith({
			where: { organisationId: "org-1" },
			data: { base316OrganizationId: "ten_9" },
		});
		expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ userId: "usr_7" });
		expect(fetchMock.mock.calls[4][1].method).toBe("PATCH");
		expect(JSON.parse(fetchMock.mock.calls[4][1].body)).toEqual({ runtimeOrganizationExternalId: "org-1" });
	});

	it("never throws when Base316 is down", async () => {
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		fetchMock.mockRejectedValue(new Error("down"));
		expect(await linkBase316Tenant({ organisationId: "org-1", name: "Acme" })).toBeNull();
		log.mockRestore();
	});
});

// SHIELD: invitations with a role — removed in Shield360, removed from the Base316 team too.
describe("removeFromBase316Tenant", () => {
	it("finds the Base316 user by email and removes them from the organization's tenant", async () => {
		mockPrisma.organisationPlan.findUnique.mockResolvedValue({ base316OrganizationId: "ten_1" });
		fetchMock.mockImplementationOnce(() => reply({ data: [{ id: "usr_9", email: "Other@example.com" }, { id: "usr_1", email: "Ada@Example.com" }] }));
		fetchMock.mockImplementationOnce(() => reply({}));
		expect(await removeFromBase316Tenant("org-1", "ada@example.com")).toBe(true);
		const [deleteUrl, init] = fetchMock.mock.calls.at(-1)!;
		expect(String(deleteUrl)).toBe("https://api.base316.test/v1/organizations/ten_1/members/usr_1");
		expect(init.method).toBe("DELETE");
	});

	it("does nothing without a linked tenant or a matching user, and never throws", async () => {
		mockPrisma.organisationPlan.findUnique.mockResolvedValue(null);
		expect(await removeFromBase316Tenant("org-1", "ada@example.com")).toBe(false);
		mockPrisma.organisationPlan.findUnique.mockResolvedValue({ base316OrganizationId: "ten_1" });
		fetchMock.mockImplementationOnce(() => reply({ data: [] }));
		expect(await removeFromBase316Tenant("org-1", "ada@example.com")).toBe(false);
		const log = jest.spyOn(console, "error").mockImplementation(() => undefined);
		fetchMock.mockImplementationOnce(() => reply({}, 500));
		expect(await removeFromBase316Tenant("org-1", "ada@example.com")).toBe(false);
		expect(String(log.mock.calls[0][0])).not.toContain("ada@example.com");
		log.mockRestore();
	});
});
