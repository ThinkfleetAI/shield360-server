import { withAudit } from "@/lib/audit/route";
import { requireCurrentOrganisationPermission } from "@/lib/rbac/current";
import { setCurrentDBConfig } from "@/lib/db-config";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import { withResolvedParams } from "@/lib/next/route-params";

async function POSTHandler(_: Request, context: { params: { id: string } }) {
	// Choosing which data source you are looking at is a read-level action.
	const denied = await requireCurrentOrganisationPermission("db_config:read");
	if (denied) return denied;

	const { id } = context.params;
	const [err, res] = await asaw(setCurrentDBConfig(id));
	if (err)
		return Response.json(err, {
			status: 400,
		});
	return Response.json(res);
}

export const POST = withResolvedParams(withAudit(POSTHandler));
