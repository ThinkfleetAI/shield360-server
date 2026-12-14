import { SERVER_EVENTS } from "@/constants/events";
import {
	getBoardLayout,
	updateBoardLayout,
} from "@/lib/platform/manage-dashboard/board";
import PostHogServer from "@/lib/posthog";
import { NextRequest } from "next/server";
// SHIELD: audited, and refused while a self-hosted licence is read-only.
import { withAudit } from "@/lib/audit/route";
// SHIELD: dashboard permissions (withRouteAccess also applies the module gate).
import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { withResolvedParams } from "@/lib/next/route-params";

// Get board layout
async function moduleGatedGET(
	_: NextRequest,
	{ params: { id } }: { params: { id: string } }
) {
	const res = await getBoardLayout(id);
	return Response.json(res);
}

// Update board layout
async function PUTHandler(
	request: NextRequest,
	{ params }: { params: { id: string } }
) {
	const startTimestamp = Date.now();
	let layoutConfig: unknown;
	try {
		layoutConfig = await request.json();
	} catch {
		return Response.json({ err: getMessage().BOARD_IMPORT_INVALID_JSON }, { status: 400 });
	}
	const boardId = params.id;

	const res = await updateBoardLayout(boardId, layoutConfig);
	PostHogServer.fireEvent({
		event: res.err ? SERVER_EVENTS.DASHBOARD_LAYOUT_UPDATE_FAILURE : SERVER_EVENTS.DASHBOARD_LAYOUT_UPDATE_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

// SHIELD: audited; refused while a self-hosted licence is read-only (withAudit).
export const PUT = withResolvedParams(withAudit(withRouteAccess("dashboard.update", PUTHandler)));

// SHIELD: product modules — the module gate (lib/modules/enforcement.ts).
export const GET = withResolvedParams(withRouteAccess("dashboard.read", moduleGatedGET));
