import { withAudit } from "@/lib/audit/route";
import { requireCurrentOrganisationPermission } from "@/lib/rbac/current";
import { shareDBConfig } from "@/lib/db-config";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";

async function POSTHandler(request: Request) {
	const denied = await requireCurrentOrganisationPermission("db_config:manage");
	if (denied) return denied;

	const formData = await request.json();
	const shareArray = formData.shareArray;
	const id = formData.id;
	const [err, res] = await asaw(shareDBConfig({ id, shareArray }));
	if (err)
		return Response.json(err, {
			status: 400,
		});
	return Response.json(res);
}

export const POST = withAudit(POSTHandler);
