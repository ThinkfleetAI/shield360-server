import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { listElevations, parseElevationAsk, requestElevation } from "@/lib/platform/agent-authorization/elevation";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — elevation requests.
//
// GET  /api/agent-authorization/elevations?status=submitted
// POST /api/agent-authorization/elevations
//   { agentId, dimension, target, action?, justification, hours? } — a person
//   asks for a scope on an agent's behalf; they are the accountable requester
//   and so can never approve it. Agents ask through the gateway's
//   request_access tool or /api/agent-authorization/request-access.

const STATUSES = new Set(["submitted", "approved", "rejected", "withdrawn", "cancelled"]);

async function GETHandler(request: Request) {
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	const status = new URL(request.url).searchParams.get("status") || undefined;
	if (status && !STATUSES.has(status)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	return Response.json({ data: await listElevations(ctx.tenantId, { status }) }, { headers: NO_STORE });
}

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody<Record<string, unknown>>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const agentId = typeof parsed.data?.agentId === "string" ? parsed.data.agentId : "";
	if (!ID.test(agentId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const [err, ask] = parseElevationAsk(parsed.data);
	if (err || !ask) return Response.json({ err }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (ctx.auditor) return Response.json({ err: m.AGENT_AUTHZ_APPROVE_NOT_ALLOWED }, { status: 403 });
	try {
		const { elevation, created } = await requestElevation(ctx.tenantId, agentId, ask, { via: "user", userId: ctx.userId });
		if (created) {
			await recordAuditEvent({
				action: "agent_authorization.elevation.request",
				category: "change",
				targetType: "agent_elevation_request",
				targetId: elevation.id,
				metadata: { tenantId: ctx.tenantId, agentId, dimension: elevation.dimension, action: elevation.action, requestedHours: elevation.requestedHours },
			});
		}
		return Response.json({ data: elevation }, { status: created ? 201 : 200, headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const GET = withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true });
export const POST = withLicensedChange(withRouteAccess("agent_authorization.read", POSTHandler, { requireDbConfig: true }));
