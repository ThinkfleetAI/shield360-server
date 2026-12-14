import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { RECONCILE_OUTCOMES, reconcileAction, type ReconcileOutcome } from "@/lib/platform/agent-gateway/protect/ledger";
import { parseJsonBody } from "@/utils/request-json";
import { adminContext } from "../../../../shared";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Shield Protect — a person settles an action the gateway could not.
// POST /api/agent-access/protect/actions/:id/reconcile  { outcome: succeeded | failed | not_executed, note? }

const ID = /^[A-Za-z0-9_-]{1,64}$/;
type Context = { params: { id: string } };

async function POSTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const ctx = await adminContext(request);
	if (ctx.denied) return ctx.denied;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = (parsed.data ?? {}) as { outcome?: unknown; note?: unknown };
	if (!(RECONCILE_OUTCOMES as readonly string[]).includes(String(body.outcome))) return Response.json({ err: m.PROTECT_RECONCILE_INVALID }, { status: 400 });
	const note = typeof body.note === "string" ? body.note : "";
	const action = await reconcileAction(ctx.tenantId, params.id, body.outcome as ReconcileOutcome, ctx.userId, note);
	if (!action) return Response.json({ err: m.PROTECT_ACTION_NOT_FOUND }, { status: 404 });
	return Response.json({ data: action });
}

export const POST = withResolvedParams(withAudit(withCurrentOrganisationPermission("agent_access.write", POSTHandler)));
