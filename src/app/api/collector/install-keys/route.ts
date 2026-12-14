import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { createInstallKey, listInstallKeys } from "@/lib/platform/collector/enrollment";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

async function GETHandler() {
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	return Response.json(await listInstallKeys(session.databaseConfigId));
}

// Creates an install key. The key itself is in this response only.
async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;

	let body: Record<string, unknown>;
	try {
		body = (await request.json()) as Record<string, unknown>;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const name = typeof body?.name === "string" ? body.name.trim() : "";
	if (!name) {
		return Response.json({ err: m.COLLECTOR_INSTALL_KEY_NAME_REQUIRED }, { status: 400 });
	}

	const { installKey, key } = await createInstallKey({
		databaseConfigId: session.databaseConfigId,
		userId: session.userId,
		name,
	});
	return Response.json({ installKey, key });
}

export const GET = withCurrentOrganisationPermission("collector:read", GETHandler);
export const POST = withAudit(
	withCurrentOrganisationPermission("collector:manage", POSTHandler)
);
