import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { SERVER_EVENTS } from "@/constants/events";
import { RuleConditionGroupInput } from "@/types/rule-engine";
import { addConditionGroupsToRule } from "@/lib/platform/rule-engine";
import PostHogServer from "@/lib/posthog";
import asaw from "@/utils/asaw";
import { resolveRuleEngineDatabaseConfigId } from "@/lib/platform/rule-engine/source";
import { withResolvedParams } from "@/lib/next/route-params";

async function POSTHandler(request: Request, context: { params: { id: string } }) {
	const startTimestamp = Date.now();
	const { id } = context.params;
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().MALFORMED_INPUTS
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data;
	const databaseConfigId = await resolveRuleEngineDatabaseConfigId(request);

	const conditionGroups: RuleConditionGroupInput[] = formData.condition_groups || [];

	const [err, res]: any = await asaw(
		addConditionGroupsToRule(id, conditionGroups, { databaseConfigId })
	);
	if (err) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.RULE_CONDITIONS_UPDATE_FAILURE,
			startTimestamp,
		});
		return Response.json(err, { status: 400 });
	}

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.RULE_CONDITIONS_UPDATE_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

export const POST = withResolvedParams(withAudit(withRouteAccess("rule_engine.configure", POSTHandler)));
