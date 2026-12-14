/**
 * @jest-environment node
 */

// SHIELD: workspaces — access groups: who may manage them, what they may hand
// out, and how a person's groups add to their role.

const accessGroup = {
	findMany: jest.fn(),
	findFirst: jest.fn(),
	findUnique: jest.fn(),
	create: jest.fn(),
	update: jest.fn(),
	delete: jest.fn(),
};
const accessGroupMember = { deleteMany: jest.fn(), findMany: jest.fn(), createMany: jest.fn() };
const organisationUser = { findMany: jest.fn() };
const scimGroup = { findMany: jest.fn() };
const scimGroupMember = { findMany: jest.fn() };

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		accessGroup,
		accessGroupMember,
		organisationUser,
		scimGroup,
		scimGroupMember,
		$transaction: (fn: (tx: unknown) => unknown) => fn({ accessGroup, accessGroupMember }),
	},
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/audit/route", () => ({ withAudit: (handler: unknown) => handler }));

import { currentPrincipal } from "@/lib/rbac/permissions";
import {
	AccessGroupError,
	cleanDirectoryGroups,
	cleanMemberIds,
	createAccessGroup,
	deleteAccessGroup,
	groupWorkspacesFor,
	updateAccessGroup,
} from "@/lib/workspaces/groups";
import { workspacesGranted } from "@/lib/workspaces/access";
import { workspacesOfCaller } from "@/lib/workspaces/principal";
import { POST } from "@/app/api/organisation/groups/route";
import { PATCH } from "@/app/api/organisation/groups/[id]/route";

const as = (...permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "admin-1", organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) });

const status = async (promise: Promise<unknown>) => {
	try {
		await promise;
		return 200;
	} catch (err) {
		if (err instanceof AccessGroupError) return err.status;
		throw err;
	}
};

beforeEach(() => {
	jest.clearAllMocks();
	accessGroup.findFirst.mockResolvedValue(null);
	accessGroup.create.mockImplementation(async ({ data }: { data: Record<string, unknown> }) => ({
		id: "g1",
		name: data.name,
		description: data.description,
		workspaces: data.workspaces,
		directoryGroups: data.directoryGroups,
		members: (data.members as { create: { userId: string }[] }).create.map(({ userId }) => ({ userId })),
	}));
	organisationUser.findMany.mockImplementation(async ({ where }: { where: { userId: { in: string[] } } }) =>
		where.userId.in.filter((id) => id.startsWith("member-")).map((userId) => ({ userId }))
	);
	scimGroupMember.findMany.mockResolvedValue([]);
});

describe("managing groups", () => {
	it("needs Manage members", async () => {
		as("workspace.*");
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["security"] }))).toBe(403);
	});

	it("needs a name and a workspace", async () => {
		as("*");
		expect(await status(createAccessGroup({ name: " ", workspaces: ["security"] }))).toBe(400);
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["nope"] }))).toBe(400);
	});

	it("never hands out a workspace the manager cannot enter", async () => {
		as("organisation.members", "workspace.finance");
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["security"] }))).toBe(403);
		expect(accessGroup.create).not.toHaveBeenCalled();
		expect(await status(createAccessGroup({ name: "Finance", workspaces: ["finance"] }))).toBe(200);
	});

	it("lets a manager whose role predates workspaces hand out any of them", async () => {
		as("organisation.members");
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["security", "finance"] }))).toBe(200);
	});

	it("adds only the organisation's own members, and refuses malformed ids", async () => {
		as("*");
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["security"], memberIds: ["member-1", "stranger"] }))).toBe(400);
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["security"], memberIds: ["bad id!"] }))).toBe(400);
		const group = await createAccessGroup({ name: "SOC", workspaces: ["security"], memberIds: ["member-1", "member-2"] });
		expect(group.memberIds).toEqual(["member-1", "member-2"]);
	});

	it("refuses a name another group has", async () => {
		as("*");
		accessGroup.findFirst.mockResolvedValue({ id: "other" });
		expect(await status(createAccessGroup({ name: "SOC", workspaces: ["security"] }))).toBe(409);
	});

	it("treats another organisation's group as missing", async () => {
		as("*");
		accessGroup.findUnique.mockResolvedValue({ organisationId: "org-2", name: "SOC", workspaces: ["security"] });
		expect(await status(updateAccessGroup("g1", { name: "Mine" }))).toBe(404);
		expect(await status(deleteAccessGroup("g1"))).toBe(404);
		expect(await status(updateAccessGroup("../etc", { name: "Mine" }))).toBe(404);
	});

	it("will not let a manager change or remove a group reaching further than they do", async () => {
		as("organisation.members", "workspace.finance");
		accessGroup.findUnique.mockResolvedValue({ organisationId: "org-1", name: "SOC", workspaces: ["security"] });
		expect(await status(updateAccessGroup("g1", { memberIds: ["member-1"] }))).toBe(403);
		expect(await status(deleteAccessGroup("g1"))).toBe(403);
	});

	it("keeps directory group names bounded and distinct", () => {
		expect(cleanDirectoryGroups([" SOC ", "SOC", "", 4, "x".repeat(300)])).toEqual(["SOC"]);
		expect(cleanMemberIds(undefined)).toBeUndefined();
	});
});

describe("the routes", () => {
	it("answer malformed JSON with 400", async () => {
		as("*");
		const post = await POST(new Request("http://x/api/organisation/groups", { method: "POST", body: "{not json" }));
		expect(post.status).toBe(400);
		const patch = await PATCH(new Request("http://x/api/organisation/groups/g1", { method: "PATCH", body: "[1,2]" }), { params: Promise.resolve({ id: "g1" }) });
		expect(patch.status).toBe(400);
	});
});

describe("a person's workspaces", () => {
	it("adds groups they were put in and groups linked to their SCIM groups", async () => {
		scimGroupMember.findMany.mockResolvedValue([{ group: { displayName: "okta-soc" } }]);
		accessGroup.findMany.mockResolvedValue([{ workspaces: ["security"] }, { workspaces: ["finance", "security"] }]);
		expect(await groupWorkspacesFor("org-1", "u1")).toEqual(["security", "finance"]);
		const where = accessGroup.findMany.mock.calls[0][0].where;
		expect(where.organisationId).toBe("org-1");
		expect(where.OR).toEqual([{ members: { some: { userId: "u1" } } }, { directoryGroups: { hasSome: ["okta-soc"] } }]);
	});

	it("adds nothing when the groups cannot be read", async () => {
		scimGroupMember.findMany.mockRejectedValue(new Error("down"));
		expect(await groupWorkspacesFor("org-1", "u1")).toEqual([]);
	});

	it("gives a groups-only role exactly its groups' workspaces", async () => {
		expect(workspacesGranted(["workspace.by_group", "costs.read"])).toEqual([]);
		accessGroup.findMany.mockResolvedValue([{ workspaces: ["security"] }]);
		expect(await workspacesOfCaller({ userId: "u1", organisationId: "org-1", permissions: ["workspace.by_group"] })).toEqual(["security"]);
	});

	it("adds groups to a role's own workspaces", async () => {
		accessGroup.findMany.mockResolvedValue([{ workspaces: ["security"] }]);
		expect(await workspacesOfCaller({ userId: "u1", organisationId: "org-1", permissions: ["workspace.finance"] })).toEqual(["security", "finance"]);
	});

	it("skips the lookup for a role that already reaches all three", async () => {
		expect(await workspacesOfCaller({ userId: "u1", organisationId: "org-1", permissions: ["*"] })).toHaveLength(3);
		expect(await workspacesOfCaller({ userId: "u1", organisationId: "org-1", permissions: ["costs.read"] })).toHaveLength(3);
		expect(accessGroup.findMany).not.toHaveBeenCalled();
	});
});
