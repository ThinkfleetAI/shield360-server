import { requireRouteAccess, withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { parsePanelRequest } from "@/lib/platform/query-actions/dashboard-panel";
import { addQueryPanel } from "@/lib/platform/query-actions/dashboard-panel-server";

// SHIELD: query actions — POST { signal, clauses, title, board: { kind:
// "existing", id } | { kind: "new", title } }. Adds a panel showing the query
// as a count over time. The panel's query is built on the server from the
// checked clauses (lib/platform/query-actions/dashboard-panel.ts); malformed
// input is a 400 before anything is saved. Changing a board needs
// dashboard.update; a new board needs dashboard.create as well.

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.QUERY_ACTION_PANEL_INVALID);
	if (!parsed.ok) return parsed.response;
	const panel = parsePanelRequest(parsed.data);
	if (!panel.ok) {
		const err = panel.error === "clause_value" ? m.QUERY_ACTION_PANEL_UNSAFE_VALUE : m.QUERY_ACTION_PANEL_INVALID;
		return Response.json({ err }, { status: 400 });
	}
	if (panel.value.board.kind === "new") {
		const denied = await requireRouteAccess("dashboard.create", request);
		if (denied) return denied;
	}
	const outcome = await addQueryPanel(panel.value, m.QUERY_ACTION_PANEL_DESCRIPTION);
	if (outcome.err) return Response.json({ err: outcome.err }, { status: outcome.status });
	return Response.json({ data: outcome.data });
}

export const POST = withRouteAccess("dashboard.update", withAudit(POSTHandler), { requireDbConfig: true });
