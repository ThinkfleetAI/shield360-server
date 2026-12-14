import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { AccessGroupError, deleteAccessGroup, updateAccessGroup } from "@/lib/workspaces/groups";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: workspaces — one access group.
// PATCH  /api/organisation/groups/[id] — change its name, workspaces, members or linked SCIM groups.
// DELETE /api/organisation/groups/[id] — remove it; its members keep what their role gives.

function failed(err: unknown) {
	if (err instanceof AccessGroupError) return Response.json({ err: err.message }, { status: err.status });
	return Response.json({ err: getMessage().ACCESS_GROUP_FAILED }, { status: 500 });
}

async function PATCHHandler(request: Request, context: { params: { id: string } }) {
	const body = await request.json().catch(() => null);
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: getMessage().ACCESS_GROUP_BAD_REQUEST }, { status: 400 });
	try {
		return Response.json({ data: await updateAccessGroup(context.params.id, body as Record<string, unknown>, request) });
	} catch (err) {
		return failed(err);
	}
}

async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	try {
		return Response.json({ data: await deleteAccessGroup(context.params.id, request) });
	} catch (err) {
		return failed(err);
	}
}

export const PATCH = withResolvedParams(withAudit(PATCHHandler));
export const DELETE = withResolvedParams(withAudit(DELETEHandler));
