import { SERVER_EVENTS } from "@/constants/events";
import { getBoardLayout } from "@/lib/platform/manage-dashboard/board";
import { toExportDashboardPayload } from "@/lib/platform/manage-dashboard/board-format";
import PostHogServer from "@/lib/posthog";
import { NextRequest } from "next/server";
// SHIELD: dashboard permissions (withRouteAccess also applies the module gate).
import { withRouteAccess } from "@/lib/access/route-access";
import { withResolvedParams } from "@/lib/next/route-params";

// Export board layout
async function moduleGatedGET(
	_: NextRequest,
	{ params: { id } }: { params: { id: string } }
) {
	const startTimestamp = Date.now();
	const res = await getBoardLayout(id);
	PostHogServer.fireEvent({
		event: res.err
			? SERVER_EVENTS.DASHBOARD_LAYOUT_EXPORT_FAILURE
			: SERVER_EVENTS.DASHBOARD_LAYOUT_EXPORT_SUCCESS,
		startTimestamp,
	});
	if (res.err) {
		return new Response(JSON.stringify({ error: res.err }), {
			status: 404,
			headers: { "Content-Type": "application/json" },
		});
	}
	const payload = toExportDashboardPayload(
		res.data as unknown as Record<string, unknown>
	);
	const json = JSON.stringify(payload, null, 2);
	const title =
		typeof payload.title === "string" && payload.title
			? payload.title
			: id;
	return new Response(json, {
		status: 200,
		headers: {
			"Content-Type": "application/json",
			"Content-Disposition": `attachment; filename=shield360-dashboard-${title}-layout.json`,
		},
	});
}

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withResolvedParams(withRouteAccess("dashboard.read", moduleGatedGET));
