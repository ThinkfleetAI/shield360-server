/**
 * @jest-environment node
 *
 * SHIELD: plans — somebody who joined a team in Base316 is added to the
 * Shield360 organisation when the webhook did not do it, only through the
 * tenant Shield360 linked, and under the same seat rule.
 */
jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", publishableKey: "publishable" }),
	usesBase316: () => true,
}));
const mockPrisma = {
	organisationPlan: { findMany: jest.fn() },
	organisationUser: { findUnique: jest.fn() },
	organisationInvitedUser: { findUnique: jest.fn(), delete: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockAudit = jest.fn(async () => undefined);
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...(a as [])) }));
const mockCheck = jest.fn();
jest.mock("@/lib/billing/limits", () => ({ checkPlanLimit: (...a: unknown[]) => mockCheck(...a) }));
const mockAdd = jest.fn(async () => ({ added: true }));
jest.mock("@/lib/organisation", () => ({ addOrganisationMemberAsSystem: (...a: unknown[]) => mockAdd(...(a as [])) }));

import { syncOwnMemberships } from "@/lib/base316/membership-sync";

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;
const teams = (data: unknown[]) => fetchMock.mockResolvedValueOnce({ ok: true, status: 200, json: async () => ({ data }) });
const user = { id: "u_demo", email: "Demo@Shield360.ai" };

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.organisationPlan.findMany.mockResolvedValue([
		{ organisationId: "org_tf", base316OrganizationId: "ten_tf", organisation: { name: "ThinkFleet AI" } },
	]);
	mockPrisma.organisationUser.findUnique.mockResolvedValue(null);
	mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue(null);
	mockCheck.mockResolvedValue(null);
	mockPrisma.organisationInvitedUser.delete.mockResolvedValue({});
});

describe("syncOwnMemberships", () => {
	it("asks Base316 with the person's own session and joins the linked organization", async () => {
		teams([{ id: "ten_tf", name: "ThinkFleet AI", externalId: "org_tf" }]);
		expect(await syncOwnMemberships(user, "sess")).toEqual([{ organisationId: "org_tf", name: "ThinkFleet AI", result: "joined" }]);
		const [url, init] = fetchMock.mock.calls[0];
		expect(url).toBe("https://api.base316.test/v1/me/organizations");
		expect(init.headers["x-base316-session"]).toBe("sess");
		expect(mockAdd).toHaveBeenCalledWith("org_tf", "u_demo", undefined);
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.member.add", outcome: "success" }), expect.anything());
	});

	it("never lets a team claim an organization it is not the linked tenant of", async () => {
		teams([
			{ id: "ten_mine", name: "Made by me", externalId: "org_tf" },
			{ id: "ten_x", name: "No such organization", externalId: "org_none" },
			{ id: "ten_personal", name: "Personal", externalId: null },
		]);
		expect(await syncOwnMemberships(user, "sess")).toEqual([]);
		expect(mockAdd).not.toHaveBeenCalled();
	});

	it("leaves an existing member alone", async () => {
		teams([{ id: "ten_tf", name: "ThinkFleet AI", externalId: "org_tf" }]);
		mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "m1" });
		expect((await syncOwnMemberships(user, "sess"))[0].result).toBe("already-member");
		expect(mockAdd).not.toHaveBeenCalled();
	});

	it("reports an organization with no free seat, and records the refusal", async () => {
		teams([{ id: "ten_tf", name: "ThinkFleet AI", externalId: "org_tf" }]);
		mockCheck.mockResolvedValue({ allowed: 1 });
		expect(await syncOwnMemberships(user, "sess")).toEqual([{ organisationId: "org_tf", name: "ThinkFleet AI", result: "over-seats", allowed: 1 }]);
		expect(mockAdd).not.toHaveBeenCalled();
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ action: "organisation.member.sync", outcome: "denied" }), expect.anything());
	});

	it("counts an outstanding invitation as the seat it holds, and clears it on joining", async () => {
		teams([{ id: "ten_tf", name: "ThinkFleet AI", externalId: "org_tf" }]);
		mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue({ id: "inv1" });
		await syncOwnMemberships(user, "sess");
		expect(mockPrisma.organisationInvitedUser.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({ where: { organisationId_email: { organisationId: "org_tf", email: "demo@shield360.ai" } } })
		);
		expect(mockCheck).toHaveBeenCalledWith("org_tf", "seats", 0);
		expect(mockPrisma.organisationInvitedUser.delete).toHaveBeenCalledWith({ where: { id: "inv1" } });
		// SHIELD: invitations with a role — they join with the role it carried.
		mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue({ id: "inv2", roleId: "sys-admin" });
		teams([{ id: "ten_tf", name: "ThinkFleet AI", externalId: "org_tf" }]);
		await syncOwnMemberships(user, "sess");
		expect(mockAdd).toHaveBeenLastCalledWith("org_tf", "u_demo", "sys-admin");
	});

	it("does nothing when Base316 cannot be read", async () => {
		fetchMock.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({}) });
		expect(await syncOwnMemberships(user, "sess")).toEqual([]);
		fetchMock.mockRejectedValueOnce(new Error("offline"));
		expect(await syncOwnMemberships(user, "sess")).toEqual([]);
		expect(await syncOwnMemberships(user, "")).toEqual([]);
	});
});
