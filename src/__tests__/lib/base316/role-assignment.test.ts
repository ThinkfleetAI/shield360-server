/**
 * @jest-environment node
 */

// SHIELD: workspaces — on the SaaS, Base316 decides which Shield360 role a
// member holds; Shield360 decides what the role allows. Ownership, Auditors
// and providers' staff are never Base316's to change.

jest.mock("@/lib/base316/config", () => ({
	base316Config: () => ({ apiUrl: "https://api.base316.test", secretKey: "sk-test" }),
	usesBase316: () => true,
}));
const mockPrisma = {
	organisationPlan: { findUnique: jest.fn(), updateMany: jest.fn() },
	organisation: { findUnique: jest.fn() },
	organisationUser: { findUnique: jest.fn(), update: jest.fn() },
	organisationInvitedUser: { findUnique: jest.fn(), create: jest.fn(), delete: jest.fn(), deleteMany: jest.fn() },
	user: { findUnique: jest.fn() },
	role: { findFirst: jest.fn() },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
const mockAudit = jest.fn();
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: (...a: unknown[]) => mockAudit(...a) }));
jest.mock("@/lib/billing/limits", () => ({ checkPlanLimit: jest.fn(async () => null) }));
const mockAdd = jest.fn();
jest.mock("@/lib/organisation", () => ({
	addOrganisationMemberAsSystem: (...a: unknown[]) => mockAdd(...a),
	removeOrganisationMemberAsSystem: jest.fn(),
}));

import { applyBase316Role, base316RoleKey, roleForBase316Key } from "@/lib/base316/role-assignment";
import { handleMemberAdded } from "@/lib/base316/membership";

const fetchMock = jest.fn();
global.fetch = fetchMock as unknown as typeof fetch;
const reply = (body: unknown) => Promise.resolve({ ok: true, status: 200, json: async () => body } as Response);

const roles: Record<string, { id: string; key: string; isSystem: boolean }> = {
	security: { id: "role-security", key: "security", isSystem: true },
	admin: { id: "role-admin", key: "admin", isSystem: true },
	auditor: { id: "role-auditor", key: "auditor", isSystem: true },
	"soc-lead": { id: "role-soc-lead", key: "soc-lead", isSystem: false },
};
const event = (role?: unknown) => ({ id: "evt_1", type: "organization.member_added", data: { organizationId: "ten_1", userId: "usr_1", ...(role === undefined ? {} : { role }) } });

beforeEach(() => {
	jest.clearAllMocks();
	mockPrisma.role.findFirst.mockImplementation(async ({ where }: { where: { key: string } }) => roles[where.key] ?? null);
	mockPrisma.organisationPlan.findUnique.mockResolvedValue({ organisationId: "org-1" });
	mockPrisma.organisation.findUnique.mockResolvedValue({ createdByUserId: "owner" });
	mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue(null);
	mockPrisma.user.findUnique.mockResolvedValue({ id: "u-ada" });
	mockAdd.mockResolvedValue({ added: true });
	mockPrisma.organisationInvitedUser.delete.mockResolvedValue({});
	fetchMock.mockReturnValue(reply({ id: "usr_1", email: "ada@example.com" }));
});

describe("base316RoleKey", () => {
	it("reads Base316's role object or a bare key, and nothing malformed", () => {
		expect(base316RoleKey({ id: "rol_1", key: "Security" })).toBe("security");
		expect(base316RoleKey("soc-lead")).toBe("soc-lead");
		expect(base316RoleKey({ key: "../admin" })).toBeNull();
		expect(base316RoleKey(undefined)).toBeNull();
	});
});

describe("roleForBase316Key", () => {
	it("finds the organisation's own role first, then the system one", async () => {
		expect(await roleForBase316Key("org-1", "soc-lead")).toEqual({ id: "role-soc-lead", key: "soc-lead", legacy: "member" });
		expect(await roleForBase316Key("org-1", "admin")).toEqual({ id: "role-admin", key: "admin", legacy: "admin" });
		const where = mockPrisma.role.findFirst.mock.calls[0][0];
		expect(where.where.OR).toEqual([{ organisationId: "org-1" }, { isSystem: true }]);
		expect(where.orderBy).toEqual({ isSystem: "asc" });
	});

	it("never names the owner, the Auditor or a provider", async () => {
		for (const key of ["owner", "auditor", "provider"]) expect(await roleForBase316Key("org-1", key)).toBeNull();
		expect(mockPrisma.role.findFirst).not.toHaveBeenCalled();
	});
});

describe("applyBase316Role", () => {
	it("changes a member's role, the old role name following", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "ou-1", role: "member", roleId: "role-viewer" });
		expect(await applyBase316Role("org-1", "u-ada", "security")).toEqual({ result: "changed", roleKey: "security" });
		expect(mockPrisma.organisationUser.update).toHaveBeenCalledWith({ where: { id: "ou-1" }, data: { roleId: "role-security", role: "member" } });
	});

	it("never changes the owner, an Auditor or a provider's staff", async () => {
		for (const role of ["owner", "auditor", "provider"]) {
			mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "ou-1", role, roleId: "x" });
			expect((await applyBase316Role("org-1", "u-ada", "security")).result).toBe("kept");
		}
		expect(mockPrisma.organisationUser.update).not.toHaveBeenCalled();
	});

	it("leaves the role alone for a key naming nothing here", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "ou-1", role: "member", roleId: "role-viewer" });
		expect((await applyBase316Role("org-1", "u-ada", "nobody")).result).toBe("no-role");
		expect(mockPrisma.organisationUser.update).not.toHaveBeenCalled();
	});
});

describe("the member_added webhook", () => {
	it("applies a role change for an existing member, and audits it", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "ou-1", role: "member", roleId: "role-viewer" });
		expect((await handleMemberAdded(event({ id: "rol_9", key: "security" }))).action).toBe("role-changed");
		expect(mockAudit).toHaveBeenCalledWith(
			expect.objectContaining({ action: "organisation.member.role", outcome: "success", metadata: expect.objectContaining({ roleKey: "security" }) }),
			expect.anything()
		);
	});

	it("records a refused change for the owner without making it", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue({ id: "ou-1", role: "owner", roleId: "role-owner" });
		expect((await handleMemberAdded(event({ key: "viewer" }))).action).toBe("already-member");
		expect(mockPrisma.organisationUser.update).not.toHaveBeenCalled();
		expect(mockAudit).toHaveBeenCalledWith(expect.objectContaining({ outcome: "denied", metadata: expect.objectContaining({ reason: "kept" }) }), expect.anything());
	});

	it("gives a new member the role Base316 names, ahead of their invitation's", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue(null);
		mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue({ id: "inv-1", roleId: "role-viewer" });
		await handleMemberAdded(event({ key: "security" }));
		expect(mockAdd).toHaveBeenCalledWith("org-1", "u-ada", "role-security");
	});

	it("keeps the invitation's role when Base316 names none", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue(null);
		mockPrisma.organisationInvitedUser.findUnique.mockResolvedValue({ id: "inv-1", roleId: "role-viewer" });
		await handleMemberAdded(event());
		expect(mockAdd).toHaveBeenCalledWith("org-1", "u-ada", "role-viewer");
	});

	it("carries the role on the invitation for someone not signed in yet", async () => {
		mockPrisma.organisationUser.findUnique.mockResolvedValue(null);
		mockPrisma.user.findUnique.mockResolvedValue(null);
		await handleMemberAdded(event({ key: "soc-lead" }));
		expect(mockPrisma.organisationInvitedUser.create).toHaveBeenCalledWith({
			data: { organisationId: "org-1", email: "ada@example.com", invitedByUserId: "owner", roleId: "role-soc-lead" },
		});
	});
});
