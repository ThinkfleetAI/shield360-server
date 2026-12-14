import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { assignProjectRole } from "@/lib/rbac/project-roles";
import { RoleError } from "@/lib/rbac/roles";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: project roles.
// PUT /api/organisation/projects/[projectId]/members/[userId]/role
//   { roleId: string | null }
// Gives a member a role in one project, or (null) returns them to their
// organisation role there. Needs Manage members, which only ever comes from
// the organisation role; the project, the member and the role must all belong
// to the caller's current organisation.

async function PUTHandler(request: Request, context: { params: { projectId: string; userId: string } }) {
	const m = getMessage();
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (!body || typeof body !== "object" || Array.isArray(body) || !("roleId" in body)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const raw = (body as { roleId: unknown }).roleId;
	if (raw !== null && typeof raw !== "string") return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const roleId = raw === "" ? null : raw;

	try {
		const saved = await assignProjectRole(context.params?.projectId, context.params?.userId, roleId, request);
		if (saved.previousRoleId !== saved.roleId) {
			await recordAuditEvent({
				action: "organisation.project_role.update",
				category: "change",
				targetType: "project_member",
				targetId: `${saved.projectId}/${saved.userId}`,
				metadata: {
					projectId: saved.projectId,
					userId: saved.userId,
					before: saved.previousRoleId,
					after: saved.roleId,
				},
			}).catch(() => undefined);
		}
		return Response.json({ data: { projectId: saved.projectId, userId: saved.userId, roleId: saved.roleId } });
	} catch (err) {
		if (err instanceof RoleError) return Response.json({ err: err.message }, { status: err.status });
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const PUT = withResolvedParams(withRouteAccess("organisation.members", withAudit(PUTHandler)));
