import getMessage from "@/constants/messages";
import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { appNameOf } from "@/lib/security/app-identity";
import { getRaspReport } from "@/lib/security/rasp/report";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/report
//
// SHIELD: runtime protection (RASP) — one app's attacks over a window, for
// the Runtime protection section of its Security tab: counts by attack type
// and decision, the routes attacked most, the latest events and the packages
// it runs that a bundled advisory covers. Body: { app, timeLimit? }.
// Never an input or a snippet.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const body = (context.body || {}) as Record<string, unknown>;
	const app = appNameOf(body.app);
	if (!app) return Response.json({ err: getMessage().APP_SECURITY_APP_REQUIRED }, { status: 400 });
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await getRaspReport(context.tenantId!, window, app) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"security.rasp.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "app", targetId: appNameOf(body.app) || undefined })
);
