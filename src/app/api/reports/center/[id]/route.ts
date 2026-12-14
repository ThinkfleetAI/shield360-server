import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";
import { recordAuditEvent } from "@/lib/audit/route";
import { renderReportHtml } from "@/lib/platform/governance/evidence-package/report";
import { centerCaller } from "@/lib/reports/center/generate";
import { centerError, NO_STORE, REPORT_HTML_HEADERS, reportRouteId } from "@/lib/reports/center/route";
import { readReport } from "@/lib/reports/center/store";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/reports/center/<id> — one generated report of the caller's
// environment, as the self-contained HTML page it was drawn as, to read in
// the browser. 404 for another environment's report; 403 when it names
// people the reader may not see. Recorded as data access.

async function GETHandler(request: Request, context: { params?: Record<string, string> | Promise<Record<string, string>> }) {
	const id = await reportRouteId(context);
	if (!id) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	try {
		const caller = await centerCaller(request);
		const report = await readReport(caller, id, caller);
		await recordAuditEvent({
			action: "report.view",
			category: "access",
			targetType: "generated_report",
			targetId: report.id,
			metadata: { tenantId: caller.databaseConfigId, type: report.type, provider: caller.provider },
		}).catch(() => undefined);
		return new Response(renderReportHtml(report.model), { headers: { ...REPORT_HTML_HEADERS, "Content-Type": "text/html; charset=utf-8" } });
	} catch (err) {
		return centerError(err);
	}
}

export const GET = withResolvedParams(withRouteAccess("report_center.read", GETHandler, { requireDbConfig: true }));
