import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { financeLedger } from "@/lib/platform/finance/ledger";
import { financePackCsv, financePackModel } from "@/lib/platform/finance/pack";
import { renderReportHtml } from "@/lib/platform/governance/evidence-package/report";
import { ReportPdfTooLargeError, renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";
import { isValidTimeZone } from "@/lib/timezone";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: GET /api/finance/export?format=pdf|html|csv&start=…&end=…&tz=… — the
// CFO pack: the ledger for a period with its working and line items, in the
// caller's own database config. Recorded as data access.

const FORMATS = ["pdf", "html", "csv"] as const;
type Format = (typeof FORMATS)[number];

async function GETHandler(request: Request) {
	const m = getMessage();
	const url = new URL(request.url);
	const format = (url.searchParams.get("format")?.trim() || "pdf") as Format;
	if (!FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	// A pack names its period: both ends are required, never defaulted.
	const start = url.searchParams.get("start");
	const end = url.searchParams.get("end");
	if (!start || !end) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [rangeErr, window] = parseWindow({ timeLimit: { start, end } });
	if (rangeErr || !window) return Response.json({ err: rangeErr || m.MALFORMED_INPUTS }, { status: 400 });
	const tz = url.searchParams.get("tz");
	const zone = isValidTimeZone(tz) ? tz : "UTC";
	const [tenantErr, tenantId] = await resolveCollectorTenant(request);
	if (tenantErr || !tenantId) {
		return Response.json({ err: tenantErr || m.DATABASE_CONFIG_NOT_FOUND }, { status: tenantErr === "Unauthorized" ? 401 : 403 });
	}
	try {
		const now = new Date();
		const ledger = await financeLedger(tenantId, window, zone);
		const name = `shield360-cfo-pack_${window.start.toISOString().slice(0, 10)}_${window.end.toISOString().slice(0, 10)}`;
		await recordAuditEvent({
			action: "finance.export",
			category: "access",
			targetType: "finance_pack",
			targetId: tenantId,
			metadata: { tenantId, format, start: window.start.toISOString(), end: window.end.toISOString() },
		}).catch(() => undefined);
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
		if (format === "csv") {
			return new Response(financePackCsv(ledger), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
		}
		const prisma = (await import("@/lib/prisma")).default;
		const config = await prisma.databaseConfig.findUnique({ where: { id: tenantId }, select: { environment: true, project: { select: { name: true } } } });
		const environment = `${[config?.project?.name, config?.environment].filter(Boolean).join(" / ")} (${tenantId})`;
		const model = financePackModel(ledger, environment, now);
		if (format === "html") {
			return new Response(renderReportHtml(model), { headers: { ...headers, "Content-Type": "text/html; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.html"` } });
		}
		const pdf = await renderReportPdf(model, now);
		return new Response(Buffer.from(pdf), { headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` } });
	} catch (err) {
		if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413 });
		consoleLog(`Finance export failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { requireDbConfig: true });
