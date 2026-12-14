import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { getInjectionEventsReport, parseInjectionFilters } from "@/lib/platform/compliance/injection-events";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";

export const dynamic = "force-dynamic";

// POST /api/compliance/injection-events
//
// SHIELD: the Prompt injection report for the caller's tenant, window and
// filters. Tenant comes from the caller's current project and environment,
// never from the body.

async function POSTHandler(request: Request) {
	// The body is the window and filters; anything but a JSON object is refused.
	const parsed = await parseJsonBody(request.clone(), getMessage().MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	if (!parsed.data || typeof parsed.data !== "object" || Array.isArray(parsed.data)) {
		return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	}
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		const [report, policy] = await Promise.all([
			getInjectionEventsReport(context.tenantId!, window, parseInjectionFilters(context.body), timeZoneOf(context.body)),
			getCollectorPolicy(context.tenantId!).catch(() => null),
		]);
		// The modes, so the screen can say when nothing is being checked.
		const modes = { agents: policy?.injectionMode || "warn", gateway: policy?.gatewayInjectionMode || "warn" };
		return Response.json({ data: { ...report, modes } });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"compliance.prompt-injection.read",
	withRouteAccess("compliance.injection.view", POSTHandler, { requireDbConfig: true }),
	reportScope
);
