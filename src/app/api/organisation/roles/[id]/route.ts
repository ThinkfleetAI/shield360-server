import { withAudit } from "@/lib/audit/route";
import { deleteRole, RoleError, updateRole } from "@/lib/rbac/roles";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PATCH  /api/organisation/roles/[id] — change what a role allows.
// DELETE /api/organisation/roles/[id] — remove a role nobody holds.

function failed(err: unknown) {
	if (err instanceof RoleError) return Response.json({ err: err.message }, { status: err.status });
	return Response.json({ err: "That could not be done." }, { status: 500 });
}

async function PATCHHandler(request: Request, context: { params: { id: string } }) {
	try {
		return Response.json({ data: await updateRole(context.params.id, await request.json().catch(() => ({})), request) });
	} catch (err) {
		return failed(err);
	}
}

async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	try {
		return Response.json({ data: await deleteRole(context.params.id, request) });
	} catch (err) {
		return failed(err);
	}
}

export const PATCH = withResolvedParams(withAudit(PATCHHandler));
export const DELETE = withResolvedParams(withAudit(DELETEHandler));
