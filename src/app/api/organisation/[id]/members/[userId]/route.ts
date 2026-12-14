import { removeUserFromOrganisation, updateMemberRole } from "@/lib/organisation";
import asaw from "@/utils/asaw";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";

async function DELETEHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string; userId: string }> }
) {
	const { id, userId } = await params;

	const [err, res] = await asaw(removeUserFromOrganisation(id, userId));

	if (err)
		return Response.json(err, {
			status: 400,
		});

	return Response.json(res);
}

async function PATCHHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string; userId: string }> }
) {
	const { id, userId } = await params;
	const body = await request.json();
	const { role } = body;

	if (!role) {
		return Response.json({ error: "Role is required" }, { status: 400 });
	}

	const [err, res] = await asaw(updateMemberRole(id, userId, role));

	if (err)
		return Response.json(err, {
			status: 400,
		});

	return Response.json(res);
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const DELETE = withAudit(DELETEHandler);
export const PATCH = withAudit(PATCHHandler);
