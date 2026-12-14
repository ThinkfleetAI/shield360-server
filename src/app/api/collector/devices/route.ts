import { listCollectorDevices } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json(await listCollectorDevices(session.databaseConfigId));
}

export const GET = withCurrentOrganisationPermission("collector:read", GETHandler);
