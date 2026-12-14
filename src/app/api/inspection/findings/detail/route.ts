import { appNameOf } from "@/lib/security/app-identity";
import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";
import {
	listFindings,
	parseSeverityFilter,
} from "@/lib/platform/connectors/inspection/findings";

export const dynamic = "force-dynamic";

// POST /api/inspection/findings/detail — individual findings, most severe
// first. Every row carries a redacted excerpt, never a matched value.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;

	const body = (context.body || {}) as Record<string, unknown>;
	try {
		const data = await listFindings(context.tenantId!, {
			scanId: typeof body.scanId === "string" ? body.scanId : undefined,
			severity: parseSeverityFilter(body.severity),
			entity: typeof body.entity === "string" ? body.entity : undefined,
			userName: typeof body.userName === "string" ? body.userName : undefined,
			// SHIELD: security per app.
			app: appNameOf(body.app) || undefined,
			limit: Number(body.limit) || undefined,
		});
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog("sensitive-data.findings.read", withRouteAccess("inspection.view", POSTHandler, {
	requireDbConfig: true,
}), (body) => ({
	targetType: "person",
	targetId: typeof body.userName === "string" ? body.userName : undefined,
	metadata: { scanId: body.scanId, entity: body.entity, severity: body.severity, userName: body.userName },
}));
