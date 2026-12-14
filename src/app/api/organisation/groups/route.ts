import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { AccessGroupError, createAccessGroup, listAccessGroups } from "@/lib/workspaces/groups";

export const dynamic = "force-dynamic";

// SHIELD: workspaces — access groups.
// GET  /api/organisation/groups — the groups, the members to pick from and the SCIM groups to link.
// POST /api/organisation/groups — create one.

function failed(err: unknown) {
	if (err instanceof AccessGroupError) return Response.json({ err: err.message }, { status: err.status });
	return Response.json({ err: getMessage().ACCESS_GROUP_FAILED }, { status: 500 });
}

/** The request's JSON object, or null when it is not one. */
async function bodyOf(request: Request): Promise<Record<string, unknown> | null> {
	const body = await request.json().catch(() => null);
	return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
}

export async function GET(request: Request) {
	try {
		return Response.json({ data: await listAccessGroups(request) }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		return failed(err);
	}
}

async function POSTHandler(request: Request) {
	const body = await bodyOf(request);
	if (!body) return Response.json({ err: getMessage().ACCESS_GROUP_BAD_REQUEST }, { status: 400 });
	try {
		return Response.json({ data: await createAccessGroup(body, request) }, { status: 201 });
	} catch (err) {
		return failed(err);
	}
}

export const POST = withAudit(POSTHandler);
