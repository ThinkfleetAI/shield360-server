import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { ExternalSecretError, deleteStore, updateStore } from "@/lib/platform/vault/external";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// PUT    /api/vault/stores/:id — change a store. Blank credential fields keep
//                                what was saved; `credentials: null` clears them.
// DELETE /api/vault/stores/:id — remove it. Entries that referenced it stop
//                                resolving, and say so.

type Context = { params: { id: string } };

async function PUTHandler(request: Request, { params }: Context) {
	const [authErr, tenantId] = await storeRequestTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || "Unauthorized" }, { status: 401 });
	try {
		return Response.json({ data: await updateStore(tenantId, params.id, await request.json()) });
	} catch (error) {
		if (error instanceof ExternalSecretError) return Response.json({ err: error.message }, { status: 400 });
		throw error;
	}
}

async function DELETEHandler(request: Request, { params }: Context) {
	const [authErr, tenantId] = await storeRequestTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || "Unauthorized" }, { status: 401 });
	const deleted = await deleteStore(tenantId, params.id);
	return deleted ? Response.json({ data: { id: params.id } }) : Response.json({ err: "Store not found." }, { status: 404 });
}

export const PUT = withResolvedParams(withAudit(withCurrentOrganisationPermission("vault:write", PUTHandler)));
export const DELETE = withResolvedParams(withAudit(withCurrentOrganisationPermission("vault:delete", DELETEHandler)));
