import { withRouteAccess } from "@/lib/access/route-access";
import { getRequestEnvironment } from "@/constants/shield360-context";
import { AI_CODE_NO_PROJECT } from "@/constants/messages/en";
import type { MetricParams, TimeLimit } from "@/lib/platform/common";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { requireCurrentProject } from "@/lib/platform/connectors/pull/crud";
import { executiveSummary } from "@/lib/platform/executive/summary";

export const dynamic = "force-dynamic";

// POST /api/executive/summary — what AI costs, whose it is, and what it
// produced, joined by person and department.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	let projectId: string;
	try {
		projectId = (await requireCurrentProject()).projectId;
	} catch {
		return Response.json({ err: AI_CODE_NO_PROJECT }, { status: 400 });
	}
	const body = (context.body || {}) as { timeLimit?: TimeLimit; selectedConfig?: unknown; environment?: unknown };
	const params = {
		timeLimit: { start: window.start.toISOString(), end: window.end.toISOString(), type: body.timeLimit?.type || "CUSTOM" },
		selectedConfig: body.selectedConfig,
		environment: typeof body.environment === "string" ? body.environment : getRequestEnvironment(request),
	} as MetricParams;
	try {
		return Response.json({ data: await executiveSummary(context.tenantId!, projectId, window, params) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withRouteAccess("costs.read", POSTHandler, { requireDbConfig: true });
