import { withRouteAccess } from "@/lib/access/route-access";
import { handlePreview } from "@/lib/migration/server";

export const dynamic = "force-dynamic";

// SHIELD: migration — a Datadog or Grafana export, translated for a preview (a read; nothing is saved).
async function POSTHandler(request: Request) {
	return handlePreview(request);
}

export const POST = withRouteAccess("dashboard.read", POSTHandler);
