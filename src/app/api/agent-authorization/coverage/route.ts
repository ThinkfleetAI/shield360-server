import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { agentCoverage, assignInventoryOwner, parseAssignInput } from "@/lib/platform/agent-authorization/coverage";
import { possibleOwners } from "@/lib/platform/agent-authorization/overview";
import { NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: agent identity coverage.
//
// GET /api/agent-authorization/coverage — every AI agent of the caller's
//   environment (gateway agents, coding agents, agents sending traces,
//   Microsoft 365 Copilot) with its owner and their state, its permissions
//   where the gateway governs them, when it was last seen, and its flags. For
//   someone who may manage: the members who may own an agent.
// PUT /api/agent-authorization/coverage { key, ownerUserId } — assigns an
//   active member as the owner of an agent seen in the inventory (never a
//   gateway agent: those are enrolled or reassigned on the agent). Audited.
//
// The environment is always the caller's current one; a config id in the
// request is ignored.

async function GETHandler(request: Request) {
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const [coverage, owners] = await Promise.all([agentCoverage(ctx.tenantId), ctx.canManage ? possibleOwners(ctx.tenantId) : Promise.resolve([])]);
		return Response.json({ data: { ...coverage, owners, canManage: ctx.canManage } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Agent coverage could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().AGENT_AUTHZ_COVERAGE_LOAD_FAILED }, { status: 500 });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const input = parseAssignInput(parsed.data);
		const result = await assignInventoryOwner(ctx.tenantId, input.key, input.ownerUserId, ctx.userId);
		// Ids only: never the owner's name.
		await recordAuditEvent({
			action: "agent_authorization.owner.assign",
			category: "change",
			targetType: "ai_inventory_asset",
			targetId: input.key,
			metadata: { tenantId: ctx.tenantId, ownerUserId: input.ownerUserId, previousOwnerUserId: result.previousOwnerUserId ?? "", replacedTextOwner: result.previousOwnerText },
		});
		return Response.json({ data: { key: input.key, ownerUserId: input.ownerUserId } }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const GET = withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("agent_authorization.manage", PUTHandler, { requireDbConfig: true }));
