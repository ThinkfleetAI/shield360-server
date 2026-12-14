import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { chargebackError } from "@/lib/platform/finance/chargeback/route";
import { chargebackCaller } from "@/lib/platform/finance/chargeback/store";
import { chargebackStatement } from "@/lib/platform/finance/chargeback/statement";
import { statementCsv, statementReportModel } from "@/lib/platform/finance/chargeback/export";
import { ReportPdfTooLargeError, renderReportPdf } from "@/lib/platform/governance/evidence-package/report-pdf";

export const dynamic = "force-dynamic";

// SHIELD: chargeback — GET /api/finance/chargeback/statement/export?month=YYYY-MM&format=pdf|csv:
// the month's statement as a file, with every line's working. Recorded as
// data access.

const FORMATS = ["pdf", "csv"] as const;
type Format = (typeof FORMATS)[number];

async function GETHandler(request: Request) {
	const m = getMessage();
	const url = new URL(request.url);
	const format = (url.searchParams.get("format")?.trim() || "pdf") as Format;
	if (!FORMATS.includes(format)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const month = url.searchParams.get("month") ?? "";
	try {
		const caller = await chargebackCaller(request);
		const statement = await chargebackStatement(caller, month);
		await recordAuditEvent({
			action: "finance.chargeback.export",
			category: "access",
			targetType: "chargeback_statement",
			targetId: caller.organisationId,
			metadata: { format, month, mode: statement.mode },
		}).catch(() => undefined);
		const name = `shield360-${statement.mode}-statement_${statement.month}`;
		const headers = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };
		if (format === "csv") {
			return new Response(statementCsv(statement), { headers: { ...headers, "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}.csv"` } });
		}
		const prisma = (await import("@/lib/prisma")).default;
		const org = await prisma.organisation.findUnique({ where: { id: caller.organisationId }, select: { name: true } });
		const pdf = await renderReportPdf(statementReportModel(statement, org?.name ?? ""), new Date(statement.generatedAt));
		return new Response(Buffer.from(pdf), { headers: { ...headers, "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${name}.pdf"` } });
	} catch (err) {
		if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413 });
		return chargebackError(err);
	}
}

export const GET = withRouteAccess("costs.read", GETHandler, { organisationWide: true });
