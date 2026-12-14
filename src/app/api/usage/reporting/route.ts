import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { usageReportingStatus } from "@/lib/usage/reporting";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: usage reporting — GET /api/usage/reporting: whether this install
// sends its daily usage report to Shield360, where, and how the last one
// went (a short code, never a response). For Settings → Licence.
// `billing.read`, organisation-wide, like GET /api/usage.

async function GETHandler() {
	try {
		return Response.json({ data: await usageReportingStatus() }, { headers: { "Cache-Control": "private, no-store" } });
	} catch (err) {
		consoleLog(`Usage reporting status could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 200)}`);
		return Response.json({ err: getMessage().USAGE_REPORTING_LOAD_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("billing.read", GETHandler, { organisationWide: true });
