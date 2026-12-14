import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { runCheckScan } from "@/lib/platform/analyst/checks/scan";
import { checksStatus, nextManualRun, parseRunRequest } from "@/lib/platform/analyst/checks/status";
import { AnalystError, withAnalystScope } from "@/lib/platform/analyst/scope";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// GET  /api/analyst/checks — the analyst's own checks in the caller's current
//   environment: when they last ran, the open cost findings' monthly saving,
//   and when "Run checks now" may next be used.
// POST /api/analyst/checks — { kind?: CheckKind }: run the checks
//   now (analyst.manage). At most once every ten minutes per environment,
//   and never while a scan of it is running. The checks need no model; the
//   analyst's explanations follow only when it is on.

async function GETHandler(request: Request) {
	return withAnalystScope(request, (scope) => checksStatus(scope.databaseConfigId, scope.canManage));
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const [err, kinds] = parseRunRequest(parsed.data);
	if (err || !kinds) return Response.json({ err }, { status: 400 });
	return withAnalystScope(request, async (scope) => {
		const now = new Date();
		const last = await prisma.analystCheckScan.findUnique({ where: { databaseConfigId: scope.databaseConfigId }, select: { lastStartedAt: true } });
		if (nextManualRun(last?.lastStartedAt, now)) throw new AnalystError(m.ANALYST_CHECKS_TOO_SOON, 429);
		const result = await runCheckScan(
			{ organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId },
			{ kinds, trigger: "manual", userId: scope.userId, now }
		);
		if (!result.ok) throw new AnalystError(result.reason === "busy" ? m.ANALYST_CHECKS_BUSY : m.ANALYST_REQUEST_FAILED, result.reason === "busy" ? 409 : 500);
		await recordAuditEvent({
			action: "analyst.checks.run",
			category: "change",
			targetType: "analyst_checks",
			targetId: scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, kinds, raised: result.summary.raised, resolved: result.summary.resolved, failedChecks: result.summary.failedChecks.length },
		});
		return { summary: result.summary, status: await checksStatus(scope.databaseConfigId, scope.canManage) };
	});
}

export const GET = withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("analyst.manage", POSTHandler, { requireDbConfig: true });
