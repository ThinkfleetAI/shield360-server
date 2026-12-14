import { getControllerInstances } from "@/lib/platform/controller";
import { withControllerProduct } from "@/lib/platform/controller/product";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

async function GETHandler() {
	const res = await getControllerInstances();
	if (res.err) {
		console.error("controller instances error:", res.err);
		return Response.json(
			{ error: "Failed to fetch controller instances" },
			{ status: 500 }
		);
	}
	return Response.json({ data: res.data || [] });
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
// SHIELD: and controller.read, like the controller's other routes.
export const GET = withModuleAccess(withControllerProduct(withCurrentOrganisationPermission("controller:read", GETHandler)));
