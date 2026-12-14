import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { analystAllowance } from "@/lib/platform/analyst/budget";
import { requestInvestigation } from "@/lib/platform/analyst/investigation/enqueue";
import { investigationsForAlerts, parseAlertIds } from "@/lib/platform/analyst/investigation/view";
import { describeAnalystModel, environmentForAlert } from "@/lib/platform/analyst/model";
import { AnalystError, withAnalystScope } from "@/lib/platform/analyst/scope";
import { getAnalystSettings } from "@/lib/platform/analyst/settings";
import { isAnalystId } from "@/lib/platform/analyst/types";
import { parseJsonBody } from "@/utils/request-json";
// SHIELD: hosted fair use.
import { checkPlatformAiAllowance } from "@/lib/billing/fair-use";

export const dynamic = "force-dynamic";

// GET  /api/analyst/investigations?alertIds=a,b,c — each alert's
//   investigation (none, pending, running, done, skipped and why, failed), with
//   its finding, for the alerts the caller's inbox shows.
// POST /api/analyst/investigations — { alertId }: "Investigate now", for an
//   alert the analyst did not take on its own. Subject to the analyst being
//   on, a model being configured, and the budget and hourly cap.

async function GETHandler(request: Request) {
	const m = getMessage();
	const ids = parseAlertIds(new URL(request.url).searchParams.get("alertIds"));
	if (!ids) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	return withAnalystScope(request, async (scope) => ({ items: await investigationsForAlerts(scope, ids), canManage: scope.canManage }));
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const alertId = (parsed.data as { alertId?: unknown } | null)?.alertId;
	if (!isAnalystId(alertId)) return Response.json({ err: m.ANALYST_INVALID_ID }, { status: 400 });
	return withAnalystScope(
		request,
		async (scope) => {
			const settings = await getAnalystSettings(scope.organisationId);
			if (!settings.enabled) throw new AnalystError(m.ANALYST_DISABLED, 409);
			const alert = await prisma.alertEvent.findFirst({
				where: { id: alertId, organisationId: scope.organisationId, OR: [{ projectId: scope.projectId }, { projectId: null }] },
				select: { organisationId: true, projectId: true, databaseConfigId: true },
			});
			if (!alert) throw new AnalystError(m.ANALYST_ALERT_NOT_FOUND, 404);
			const environment = await environmentForAlert(alert);
			const model = await describeAnalystModel(environment);
			if (!model.configured) throw new AnalystError(m.ANALYST_NO_MODEL, 409);
			// SHIELD: hosted fair use — the month's AI on Shield360's own model is used up.
			if (model.managed && (await checkPlatformAiAllowance(scope.organisationId, "analyst"))) {
				throw new AnalystError(m.FAIR_USE_ANALYST_PAUSED, 402);
			}
			const allowance = await analystAllowance(scope.organisationId, settings);
			if (!allowance.ok) throw new AnalystError(allowance.reason === "budget" ? m.ANALYST_BUDGET_SPENT : m.ANALYST_HOURLY_CAP_REACHED, 429);
			const result = await requestInvestigation(scope, alertId, scope.userId);
			if (!result.ok) {
				throw new AnalystError(
					result.why === "not_found" ? m.ANALYST_ALERT_NOT_FOUND : result.why === "already_done" ? m.ANALYST_ALREADY_INVESTIGATED : m.ANALYST_ALREADY_QUEUED,
					result.why === "not_found" ? 404 : 409
				);
			}
			await recordAuditEvent({
				action: "analyst.investigation.request",
				category: "change",
				targetType: "alert_event",
				targetId: alertId,
				metadata: { tenantId: scope.databaseConfigId },
			});
			const [view] = await investigationsForAlerts(scope, [alertId]);
			return { investigation: view ?? null };
		},
		202
	);
}

export const GET = withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("analyst.manage", POSTHandler, { requireDbConfig: true });
