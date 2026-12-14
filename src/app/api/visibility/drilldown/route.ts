import { reportScope, withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { timeZoneOf } from "@/lib/timezone";
import {
	DrilldownKind,
	getDrilldown,
} from "@/lib/platform/collector/drilldown";
import { parseWindow } from "@/lib/platform/collector/queries";
import { subjectOf } from "@/lib/platform/collector/subject";
import {
	collectorReadError,
	collectorRequestContext,
} from "@/lib/platform/collector/read-context";

export const dynamic = "force-dynamic";

// POST /api/visibility/drilldown — one row of the overview, opened up: who
// used it, on which machines, what it relates to, and when.

const KINDS: DrilldownKind[] = ["model", "project", "tool", "repository", "app", "service"];

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const [rangeErr, window] = parseWindow(context.body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });

	const body = (context.body || {}) as Record<string, unknown>;
	const kind = KINDS.find((candidate) => candidate === body.kind);
	const value = typeof body.value === "string" ? body.value : "";
	if (!kind || !value) {
		return Response.json({ err: "Nothing to open." }, { status: 400 });
	}

	try {
		const data = await getDrilldown(window, context.tenantId!, {
			kind,
			value,
			tool: typeof body.tool === "string" ? body.tool : undefined,
		}, subjectOf(body), timeZoneOf(body));
		return Response.json({ data: [data] });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog("visibility.drilldown.read", withRouteAccess("metrics.read", POSTHandler, {
	requireDbConfig: true,
}), (body) => {
	const scope = reportScope(body);
	return {
		...scope,
		metadata: { ...scope.metadata, kind: body.kind, value: body.value },
	};
});
