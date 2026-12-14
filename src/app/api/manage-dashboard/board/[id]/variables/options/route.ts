import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { getBoardVariables } from "@/lib/platform/manage-dashboard/board";
import { variableOptions } from "@/lib/platform/manage-dashboard/variable-options";
import type { MetricParams } from "@/lib/platform/common";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: dashboard variables — the values each of a board's variables can
// take, for the variable bar. The query-run route works them out again on its
// own; this list is presentation only.
// POST /api/manage-dashboard/board/:id/variables/options  { filter }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function POSTHandler(request: Request, context: { params: { id: string } | Promise<{ id: string }> }) {
	const m = getMessage();
	const { id } = await context.params;
	if (!UUID.test(id || "")) return Response.json({ err: m.BOARD_DATA_NOT_FOUND }, { status: 400 });
	let body: { filter?: unknown };
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MANAGE_MODELS_INVALID_JSON }, { status: 400 });
	}
	const environment = request.headers.get("x-shield360-environment") || undefined;
	const raw = body?.filter && typeof body.filter === "object" ? (body.filter as Record<string, unknown>) : {};
	const filter = { ...raw, environment: raw.environment || environment } as MetricParams;
	const variables = await getBoardVariables(id);
	const entries = await Promise.all(variables.map(async (v) => [v.name, await variableOptions(id, v, filter)] as const));
	return Response.json({ data: Object.fromEntries(entries) });
}

export const POST = withResolvedParams(withRouteAccess("dashboard.read", POSTHandler));
