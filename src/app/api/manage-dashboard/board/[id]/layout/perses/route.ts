import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { getBoardLayout } from "@/lib/platform/manage-dashboard/board";
import { persesYaml, toPerses } from "@/lib/platform/manage-dashboard/perses";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: dashboards as code.
// GET /api/manage-dashboard/board/:id/layout/perses[?format=json] — the board as a Perses
// Dashboard. YAML (the default) lists what was not exported, and why, in its header
// comment; JSON carries the count in X-Shield360-Not-Exported.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function GETHandler(request: Request, context: { params: { id: string } | Promise<{ id: string }> }) {
	const m = getMessage();
	const { id } = await context.params;
	if (!UUID.test(id || "")) return Response.json({ err: m.BOARD_DATA_NOT_FOUND }, { status: 400 });
	const res = await getBoardLayout(id);
	if (res.err || !res.data) return Response.json({ err: m.BOARD_DATA_NOT_FOUND }, { status: 404 });
	const out = toPerses(res.data as unknown as Record<string, unknown>, "shield360");
	const json = new URL(request.url).searchParams.get("format") === "json";
	const name = String((out.dashboard.metadata as { name: string }).name);
	return new Response(json ? JSON.stringify(out.dashboard, null, 2) : persesYaml(out), {
		status: 200,
		headers: {
			"Content-Type": json ? "application/json; charset=utf-8" : "application/yaml; charset=utf-8",
			"Content-Disposition": `attachment; filename="${name}.perses.${json ? "json" : "yaml"}"`,
			"Cache-Control": "private, no-store",
			"X-Shield360-Not-Exported": String(out.skipped.length),
		},
	});
}

export const GET = withResolvedParams(withRouteAccess("dashboard.read", GETHandler, { requireDbConfig: true }));
