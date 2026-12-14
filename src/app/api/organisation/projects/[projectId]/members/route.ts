import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { listProjectMembers } from "@/lib/rbac/project-roles";
import { RoleError } from "@/lib/rbac/roles";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: project roles.
// GET /api/organisation/projects/[projectId]/members — who is in a project of
// the caller's current organisation, their organisation role, and the role
// each holds in the project. A project of another organisation reads as
// missing.

async function GETHandler(request: Request, context: { params: { projectId: string } }) {
	try {
		return Response.json({ data: await listProjectMembers(context.params?.projectId, request) });
	} catch (err) {
		if (err instanceof RoleError) return Response.json({ err: err.message }, { status: err.status });
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("organisation.read", GETHandler));
