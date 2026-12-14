import getMessage from "@/constants/messages";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { invalid, malformed, NO_STORE, paramOf, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { blockChainNow } from "@/lib/platform/rogue/chains/respond";
import { isRogueId } from "@/lib/platform/rogue/shared";
import { getAiDefenseSettings } from "@/lib/platform/rogue/store";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";

export const dynamic = "force-dynamic";

// SHIELD: AI Defense — POST { op: "contain" } on one attack chain of the
// caller's current environment: a block or challenge (the setting) for the
// setting's TTL, recorded as a response action decided by this person, so
// Edge applies it on its next decisions check and Undo is where it always is.
// Needs collector.manage, as blocking by hand does; never the caller's own
// address, an allow-listed one or a protected one. The block then fans out
// through block everywhere as this person, so it also needs collector.manage
// in the environment's project, checked the way every other blockEverywhere
// caller checks it (blocking/scope.ts resolveScope).

const STATUS = { not_found: 404, caller_address: 409, allow_listed: 409, protected: 409, in_force: 409 } as const;

async function POSTHandler(request: Request, context: unknown) {
	const m = getMessage();
	const id = await paramOf(context, "chainId");
	if (!isRogueId(id)) return invalid("id");
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const body = parsed.body as { op?: unknown } | null;
	if (!body || typeof body !== "object" || body.op !== "contain") return invalid("op");
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const { currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	if (!principal?.userId || principal.organisationId !== caller.organisationId) return Response.json({ err: m.RESPONSE_WRONG_ORGANIZATION }, { status: 403, headers: NO_STORE });
	const { resolveScope } = await import("@/lib/platform/blocking/scope");
	const scope = await resolveScope({ userId: principal.userId, organisationId: caller.organisationId, permissions: principal.permissions, organisationPermissions: principal.organisationPermissions, projectId: principal.projectId }, { kind: "environment" }, caller.env.databaseConfigId);
	if (!scope.ok) return Response.json({ err: m.BLOCK_SCOPE_REFUSED[scope.reason], reason: scope.reason }, { status: scope.status, headers: NO_STORE });
	const result = await blockChainNow(caller.env, id, caller.userId, caller.callerAddress, await getAiDefenseSettings(caller.organisationId), new Date(), undefined, scope.environments);
	if (!result.ok) return Response.json({ err: m.AIDR_CHAIN_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
	await recordAuditEvent({ action: "ai_defense.chain.contain", targetType: "response_action", targetId: result.responseActionId, metadata: { tenantId: caller.env.databaseConfigId, chainId: id, blockId: result.blockId } }).catch(() => undefined);
	return Response.json(result, { headers: NO_STORE });
}

export const POST = withAudit(withCurrentOrganisationPermission("collector.manage", POSTHandler));
