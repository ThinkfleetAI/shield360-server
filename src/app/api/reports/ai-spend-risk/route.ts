import getMessage from "@/constants/messages";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import type { MetricParams } from "@/lib/platform/common";
import { ReportPdfTooLargeError } from "@/lib/platform/governance/evidence-package/report-pdf";
import prisma from "@/lib/prisma";
import { reportCaller, reportError } from "@/lib/reports/ai-spend-risk/caller";
import { gatherAiSpendRiskData } from "@/lib/reports/ai-spend-risk/gather";
import { buildAiSpendRiskModel } from "@/lib/reports/ai-spend-risk/model";
import { parseReportPeriod, safeZone } from "@/lib/reports/ai-spend-risk/period";
import { AI_SPEND_RISK_FORMATS, renderAiSpendRiskHtml, renderAiSpendRiskPdf, reportFileName, type AiSpendRiskFormat } from "@/lib/reports/ai-spend-risk/render";
import { isValidTimeZone } from "@/lib/timezone";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/reports/ai-spend-risk?format=pdf|html&period=last30|month&month=YYYY-MM&tz=…
// The AI spend & risk report for the caller's environment: the last 30 days
// (a pilot's deliverable) or a calendar month in the organisation's zone.
// Aggregates only; people are pseudonymised unless the caller may view the
// collector's people. Recorded as data access.

async function GETHandler(request: Request) {
	const m = getMessage();
	const url = new URL(request.url);
	const format = (url.searchParams.get("format")?.trim() || "pdf") as AiSpendRiskFormat;
	if (!AI_SPEND_RISK_FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const tz = url.searchParams.get("tz");
	if (tz && !isValidTimeZone(tz)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	try {
		const caller = await reportCaller(request);
		const now = new Date();
		const org = await prisma.organisation.findUnique({ where: { id: caller.organisationId }, select: { timezone: true } });
		const zone = safeZone(tz || org?.timezone);
		const period = parseReportPeriod(url.searchParams, zone, now);
		if (!period) return Response.json({ err: m.AI_SPEND_RISK_PERIOD_INVALID }, { status: 400 });
		const params = {
			timeLimit: { start: period.start.toISOString(), end: period.end.toISOString(), type: "CUSTOM" },
			environment: getRequestEnvironment(request),
		} as MetricParams;
		const data = await gatherAiSpendRiskData(caller, period, { showPeople: caller.showPeople, params, now });
		const { model } = buildAiSpendRiskModel(data, { showPeople: caller.showPeople });
		await recordAuditEvent({
			action: "report.ai_spend_risk.export",
			category: "access",
			targetType: "ai_spend_risk_report",
			targetId: caller.databaseConfigId,
			metadata: { tenantId: caller.databaseConfigId, format, period: period.key, start: period.start.toISOString(), end: period.end.toISOString(), named: caller.showPeople },
		}).catch(() => undefined);
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Disposition": `attachment; filename="${reportFileName(data, format)}"` };
		if (format === "html") return new Response(renderAiSpendRiskHtml(model), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } });
		const pdf = await renderAiSpendRiskPdf(model, now);
		return new Response(Buffer.from(pdf), { headers: { ...headers, "Content-Type": "application/pdf" } });
	} catch (err) {
		if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413 });
		return reportError(err);
	}
}

export const GET = withRouteAccess("reports.read", GETHandler, { requireDbConfig: true });
