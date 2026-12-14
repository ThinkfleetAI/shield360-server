import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { reconcileSpend } from "@/lib/platform/spend/reconcile";

export const dynamic = "force-dynamic";

// POST /api/costs/reconcile — what the vendors billed against what Shield360
// estimated, on the same basis, with the reasons they differ.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	const body = (context.body || {}) as { timeLimit?: TimeLimit; selectedConfig?: unknown; environment?: unknown };
	const params: MetricParams = {
		timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: body.timeLimit?.type || "CUSTOM" },
		selectedConfig: body.selectedConfig,
		environment: typeof body.environment === "string" ? body.environment : getRequestEnvironment(request),
	} as MetricParams;

	try {
		return Response.json({ data: await reconcileSpend(context.tenantId!, window, params) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
