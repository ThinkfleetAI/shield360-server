import { getControllerInstanceById } from "@/lib/platform/controller";
import { withControllerProduct } from "@/lib/platform/controller/product";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

async function GETHandler(
	request: Request,
	{ params }: { params: Promise<{ id: string }> }
) {
	const { id } = await params;
	const res = await getControllerInstanceById(id);

	if (!res.data || res.data.length === 0) {
		return Response.json(
			{ error: "Controller instance not found" },
			{ status: 404 }
		);
	}

	return Response.json({ data: res.data[0] });
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
// SHIELD: and controller.read, like the controller's other routes.
export const GET = withModuleAccess(withControllerProduct(withCurrentOrganisationPermission("controller:read", GETHandler)));
