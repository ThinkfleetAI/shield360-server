import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { storeRequestTenant } from "@/lib/platform/vault/external/request";
import { referenceProblem, testStore } from "@/lib/platform/vault/external";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// POST /api/vault/stores/:id/test — read one named secret through the store
// and say whether it worked. The value is fetched and discarded; it is never
// returned.

async function POSTHandler(request: Request, { params }: { params: { id: string } }) {
	const [authErr, tenantId] = await storeRequestTenant(request);
	if (authErr || !tenantId) return Response.json({ err: authErr || "Unauthorized" }, { status: 401 });
	const body = (await request.json().catch(() => ({}))) as { name?: string; field?: string; version?: string };
	const ref = { store: params.id, name: String(body.name || ""), field: body.field, version: body.version };
	const problem = referenceProblem(ref);
	if (problem) return Response.json({ err: problem }, { status: 400 });
	return Response.json({ data: await testStore(tenantId, params.id, ref) });
}

export const POST = withResolvedParams(withAudit(withCurrentOrganisationPermission("vault:write", POSTHandler)));
