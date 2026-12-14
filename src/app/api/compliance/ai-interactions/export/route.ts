import getMessage from "@/constants/messages";
import { reportScope, withAccessLog } from "@/lib/audit/route";
import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import {
	interactionsCsv,
	interactionsJsonl,
	parseExportFormat,
	parseInteractionFilters,
	readInteractionsForExport,
} from "@/lib/platform/compliance/ai-interactions";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: interaction records.
//
// POST /api/compliance/ai-interactions/export
//   { timeLimit, ...filters, format: "csv" | "json", includeContent?: boolean }
//
// Every record the Interactions page matches, as CSV or JSON Lines evidence.
// Metadata only, unless `includeContent` is asked for: then the caller must
// also hold "Read stored AI interaction text", and the stored prompt and
// response text (where the organisation keeps it) is included. The audit
// record names the format and whether content was included.

const CONTENT_ACCESS = "compliance.interactions.content";

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody<Record<string, unknown>>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const body = parsed.data;
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const includeContent = body.includeContent === true;
	if (includeContent) {
		const denied = await requireRouteAccess(CONTENT_ACCESS, request);
		if (denied) return denied;
	}
	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return Response.json({ err: err || m.DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 });
	}
	const format = parseExportFormat(body.format);
	try {
		const rows = await readInteractionsForExport(tenantId, window, parseInteractionFilters(body), includeContent);
		const day = (d: Date) => d.toISOString().slice(0, 10);
		const name = `shield360-ai-interactions_${day(window.start)}_${day(window.end)}`;
		return new Response(format === "json" ? interactionsJsonl(rows) : interactionsCsv(rows, includeContent), {
			headers: {
				"Content-Type": format === "json" ? "application/x-ndjson; charset=utf-8" : "text/csv; charset=utf-8",
				"Content-Disposition": `attachment; filename="${name}.${format === "json" ? "jsonl" : "csv"}"`,
				"Cache-Control": "no-store",
			},
		});
	} catch (error) {
		return collectorReadError(error);
	}
}

export const POST = withAccessLog(
	"compliance.ai-interactions.export",
	withRouteAccess("compliance.dataprotection.export", POSTHandler, { requireDbConfig: true }),
	(body) => {
		const scope = reportScope(body);
		return {
			...scope,
			metadata: { ...scope.metadata, format: parseExportFormat(body.format), includeContent: body.includeContent === true },
		};
	}
);
