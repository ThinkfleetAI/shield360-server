import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { malformed, NO_STORE, paramOf, readJson } from "@/lib/platform/response-rules/http";
import { environmentOf } from "@/lib/platform/response-rules/store";
import { containNow } from "@/lib/platform/rogue/contain";
import { isRogueId } from "@/lib/platform/rogue/shared";
import { markNormal } from "@/lib/platform/rogue/store";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — POST { op } on one agent's rogue score in the caller's
// current environment:
//   "contain"      suspends its grants now, with this person's authority
//                  (undone with Release); never a killed or exempt agent
//   "mark_normal"  its current behavior joins its baseline and no automatic
//                  containment starts until the score rises 10 more (a day
//                  at most)
// Both need agent_authorization.manage (never an Auditor), as the kill switch does.

const STATUS = { not_found: 404, conflict: 409, killed: 409 } as const;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const agentId = await paramOf(context, "agentId");
	if (!isRogueId(agentId)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as { op?: unknown } | null;
	const op = body && typeof body === "object" && (body.op === "mark_normal" || body.op === "contain") ? body.op : null;
	if (!op) return Response.json({ err: m.MALFORMED_INPUTS, field: "op" }, { status: 400, headers: NO_STORE });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (!ctx.canManage) return Response.json({ err: m.AIDR_NEEDS_KILL_PERMISSION }, { status: 403, headers: NO_STORE });
	if (op === "mark_normal") {
		if (!(await markNormal(ctx.tenantId, agentId, ctx.userId))) return Response.json({ err: m.AIDR_OP_REFUSED.not_found }, { status: 404, headers: NO_STORE });
	} else {
		const env = await environmentOf(ctx.tenantId);
		if (!env) return Response.json({ err: m.DATABASE_CONFIG_NOT_FOUND }, { status: 404, headers: NO_STORE });
		const result = await containNow(env, agentId, ctx.userId);
		if (!result.ok) return Response.json({ err: m.AIDR_OP_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
	}
	await recordAuditEvent({ action: `ai_defense.score.${op}`, category: "change", targetType: "agent_identity", targetId: agentId, metadata: { tenantId: ctx.tenantId } }).catch(() => undefined);
	return Response.json({ ok: true }, { headers: NO_STORE });
}

export const POST = withLicensedChange(withRouteAccess("agent_authorization.manage", POSTHandler, { requireDbConfig: true }));
