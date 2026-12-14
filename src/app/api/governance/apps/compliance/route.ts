import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { findApp, getAppCompliance, isAppKey } from "@/lib/platform/governance/app-compliance";
import { parseControlsQuery } from "@/lib/platform/governance/controls";
import { FRAMEWORK_IDS } from "@/lib/platform/governance/controls/evaluate";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/apps/compliance?asset=otel:<key>&framework=&period=
//
// Compliance per app — one app's compliance view: its inventory record, EU AI
// Act classification and obligations, impact assessment, approved-model
// compliance of its calls, evaluation coverage, guard and injection counts,
// the retention in effect for its data, open findings tied to it, and the
// selected framework's control status computed for the app
// (lib/platform/governance/app-compliance). The app is looked up in the
// caller's own environment's inventory; an unknown key is 404, a malformed
// one 400. The environment comes from the session, never from the query.

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const asset = params.get("asset")?.trim() || "";
	if (!isAppKey(asset)) return Response.json({ err: m.CONTROLS_INVALID_PARAM("asset") }, { status: 400 });
	const [queryErr, query] = parseControlsQuery(params);
	if (queryErr || !query) return Response.json({ err: queryErr }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const now = new Date();
		const app = await findApp(tenantId, asset, now);
		if (!app) return Response.json({ err: m.APP_COMPLIANCE_NOT_FOUND }, { status: 404 });
		const view = await getAppCompliance(tenantId, app, { framework: query.framework ?? FRAMEWORK_IDS[0], period: query.period }, now);
		return Response.json({ data: view });
	} catch (err) {
		consoleLog(`App compliance could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true });
