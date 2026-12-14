import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { renderReportHtml } from "@/lib/platform/governance/evidence-package/report";
import { ReportPdfTooLargeError, renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import { getAssessment } from "@/lib/platform/governance/impact";
import { assessmentReport } from "@/lib/platform/governance/impact/report";
import { isAssessmentId } from "@/lib/platform/governance/impact/types";
import { environmentName } from "@/lib/platform/governance/report-format";
import { isAuditorPrincipal, userNames } from "@/lib/platform/governance/user-names";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { consoleLog } from "@/utils/log";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/governance/impact-assessments/<id>/export?format=pdf|html —
// one assessment as a document to file: its facts, judgements and history,
// drawn by the evidence package's report renderers. Reads only, in the
// caller's own database config; recorded as data access. Auditors may
// download it (lib/auditor/policy.ts).

type Context = { params?: { id?: string } };

const fileSafe = (value: string) => value.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "asset";

async function GETHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isAssessmentId(id)) return Response.json({ err: m.IMPACT_INVALID_ID }, { status: 400 });
	const format = new URL(request.url).searchParams.get("format")?.trim() || "pdf";
	if (format !== "pdf" && format !== "html") return Response.json({ err: m.CONTROLS_INVALID_PARAM("format") }, { status: 400 });
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const now = new Date();
		const assessment = await getAssessment(tenantId, id, now);
		if (!assessment) return Response.json({ err: m.IMPACT_NOT_FOUND }, { status: 404 });
		const prisma = (await import("@/lib/prisma")).default;
		const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { environment: true, project: { select: { name: true } } } });
		// SHIELD: prose names the environment and the people; ids stay in the records.
		const environment = environmentName(config?.project?.name, config?.environment) || tenantId;
		const principal = await currentPrincipal(request);
		const names = await userNames([assessment.approvedByUserId, ...assessment.events.map((e) => e.actorUserId)], { auditor: isAuditorPrincipal(principal) });
		const model = assessmentReport(assessment, environment, now, names);
		const name = `shield360-impact-assessment_${fileSafe(assessment.assetName || assessment.assetKey)}_v${assessment.version}_${now.toISOString().slice(0, 10)}`;
		await recordAuditEvent({
			action: "impact_assessments.export",
			category: "access",
			targetType: "impact_assessment",
			targetId: id,
			metadata: { tenantId, format, assetKey: assessment.assetKey, version: assessment.version, status: assessment.status },
		}).catch(() => undefined);
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
		if (format === "html") {
			return new Response(renderReportHtml(model), {
				headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.html"` },
			});
		}
		const pdf = await renderReportPdf(model, now);
		return new Response(Buffer.from(pdf), { headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` } });
	} catch (err) {
		if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413 });
		consoleLog(`Impact assessment export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withResolvedParams(withRouteAccess("compliance.read", GETHandler, { requireDbConfig: true }));
