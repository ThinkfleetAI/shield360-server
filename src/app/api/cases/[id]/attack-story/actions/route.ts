import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { actOnStoryStep } from "@/lib/platform/analyst/case-investigation/attack-story/act";
import { parseStoryAct } from "@/lib/platform/analyst/case-investigation/attack-story/input";
import { isCaseId } from "@/lib/platform/cases/input";
import { auditCase, failed } from "@/lib/platform/cases/routes";
import { invalid, malformed, NO_STORE, readJson, responseCaller } from "@/lib/platform/response-rules/http";
import { allows, currentPrincipal } from "@/lib/rbac/permissions";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: AI attack story — POST /api/cases/<id>/attack-story/actions
// { stepId, action: "block" | "challenge", ttlMinutes? }: sends the story's
// client to Edge through the response rules' list, for its TTL, with their
// guardrails (allow list, private ranges, addresses the organization's people
// used in the last 7 days, the caller's own). Needs cases.manage for the case
// and collector.manage for the firewall, in the environment's own
// organization. The audit record holds the client's network, not its address.

type Context = { params?: { id?: string } };

const STATUS = { not_found: 404, no_target: 409, invalid: 409, caller_address: 409, allow_listed: 409, protected: 409 } as const;

async function POSTHandler(request: Request, context: Context) {
	const m = getMessage();
	const id = context?.params?.id;
	if (!isCaseId(id)) return Response.json({ err: m.CASE_INVALID_ID }, { status: 400, headers: NO_STORE });
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await readJson(request);
	if (!parsed.ok) return malformed();
	const input = parseStoryAct(parsed.body);
	if ("field" in input) return invalid(input.field);
	const [denied, caller] = await responseCaller(request);
	if (denied) return denied;
	const principal = await currentPrincipal(request);
	if (!principal || !allows(principal.permissions, "collector.manage")) return Response.json({ err: m.ATTACK_STORY_ACT_FORBIDDEN }, { status: 403, headers: NO_STORE });
	try {
		const result = await actOnStoryStep(caller.env, id, input, caller.userId, caller.callerAddress);
		if (!result.ok) return Response.json({ err: m.ATTACK_STORY_ACT_REFUSED[result.reason], reason: result.reason }, { status: STATUS[result.reason], headers: NO_STORE });
		await auditCase(`cases.ai_attack_story.${input.action}`, "security_case", id, {
			tenantId: caller.env.databaseConfigId,
			step: input.stepId,
			network: result.network,
			ttlMinutes: input.ttlMinutes,
			existing: result.existing,
		});
		return Response.json({ data: { outcome: result.action.outcome, expiresAt: result.action.expiresAt, existing: result.existing, network: result.network } }, { status: result.existing ? 200 : 201, headers: NO_STORE });
	} catch (err) {
		return failed(m.CASE_SAVE_FAILED, err);
	}
}

export const POST = withResolvedParams(withAudit(withRouteAccess("cases.manage", POSTHandler, { requireDbConfig: true })));
