import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { parseWindow } from "@/lib/platform/collector/queries";
import getMessage from "@/constants/messages";
import { collectorReadError } from "@/lib/platform/collector/read-context";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { parseJsonBody } from "@/utils/request-json";
import { getInteractionsReport, parseInteractionFilters } from "@/lib/platform/compliance/ai-interactions";

export const dynamic = "force-dynamic";

// SHIELD: interaction records.
//
// POST /api/compliance/ai-interactions
//
// Every prompt submitted to an AI site in the caller's environment, window and
// filters: who, when, which app and model, account type, decision and kinds of
// data. Never the prompt or response text (see ./content). Each read is
// recorded in the audit log with its window and filters.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody<unknown>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const body = parsed.data as Record<string, unknown>;
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const [err, tenantId] = await resolveCollectorTenant(request);
	if (err || !tenantId) {
		return Response.json({ err: err || m.DATABASE_CONFIG_NOT_FOUND }, { status: err === "Unauthorized" ? 401 : 403 });
	}
	try {
		const data = await getInteractionsReport(tenantId, window, parseInteractionFilters(body), timeZoneOf(body));
		return Response.json({ data });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"compliance.ai-interactions.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	reportScope
);
