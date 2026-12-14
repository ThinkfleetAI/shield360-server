import { withAudit } from "@/lib/audit/route";
import { assignRole, RoleError } from "@/lib/rbac/roles";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PUT /api/organisation/members/[userId]/role — give a member a role, or clear
// it back to what their membership says.

async function PUTHandler(request: Request, context: { params: { userId: string } }) {
	try {
		const body = (await request.json().catch(() => ({}))) as { roleId?: unknown };
		const roleId = typeof body.roleId === "string" && body.roleId ? body.roleId : null;
		return Response.json({ data: await assignRole(context.params.userId, roleId, request) });
	} catch (err) {
		if (err instanceof RoleError) return Response.json({ err: err.message }, { status: err.status });
		return Response.json({ err: "That could not be done." }, { status: 500 });
	}
}

export const PUT = withResolvedParams(withAudit(PUTHandler));
