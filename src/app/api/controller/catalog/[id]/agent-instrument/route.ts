import { getFeatureHandler } from "@/lib/platform/controller/features";
import { withControllerProduct } from "@/lib/platform/controller/product";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

async function GETHandler(
	_request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;
	const handler = getFeatureHandler("agent")!;
	return handler.applyOperation(id, "status", {});
}

async function POSTHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;
	const body = await request.json().catch(() => ({}));
	const handler = getFeatureHandler("agent")!;
	return handler.applyOperation(id, "enable", body);
}

async function DELETEHandler(
	_request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;
	const handler = getFeatureHandler("agent")!;
	return handler.applyOperation(id, "disable", {});
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
// SHIELD: reading an agent's state needs controller.read; turning it on or
// off acts on the workload, so it needs controller.operate, as instrument,
// start, stop and restart do. It used to need only a session.
export const GET = withModuleAccess(withControllerProduct(withCurrentOrganisationPermission("controller:read", GETHandler)));
export const POST = withAudit(withControllerProduct(withCurrentOrganisationPermission("controller:operate", POSTHandler)));
export const DELETE = withAudit(withControllerProduct(withCurrentOrganisationPermission("controller:operate", DELETEHandler)));
