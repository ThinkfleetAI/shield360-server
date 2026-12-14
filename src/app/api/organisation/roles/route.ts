import { withAudit } from "@/lib/audit/route";
import { createRole, listRoles, RoleError, setMemberDefaults } from "@/lib/rbac/roles";

export const dynamic = "force-dynamic";

// GET  /api/organisation/roles — the roles this organisation may give out,
//      with the permission catalog they are built from.
// POST /api/organisation/roles — create one of its own.

function failed(err: unknown) {
	if (err instanceof RoleError) return Response.json({ err: err.message }, { status: err.status });
	return Response.json({ err: "That could not be done." }, { status: 500 });
}

export async function GET(request: Request) {
	try {
		return Response.json({ data: await listRoles(request) });
	} catch (err) {
		return failed(err);
	}
}

async function POSTHandler(request: Request) {
	try {
		return Response.json({ data: await createRole(await request.json().catch(() => ({})), request) }, { status: 201 });
	} catch (err) {
		return failed(err);
	}
}

async function PATCHHandler(request: Request) {
	try {
		return Response.json({ data: await setMemberDefaults(await request.json().catch(() => ({})), request) });
	} catch (err) {
		return failed(err);
	}
}

export const POST = withAudit(POSTHandler);
// PATCH /api/organisation/roles — how new people are admitted, and with what.
export const PATCH = withAudit(PATCHHandler);
