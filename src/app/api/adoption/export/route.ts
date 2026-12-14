import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { adoptionCsv, adoptionPackModel } from "@/lib/platform/adoption/pack";
import { adoptionReport } from "@/lib/platform/adoption/read";
import { adoptionScope, AdoptionScopeError } from "@/lib/platform/adoption/scope";
import { parseWindow } from "@/lib/platform/collector/queries";
import { ReportPdfTooLargeError, renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import prisma from "@/lib/prisma";
import { isValidTimeZone } from "@/lib/timezone";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/adoption/export?format=pdf|csv&start=…&end=…&tz=… — the
// adoption & ROI report for a period, with its assumptions and calculation
// trail, from the caller's own database config. Recorded as data access.
// Counts only: nobody is named in it.

const FORMATS = ["pdf", "csv"] as const;
type Format = (typeof FORMATS)[number];

async function GETHandler(request: Request) {
	const m = getMessage();
	const url = new URL(request.url);
	const format = (url.searchParams.get("format")?.trim() || "pdf") as Format;
	if (!FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	// A report names its period: both ends are required, never defaulted.
	const start = url.searchParams.get("start");
	const end = url.searchParams.get("end");
	if (!start || !end) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [rangeErr, window] = parseWindow({ timeLimit: { start, end } });
	if (rangeErr || !window) return Response.json({ err: rangeErr || m.MALFORMED_INPUTS }, { status: 400 });
	const tz = url.searchParams.get("tz");
	try {
		const scope = await adoptionScope(request);
		const now = new Date();
		const report = await adoptionReport({ ...scope, window, zone: isValidTimeZone(tz) ? tz : "UTC" });
		const name = `shield360-adoption-roi_${window.start.toISOString().slice(0, 10)}_${window.end.toISOString().slice(0, 10)}`;
		await recordAuditEvent({
			action: "adoption.export",
			category: "access",
			targetType: "adoption_report",
			targetId: scope.tenantId,
			metadata: { tenantId: scope.tenantId, format, start: window.start.toISOString(), end: window.end.toISOString() },
		}).catch(() => undefined);
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
		if (format === "csv") {
			return new Response(adoptionCsv(report), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
		}
		const config = await prisma.databaseConfig.findUnique({ where: { id: scope.tenantId }, select: { environment: true, project: { select: { name: true } } } });
		const environment = `${[config?.project?.name, config?.environment].filter(Boolean).join(" / ")} (${scope.tenantId})`;
		const pdf = await renderReportPdf(adoptionPackModel(report, environment, now), now);
		return new Response(Buffer.from(pdf), { headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` } });
	} catch (err) {
		if (err instanceof AdoptionScopeError) return Response.json({ err: err.message }, { status: err.status });
		if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413 });
		consoleLog(`Adoption export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
