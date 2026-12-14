import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { renderReportHtml } from "@/lib/platform/governance/evidence-package/report";
import { ReportPdfTooLargeError, renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import { exhibitBExport, isExhibitBForm } from "@/lib/platform/governance/ais-program";
import { exhibitBCsv, exhibitBJson, exhibitBReport } from "@/lib/platform/governance/ais-program/export";
import { AIS_READ_ACCESS, ROUTE_OPTIONS, answer, badRequest, viewerOf } from "@/lib/platform/governance/ais-program/routes";

export const dynamic = "force-dynamic";

// SHIELD: NAIC AIS Program — GET /api/governance/ais-program/exhibit-b/export?form=checklist|narrative&format=pdf|html|csv|json
//
// The completed Exhibit B as a file: under the filing profile's header, every
// item in the Supplement's order and wording with its documents (and pages),
// Shield360 evidence and response; then the documents referenced and the
// subject-matter experts. PDF and HTML are drawn by the evidence package's
// report renderers; CSV and JSON carry every answer in full. Reads only;
// recorded as data access.

const FORMATS = ["pdf", "html", "csv", "json"] as const;
type Format = (typeof FORMATS)[number];

async function GETHandler(request: Request) {
	const m = getMessage();
	const params = new URL(request.url).searchParams;
	const form = params.get("form") || "checklist";
	const format = (params.get("format") || "pdf") as Format;
	if (!isExhibitBForm(form)) return badRequest(m.AIS_FIELD_INVALID(m.NAIC_FORM_LABEL));
	if (!FORMATS.includes(format)) return badRequest(m.NAIC_INVALID_FORMAT);
	const [denied, viewer] = await viewerOf(request);
	if (denied) return denied;
	return answer("Exhibit B export", async () => {
		const now = new Date();
		const data = await exhibitBExport(viewer.organisationId, form, now);
		await recordAuditEvent({
			action: "ais_program.exhibit_b.export",
			category: "access",
			targetType: "naic_exhibit_b",
			targetId: viewer.organisationId,
			metadata: { organisationId: viewer.organisationId, form, format, answered: data.summary.answered, partial: data.summary.partial, missing: data.summary.missing },
		}).catch(() => undefined);
		const name = `naic-exhibit-b-${form}_${now.toISOString().slice(0, 10)}`;
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
		const file = (body: BodyInit, type: string, ext: string) =>
			new Response(body, { headers: { ...headers, "Content-Type": type, "Content-Disposition": `attachment; filename="${name}.${ext}"` } });
		if (format === "csv") return file(exhibitBCsv(data), "text/csv; charset=utf-8", "csv");
		if (format === "json") return file(exhibitBJson(data), "application/json; charset=utf-8", "json");
		const model = exhibitBReport(data);
		if (format === "html") return file(renderReportHtml(model), "text/html; charset=utf-8", "html");
		try {
			return file(Buffer.from(await renderReportPdf(model, now)), "application/pdf", "pdf");
		} catch (err) {
			if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413 });
			throw err;
		}
	});
}

export const GET = withRouteAccess(AIS_READ_ACCESS, GETHandler, ROUTE_OPTIONS);
