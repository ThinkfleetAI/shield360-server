import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { ID, NO_STORE, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { BlueprintError } from "@/lib/platform/agent-blueprints/spec";
import { acceptDrift, approveDraft, blueprintPage, saveDraft } from "@/lib/platform/agent-blueprints/store";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent Blueprints (lib/platform/agent-blueprints).
// GET  /api/agent-authorization/agents/:id/blueprint  the approved version, the draft,
//      history, what the agent holds and its drift over the last 7 days.
// POST /api/agent-authorization/agents/:id/blueprint
//      { action: "draft", fromObserved: true } | { action: "draft", spec, note? }
//      { action: "approve", id }
//      { action: "accept_drift", items: [{ kind, dimension, target }], note? }

type Context = { params: { id: string } };

function blueprintError(error: unknown): Response {
	if (error instanceof BlueprintError) return Response.json({ err: error.message }, { status: error.status, headers: NO_STORE });
	throw error;
}

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		return Response.json({ data: { ...(await blueprintPage(ctx.tenantId, params.id)), canManage: ctx.canManage } }, { headers: NO_STORE });
	} catch (error) {
		return blueprintError(error);
	}
}

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody<Record<string, unknown>>(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const audit = (action: string, blueprint: { id: string; version: number }, extra: Record<string, unknown> = {}) =>
			recordAuditEvent({ action, category: "change", targetType: "agent_blueprint", targetId: blueprint.id, metadata: { tenantId: ctx.tenantId, agentId: params.id, version: blueprint.version, ...extra } });
		switch (body.action) {
			case "draft": {
				const blueprint = await saveDraft(ctx.tenantId, params.id, ctx.userId, body);
				await audit("agent_blueprint.draft", blueprint, { source: blueprint.source });
				return Response.json({ data: { blueprint } }, { status: 201, headers: NO_STORE });
			}
			case "approve": {
				if (typeof body.id !== "string" || !ID.test(body.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
				const blueprint = await approveDraft(ctx.tenantId, params.id, body.id, ctx.userId);
				await audit("agent_blueprint.approve", blueprint);
				return Response.json({ data: { blueprint } }, { headers: NO_STORE });
			}
			case "accept_drift": {
				const blueprint = await acceptDrift(ctx.tenantId, params.id, ctx.userId, body);
				await audit("agent_blueprint.accept_drift", blueprint, { items: Array.isArray(body.items) ? body.items.length : 0 });
				return Response.json({ data: { blueprint } }, { status: 201, headers: NO_STORE });
			}
			default:
				return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
		}
	} catch (error) {
		return blueprintError(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
export const POST = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true })));
