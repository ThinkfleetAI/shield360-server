import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { readConnectStatus } from "@/lib/platform/connect/status";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { appNameOf } from "@/lib/security/app-identity";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/connect/status { app } — the Connect an app live check:
// when the app's latest trace, log, heartbeat and runtime protection report
// arrived in the last day (lib/platform/connect/status.ts). The tenant is the
// caller's own database config, never one named in the body.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const app = appNameOf((context.body as { app?: unknown } | null)?.app);
	if (!app) return Response.json({ err: getMessage().CONNECT_APP_NAME_INVALID }, { status: 400 });
	try {
		return Response.json({ data: await readConnectStatus(context.tenantId!, app) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("observability.read", POSTHandler, { requireDbConfig: true });
