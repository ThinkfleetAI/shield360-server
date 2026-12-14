import { withAudit } from "@/lib/audit/route";
import { requireCurrentOrganisationPermission } from "@/lib/rbac/current";
import { refuseManagedDataStoreChange } from "@/lib/access/platform-admin";
import { deleteDBConfig } from "@/lib/db-config";
import asaw from "@/utils/asaw";
import { errorResponse } from "@/utils/api-response";
import { withResolvedParams } from "@/lib/next/route-params";

async function DELETEHandler(_: Request, context: { params: { id: string } }) {
	// SHIELD: the platform's data store is not a customer's to delete.
	const managed = await refuseManagedDataStoreChange();
	if (managed) return managed;

	// Returned, not thrown: hand the refusal straight back.
	const denied = await requireCurrentOrganisationPermission("db_config:manage");
	if (denied) return denied;

	const { id } = context.params;
	const [err, res] = await asaw(deleteDBConfig(id));
	if (err)
		return Response.json(err, {
			status: 400,
		});
	return Response.json(res);
}

export const DELETE = withResolvedParams(withAudit(DELETEHandler));
