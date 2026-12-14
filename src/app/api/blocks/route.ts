import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent, withAudit } from "@/lib/audit/route";
import { blockCaller, fail, json, readJson } from "@/lib/platform/blocking/http";
import { parseBlockRequest } from "@/lib/platform/blocking/model";
import { resolveScope } from "@/lib/platform/blocking/scope";
import { blockEverywhere, listBlocks } from "@/lib/platform/blocking/service";

export const dynamic = "force-dynamic";

// SHIELD: block everywhere.
//   POST /api/blocks { actor, action, paths, scope, ttlMinutes, widenPaths, reason }
//     one block or challenge, fanned out to Edge, the Defend SDK feed, RASP
//     and every attached external firewall, with each target's outcome.
//     Needs collector.manage in every project the scope reaches; every
//     project of the organization needs it from the organization role.
//   GET /api/blocks — recent blocks that reached the current environment
//     (?all=1: the organization's, with the organization-level permission).

async function POSTHandler(request: Request) {
	const m = getMessage();
	const caller = await blockCaller(request);
	if (caller instanceof Response) return caller;
	const parsed = await readJson(request);
	if (!parsed.ok) return fail(m.MALFORMED_INPUTS, 400);
	const input = parseBlockRequest(parsed.body);
	if (!input.ok) return fail(m.BLOCK_INVALID[input.error], 400, { field: input.error });
	const scope = await resolveScope(caller, input.value.scope, caller.currentDatabaseConfigId);
	if (!scope.ok) return fail(m.BLOCK_SCOPE_REFUSED[scope.reason], scope.status, { reason: scope.reason });
	const block = await blockEverywhere({
		organisationId: caller.organisationId,
		userId: caller.userId,
		callerAddress: caller.callerAddress,
		request: input.value,
		environments: scope.environments,
		origin: "manual",
	});
	await recordAuditEvent({
		action: "block.create",
		targetType: "block",
		targetId: block.id,
		metadata: { actorKind: block.actor.kind, actor: block.actor.value, action: block.action, scope: block.scope, environments: scope.environments.length, paths: block.paths.length, ttlMinutes: input.value.ttlMinutes, applied: block.summary.applied, failed: block.summary.failed },
	}).catch(() => undefined);
	return json({ block }, 201);
}

async function GETHandler(request: Request) {
	const caller = await blockCaller(request);
	if (caller instanceof Response) return caller;
	const all = new URL(request.url).searchParams.get("all") === "1";
	if (all) {
		const { allows } = await import("@/lib/rbac/permissions");
		if (!allows(caller.organisationPermissions ?? caller.permissions, "collector.read")) return fail(getMessage().BLOCK_SCOPE_REFUSED.organization_forbidden, 403);
		return json({ blocks: await listBlocks(caller.organisationId, null) });
	}
	if (!caller.currentDatabaseConfigId) return json({ blocks: [] });
	return json({ blocks: await listBlocks(caller.organisationId, [caller.currentDatabaseConfigId]) });
}

export const POST = withAudit(withRouteAccess("collector.manage", POSTHandler));
export const GET = withRouteAccess("collector.read", GETHandler);
