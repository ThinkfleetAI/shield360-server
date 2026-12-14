import { routeContext } from "@/lib/next/route-params";
/**
 * @jest-environment node
 *
 * SHIELD: project roles — the routes that list a project's members and give
 * one a project role.
 */
const principal = jest.fn();
const assignProjectRole = jest.fn();
const listProjectMembers = jest.fn();
const recordAuditEvent = jest.fn(async () => undefined);

jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: (...a: unknown[]) => principal(...a),
}));
jest.mock("@/lib/rbac/project-roles", () => ({
	assignProjectRole: (...a: unknown[]) => assignProjectRole(...a),
	listProjectMembers: (...a: unknown[]) => listProjectMembers(...a),
}));
jest.mock("@/lib/audit/route", () => ({
	withAudit: (handler: unknown) => handler,
	recordAuditEvent: (...a: unknown[]) => recordAuditEvent(...(a as [])),
}));
jest.mock("@/lib/licensing/enforcement", () => ({ refuseChangeForAccess: jest.fn(async () => null) }));

import { RoleError } from "@/lib/rbac/roles";
import { PUT } from "@/app/api/organisation/projects/[projectId]/members/[userId]/role/route";
import { GET } from "@/app/api/organisation/projects/[projectId]/members/route";

const context = { params: { projectId: "proj-a", userId: "u-bob" } };
const put = (body: string) =>
	PUT(new Request("http://x/api/organisation/projects/proj-a/members/u-bob/role", { method: "PUT", body }), routeContext(context));
const as = (permissions: string[]) =>
	principal.mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "admin", permissions: new Set(permissions) });

beforeEach(() => {
	jest.clearAllMocks();
	as(["organisation.read", "organisation.members"]);
	assignProjectRole.mockResolvedValue({ projectId: "proj-a", userId: "u-bob", roleId: "sys-viewer", previousRoleId: null, organisationId: "org-1" });
});

describe("PUT a member's project role", () => {
	it("answers 400 to malformed JSON without touching anything", async () => {
		const response = await put("{not json");
		expect(response.status).toBe(400);
		expect(assignProjectRole).not.toHaveBeenCalled();
	});

	it("answers 400 when roleId is missing or not a string", async () => {
		for (const body of ["{}", "[]", "null", JSON.stringify({ roleId: 7 }), JSON.stringify({ roleId: { id: "x" } })]) {
			expect((await put(body)).status).toBe(400);
		}
		expect(assignProjectRole).not.toHaveBeenCalled();
	});

	it("refuses a caller who may not manage members before reading the body", async () => {
		as(["organisation.read", "vault.write", "db_config.manage"]);
		expect((await put(JSON.stringify({ roleId: "sys-viewer" }))).status).toBe(403);
		principal.mockResolvedValue(null);
		expect((await put(JSON.stringify({ roleId: "sys-viewer" }))).status).toBe(401);
		expect(assignProjectRole).not.toHaveBeenCalled();
	});

	it("assigns the role and records who changed what", async () => {
		const response = await put(JSON.stringify({ roleId: "sys-viewer" }));
		expect(response.status).toBe(200);
		expect(assignProjectRole).toHaveBeenCalledWith("proj-a", "u-bob", "sys-viewer", expect.any(Request));
		expect(recordAuditEvent).toHaveBeenCalledWith(
			expect.objectContaining({
				action: "organisation.project_role.update",
				targetId: "proj-a/u-bob",
				metadata: expect.objectContaining({ before: null, after: "sys-viewer" }),
			})
		);
	});

	it("treats an empty roleId as a return to the organization role", async () => {
		await put(JSON.stringify({ roleId: "" }));
		expect(assignProjectRole).toHaveBeenCalledWith("proj-a", "u-bob", null, expect.any(Request));
	});

	it("passes on a refusal from the library, e.g. a project of another organization", async () => {
		assignProjectRole.mockRejectedValue(new RoleError("No such project in this organization.", 404));
		const response = await put(JSON.stringify({ roleId: "sys-viewer" }));
		expect(response.status).toBe(404);
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});

	it("does not record a change that changed nothing", async () => {
		assignProjectRole.mockResolvedValue({ projectId: "proj-a", userId: "u-bob", roleId: "sys-viewer", previousRoleId: "sys-viewer" });
		await put(JSON.stringify({ roleId: "sys-viewer" }));
		expect(recordAuditEvent).not.toHaveBeenCalled();
	});
});

describe("GET a project's members", () => {
	it("needs to be able to see the organization", async () => {
		as(["metrics.read"]);
		const response = await GET(new Request("http://x/api/organisation/projects/proj-a/members"), routeContext(context));
		expect(response.status).toBe(403);
		expect(listProjectMembers).not.toHaveBeenCalled();
	});

	it("passes on a refusal for a project of another organization", async () => {
		listProjectMembers.mockRejectedValue(new RoleError("No such project in this organization.", 404));
		const response = await GET(new Request("http://x/api/organisation/projects/proj-x/members"), { params: Promise.resolve({ projectId: "proj-x" }) });
		expect(response.status).toBe(404);
	});
});
