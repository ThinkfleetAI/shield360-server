import { NextRequest } from "next/server";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { rexPanelStatus } from "@/lib/platform/chat/rex-panel-request";

export const dynamic = "force-dynamic";

// SHIELD: Rex panel — GET /api/chat/panel: whether the side panel may ask
// now (ready, or no model, the analyst off, its budget or hourly cap spent,
// the plan's AI used up) and whether content may be shared in this
// environment. Signed-in callers only, like the other chat routes; it reads
// nothing but the caller's own organization and environment settings.

export async function GET(request: NextRequest) {
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth?.userId) return Response.json({ err: "Unauthorized" }, { status: 401 });
	const data = await rexPanelStatus(auth.databaseConfigId);
	return Response.json({ data }, { headers: { "Cache-Control": "private, no-store" } });
}
