import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { SERVER_EVENTS } from "@/constants/events";
import { RuleInput } from "@/types/rule-engine";
import { getRules, createRule } from "@/lib/platform/rule-engine";
import PostHogServer from "@/lib/posthog";
import asaw from "@/utils/asaw";
import { resolveRuleEngineDatabaseConfigId } from "@/lib/platform/rule-engine/source";
import { withModuleAccess } from "@/lib/modules/enforcement";

async function GETHandler(request: Request) {
	const startTimestamp = Date.now();
	const databaseConfigId = await resolveRuleEngineDatabaseConfigId(request);
	const { err, data }: any = await getRules(databaseConfigId);
	if (err) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.RULE_LIST_FAILURE,
			startTimestamp,
		});
		return Response.json(err, { status: 400 });
	}

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.RULE_LIST_SUCCESS,
		startTimestamp,
	});
	return Response.json(data);
}

async function POSTHandler(request: Request) {
	const startTimestamp = Date.now();
	const parsed = await parseJsonBody<Record<string, any>>(
		request,
		getMessage().MALFORMED_INPUTS
	);
	if (!parsed.ok) return parsed.response;
	const formData = parsed.data;
	const databaseConfigId = await resolveRuleEngineDatabaseConfigId(request);

	const ruleInput: Partial<RuleInput> = {
		name: formData.name,
		description: formData.description,
		group_operator: formData.group_operator,
		status: formData.status,
	};

	const [err, res]: any = await asaw(
		createRule(ruleInput, { databaseConfigId })
	);
	if (err) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.RULE_CREATE_FAILURE,
			startTimestamp,
		});
		return Response.json(err, { status: 400 });
	}

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.RULE_CREATE_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

// SHIELD: the module gate on the read too (it had none): rules are Security's;
// other workspaces' pages show them only when Security is held (useCrossModuleLock).
export const GET = withModuleAccess(GETHandler);

export const POST = withAudit(withRouteAccess("rule_engine.configure", POSTHandler));
