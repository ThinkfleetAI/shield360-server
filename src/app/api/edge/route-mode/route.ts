import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { parseRouteMode, setEdgeRouteMode } from "@/lib/platform/edge/route-mode";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/edge/route-mode { route, mode: "block" | "monitor" | null }
// — one route's WAF mode from a runtime event, and its undo. Acts on the
// current environment's Edge settings, needs the same permission as the
// firewall settings, and each change is audited with what it replaced.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, session] = await requireCollectorSession();
	if (denied) return denied;
	let body: unknown;
	try {
		body = await request.json();
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	}
	const input = parseRouteMode(body);
	if (!input) return Response.json({ err: m.EDGE_ROUTE_MODE_REFUSED.invalid, reason: "invalid" }, { status: 400, headers: NO_STORE });
	const result = await setEdgeRouteMode(session.databaseConfigId, session.userId, input.route, input.mode);
	if (!result.ok) return Response.json({ err: m.EDGE_ROUTE_MODE_REFUSED[result.reason], reason: result.reason }, { status: 409, headers: NO_STORE });
	await recordAuditEvent({
		action: "edge.route.mode",
		targetType: "edge_route",
		targetId: result.route,
		metadata: { mode: result.mode, before: result.before, changed: result.changed, tenantId: session.databaseConfigId },
	}).catch(() => undefined);
	return Response.json({ data: { route: result.route, mode: result.mode, before: result.before, changed: result.changed } }, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
