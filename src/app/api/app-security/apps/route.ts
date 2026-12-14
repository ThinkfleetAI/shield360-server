import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { listSecurityApps } from "@/lib/security/app-security/report";

export const dynamic = "force-dynamic";

// POST /api/app-security/apps
//
// SHIELD: security per app — the apps to offer in the app pickers on Data
// protection, Prompt injection and Sensitive data: apps with security records
// or LLM spans in the window. Names only. Body: { timeLimit? }.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	try {
		return Response.json({ data: await listSecurityApps(context.tenantId!, window) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true });
