import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { getCurrentUser } from "@/lib/session";
import { ExternalSecretError, createStore, listStores } from "@/lib/platform/vault/external";

export const dynamic = "force-dynamic";

// GET  /api/vault/stores — this tenant's external secrets stores. Credentials
//                          are reported as which fields are set, never values.
// POST /api/vault/stores — add one.

async function GETHandler(request: Request) {
	const [authErr, tenantId] = await storeRequestTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || "Unauthorized" }, { status: 401 });
	return Response.json({ data: await listStores(tenantId) });
}

async function POSTHandler(request: Request) {
	const [authErr, tenantId] = await storeRequestTenant(request);
	const user = await getCurrentUser();
	if (authErr || !tenantId || !user) return Response.json({ err: authErr || "Unauthorized" }, { status: 401 });
	try {
		const body = await request.json();
		return Response.json({ data: await createStore(tenantId, user.id, body) });
	} catch (error) {
		if (error instanceof ExternalSecretError) return Response.json({ err: error.message }, { status: 400 });
		if ((error as { code?: string }).code === "P2002") {
			return Response.json({ err: "A store with that name already exists." }, { status: 409 });
		}
		throw error;
	}
}

export const GET = withCurrentOrganisationPermission("vault:read", GETHandler);
export const POST = withAudit(withCurrentOrganisationPermission("vault:write", POSTHandler));
