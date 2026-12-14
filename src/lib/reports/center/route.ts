import getMessage from "@/constants/messages";
import { ReportPdfTooLargeError } from "@/lib/platform/governance/evidence-package/report-pdf";
import { ScheduleError } from "@/lib/reports/ai-spend-risk/schedule";
import { consoleLog } from "@/utils/log";
import { REPORT_ID } from "./types";

// SHIELD: the report center — what its routes share.

export const NO_STORE = { "Cache-Control": "private, no-store" };

/** A stored report's HTML is shown as a document of its own: no scripts, nothing loaded from elsewhere. */
export const REPORT_HTML_HEADERS = {
	"Cache-Control": "private, no-store",
	"X-Content-Type-Options": "nosniff",
	"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'self'",
	"Referrer-Policy": "no-referrer",
};

export function centerError(err: unknown): Response {
	const m = getMessage();
	if (err instanceof ScheduleError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	if (err instanceof ReportPdfTooLargeError) return Response.json({ err: m.EVIDENCE_TOO_LARGE }, { status: 413, headers: NO_STORE });
	consoleLog(`Report center request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: m.OPERATION_FAILED }, { status: 500, headers: NO_STORE });
}

/** The route's [id], when it is one. */
export async function reportRouteId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string | null> {
	const params = await context?.params;
	const id = params?.id;
	return typeof id === "string" && REPORT_ID.test(id) ? id : null;
}
