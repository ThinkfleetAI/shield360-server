import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { inboundSummary, operatorsSeen, summaryWindowStart } from "@/lib/platform/inbound-agents/log";
import { getInboundPolicy, parsePolicyInput, saveInboundPolicy } from "@/lib/platform/inbound-agents/policy";
import { NO_STORE, inboundRouteContext } from "@/lib/platform/inbound-agents/route-context";
import { INBOUND_LIMITS } from "@/lib/platform/inbound-agents/types";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: inbound agents — the console (Agent authorization → Inbound agents).
//
// GET /api/inbound-agents — the current environment's receiver policy, the
//   last 30 days' counts and the operators seen, and what the caller may do.
// PUT /api/inbound-agents { mode, requireAgent, operators, requireOnBehalfOf,
//   online, minAssurance? } — replaces the policy (minAssurance "none" when left out). Needs agent_authorization.manage; audited
//   with the policy before and after.
//
// The environment is always the caller's current one; a config id in the
// request is ignored. The SDK verifiers read the policy at
// /api/inbound-agents/policy with the environment's API key instead.

async function GETHandler(request: Request) {
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const since = summaryWindowStart();
		const [stored, summary, operators] = await Promise.all([getInboundPolicy(ctx.tenantId), inboundSummary(ctx.tenantId, since), operatorsSeen(ctx.tenantId, since)]);
		return Response.json(
			{
				data: {
					...stored,
					summary,
					operators,
					summaryDays: INBOUND_LIMITS.summaryDays,
					retentionDays: INBOUND_LIMITS.retentionDays,
					canManage: ctx.canManage,
					canExport: ctx.canExport,
				},
			},
			{ headers: NO_STORE }
		);
	} catch (err) {
		consoleLog(`Inbound agents could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: getMessage().INBOUND_AGENTS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parsePolicyInput(parsed.data);
	if (!input.ok) return Response.json({ err: input.error }, { status: 400, headers: NO_STORE });
	const ctx = await inboundRouteContext(request);
	if (ctx.denied) return ctx.denied;
	if (!ctx.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const { before, after } = await saveInboundPolicy(ctx.tenantId, input.policy, ctx.userId);
		await recordAuditEvent({
			action: "inbound_agents.policy.update",
			category: "change",
			targetType: "database_config",
			targetId: ctx.tenantId,
			metadata: { tenantId: ctx.tenantId, before, after },
		});
		return Response.json({ data: { policy: after } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Inbound agent policy could not be saved: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.INBOUND_AGENTS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("agent_authorization.manage", PUTHandler, { requireDbConfig: true }));
