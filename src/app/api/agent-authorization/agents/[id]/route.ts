import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { agentDetail } from "@/lib/platform/agent-authorization/overview";
import { parseProfileInput, saveProfile } from "@/lib/platform/agent-authorization/profiles";
import { ID, NO_STORE, authzError, authzRouteContext } from "@/lib/platform/agent-authorization/route-context";
import { parseJsonBody } from "@/utils/request-json";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: agent authorization — one agent.
//
// GET /api/agent-authorization/agents/:id?as=<email>
//   Its profile, effective permissions matrix (as a person, when `as` names
//   one: the intersection with what they may have an agent do), decision log,
//   elevation requests, access reviews and unused-access suggestions.
// PUT /api/agent-authorization/agents/:id
//   { ownerUserId, purpose, riskTier?, models?, destinations?, dailySpendUsd?,
//     monthlySpendUsd?, environments?, requireKnownDelegator?,
//     elevationAllowed?, reviewIntervalDays? } — enrols the agent or changes
//   its profile. Owner and purpose are required; anything not listed is denied.

type Context = { params: { id: string } };

async function GETHandler(request: Request, { params }: Context) {
	const m = getMessage();
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	const as = new URL(request.url).searchParams.get("as");
	const detail = await agentDetail(ctx.tenantId, params.id, { as: as ? as.slice(0, 320) : null });
	if (!detail) return Response.json({ err: m.AGENT_AUTHZ_AGENT_NOT_FOUND }, { status: 404 });
	return Response.json({ data: { ...detail, userId: ctx.userId, canManage: ctx.canManage, canReview: ctx.canReview, canApprove: ctx.canApprove } }, { headers: NO_STORE });
}

async function PUTHandler(request: Request, { params }: Context) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	if (!ID.test(params.id)) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const ctx = await authzRouteContext(request);
	if (ctx.denied) return ctx.denied;
	try {
		const input = parseProfileInput(parsed.data);
		const saved = await saveProfile(ctx.tenantId, params.id, input, ctx.userId);
		// What changed and the counts; never the purpose text.
		await recordAuditEvent({
			action: saved.created ? "agent_authorization.profile.create" : "agent_authorization.profile.update",
			category: "change",
			targetType: "agent_identity",
			targetId: params.id,
			metadata: {
				tenantId: ctx.tenantId,
				ownerUserId: input.ownerUserId,
				riskTier: input.riskTier,
				models: input.models.length,
				destinations: input.destinations.length,
				dailySpendUsd: input.dailySpendUsd ?? "",
				monthlySpendUsd: input.monthlySpendUsd ?? "",
				environments: input.environments.join(","),
				changed: saved.changed.join(","),
			},
		});
		return Response.json({ data: saved.profile }, { headers: NO_STORE });
	} catch (error) {
		return authzError(error);
	}
}

export const GET = withResolvedParams(withRouteAccess("agent_authorization.read", GETHandler, { requireDbConfig: true }));
export const PUT = withResolvedParams(withLicensedChange(withRouteAccess("agent_authorization.manage", PUTHandler, { requireDbConfig: true })));
