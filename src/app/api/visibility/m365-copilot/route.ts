import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { copilotForPerson } from "@/lib/platform/m365-copilot/read";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/visibility/m365-copilot?user=<user name> — one person's
// Microsoft 365 Copilot use by app and the counts of their interactions over
// 90 days, in the caller's current environment only. Never an interaction's
// text.

const USER_NAME = /^[^\u0000-\u001f\u007f]{1,200}$/;

async function GETHandler(request: Request) {
	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return Response.json({ err: err || getMessage().DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 });
	}
	const user = (new URL(request.url).searchParams.get("user") || "").trim();
	if (!USER_NAME.test(user)) return Response.json({ err: getMessage().M365_COPILOT_INVALID_USER }, { status: 400 });
	try {
		return Response.json({ data: await copilotForPerson(tenantId, user) });
	} catch (error) {
		return collectorReadError(error);
	}
}

export const GET = withRouteAccess("metrics.read", GETHandler, { requireDbConfig: true });
