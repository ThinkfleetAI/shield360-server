import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { BEHAVIOR_HEADERS, withBehaviorScope } from "@/lib/behavior/scope";
import { getBehaviorSettings, listFindings } from "@/lib/behavior/store";
import { isBehaviorStatus, type BehaviorStatus } from "@/lib/behavior/shared";

export const dynamic = "force-dynamic";

// GET /api/telemetry/behavior/findings[?status=active|open|acknowledged|resolved]
//
// SHIELD: behavior engine — the current environment's findings, newest first
// (active ones by default), with whether the engine is on for the
// organisation and whether the caller may triage. Security findings only
// where the organisation holds Security and the caller may view runtime
// protection (scope.ts).

async function GETHandler(request: Request) {
	const raw = new URL(request.url).searchParams.get("status") ?? "active";
	if (raw !== "active" && !isBehaviorStatus(raw)) {
		return Response.json({ err: getMessage().BEHAVIOR_ERROR_INVALID_STATUS }, { status: 400, headers: BEHAVIOR_HEADERS });
	}
	const status = raw as BehaviorStatus | "active";
	return withBehaviorScope(request, async (scope) => {
		const [findings, settings] = await Promise.all([
			listFindings(scope.databaseConfigId, { status, includeSecurity: scope.includeSecurity }),
			getBehaviorSettings(scope.organisationId),
		]);
		return { findings, enabled: settings.enabled, canManage: scope.canManage, securityVisible: scope.includeSecurity };
	});
}

export const GET = withRouteAccess("observability.read", GETHandler, { requireDbConfig: true });
