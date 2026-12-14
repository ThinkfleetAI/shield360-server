import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";
import { recordAuditEvent } from "@/lib/audit/route";
import { renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import { centerCaller } from "@/lib/reports/center/generate";
import { centerError, NO_STORE, reportRouteId } from "@/lib/reports/center/route";
import { readReport, storedFileName } from "@/lib/reports/center/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/reports/center/<id>/download — one generated report of the
// caller's environment as a PDF file. A download hands data out of the
// console, so a monitoring provider's staff member is refused (the request
// guard refuses every /download path to them; this checks again). Audited.

async function GETHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const m = getMessage();
	const id = await reportRouteId(context);
	if (!id) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	try {
		const caller = await centerCaller(request);
		if (!caller.canDownload) return Response.json({ err: m.RC_DOWNLOAD_FORBIDDEN }, { status: 403, headers: NO_STORE });
		const report = await readReport(caller, id, caller);
		const pdf = await renderReportPdf(report.model, report.createdAt);
		await recordAuditEvent({
			action: "report.download",
			category: "access",
			targetType: "generated_report",
			targetId: report.id,
			metadata: { tenantId: caller.databaseConfigId, type: report.type, format: "pdf", named: report.named },
		}).catch(() => undefined);
		return new Response(Buffer.from(pdf), {
			headers: {
				"Cache-Control": "no-store",
				"X-Content-Type-Options": "nosniff",
				"Content-Type": "application/pdf",
				"Content-Disposition": `attachment; filename="${storedFileName(report, "pdf")}"`,
			},
		});
	} catch (err) {
		return centerError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("report_center.read", GETHandler, { requireDbConfig: true }));
