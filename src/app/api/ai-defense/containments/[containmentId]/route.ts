import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { environmentOf } from "@/lib/platform/response-rules/store";
import { actOnContainment } from "@/lib/platform/rogue/contain";
import { isRogueId, parseContainmentOp } from "@/lib/platform/rogue/shared";
import { getAiDefenseSettings } from "@/lib/platform/rogue/store";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — POST { op } on one agent containment of the caller's
// current environment: "approve" contains a waiting one now (with the
// approver's authority), "reject" drops it, "release" restores exactly what
// it suspended. All three need the kill switch's permission
// (agent_authorization.manage, never an Auditor), as pulling it by hand does.

const STATUS = { not_found: 404, conflict: 409, killed: 409 } as const;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const id = await paramOf(context, "containmentId");
	if (!isRogueId(id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const op = parseContainmentOp(parsed.body);
	if (!op) return Response.json({ err: m.MALFORMED_INPUTS, field: "op" }, { status: 400, headers: NO_STORE });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (!ctx.canManage) return Response.json({ err: m.AIDR_NEEDS_KILL_PERMISSION }, { status: 403, headers: NO_STORE });
	const env = await environmentOf(ctx.tenantId);
	if (!env) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 404, headers: NO_STORE });
	const result = await actOnContainment(env, id, op, ctx.userId, await getAiDefenseSettings(env.organisationId));
	if (!result.ok) return Response.json({ err: m.AIDR_OP_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
	await recordAuditEvent({ action: `ai_defense.containment.${op}`, category: "change", targetType: "agent_containment", targetId: id, metadata: { tenantId: ctx.tenantId } }).catch(() => undefined);
	return Response.json({ ok: true }, { headers: NO_STORE });
}

export const POST = withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true }));
