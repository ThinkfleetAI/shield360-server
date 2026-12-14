import { getDiscoveredServices } from "@/lib/platform/controller";
import { withControllerProduct } from "@/lib/platform/controller/product";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

async function GETHandler(request: Request) {
	const { searchParams } = new URL(request.url);
	const start = searchParams.get("start") || undefined;
	const end = searchParams.get("end") || undefined;

	const res = await getDiscoveredServices(start, end);
	if (res.err) {
		console.error("controller catalog error:", res.err);
		return Response.json(
			{ error: "Failed to fetch services" },
			{ status: 500 }
		);
	}
	return Response.json({ data: res.data || [] });
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
// SHIELD: and controller.read, like the controller's other routes.
export const GET = withModuleAccess(withControllerProduct(withCurrentOrganisationPermission("controller:read", GETHandler)));
