import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { narrativeView } from "@/lib/platform/analyst/narrative/view";
import { nextNarrativeRun, runNarrative } from "@/lib/platform/analyst/narrative/schedule";
import { AnalystError, withAnalystScope } from "@/lib/platform/analyst/scope";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// GET  /api/analyst/narrative — the latest weekly briefing in the caller's
//   current environment, for the Weekly briefing card.
// POST /api/analyst/narrative — {}: write this week's briefing now
//   (analyst.manage). At most once every ten minutes per environment, never
//   while one is being written. Audited.

async function GETHandler(request: Request) {
	return withAnalystScope(request, (scope) => narrativeView(scope));
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length) {
		return Response.json({ err: m.ANALYST_NARRATIVE_INVALID_REQUEST }, { status: 400 });
	}
	return withAnalystScope(request, async (scope) => {
		const now = new Date();
		const last = await prisma.analystCheckScan.findUnique({ where: { databaseConfigId: scope.databaseConfigId }, select: { narrativeStartedAt: true } });
		if (nextNarrativeRun(last?.narrativeStartedAt, now)) throw new AnalystError(m.ANALYST_NARRATIVE_TOO_SOON, 429);
		const result = await runNarrative({ organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId }, { now });
		if (!result.ok) throw new AnalystError(result.reason === "busy" ? m.ANALYST_NARRATIVE_BUSY : m.ANALYST_REQUEST_FAILED, result.reason === "busy" ? 409 : 500);
		await recordAuditEvent({
			action: "analyst.narrative.run",
			category: "change",
			targetType: "analyst_finding",
			targetId: result.outcome.finding.id,
			metadata: { tenantId: scope.databaseConfigId, week: result.week.key, source: result.outcome.source },
		});
		return narrativeView(scope, now);
	});
}

export const GET = withRouteAccess("analyst.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("analyst.manage", POSTHandler, { requireDbConfig: true });
