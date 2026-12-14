import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import getMessage from "@/constants/messages";
import { parseJsonBody } from "@/utils/request-json";
import { SERVER_EVENTS } from "@/constants/events";
import { RuleInput } from "@/types/rule-engine";
import { getRuleById, updateRule, deleteRule } from "@/lib/platform/rule-engine";
import PostHogServer from "@/lib/posthog";
import asaw from "@/utils/asaw";
import { resolveRuleEngineDatabaseConfigId } from "@/lib/platform/rule-engine/source";
import { withModuleAccess } from "@/lib/modules/enforcement";
import { isRuleId } from "@/lib/workspaces/detail-summaries";
import { withResolvedParams } from "@/lib/next/route-params";

async function GETHandler(request: Request, context: { params: { id: string } }) {
	const startTimestamp = Date.now();
	const { id } = context.params;
	// SHIELD: workspace detail drawers — an id that is not one is refused before any read.
	if (!isRuleId(id)) return Response.json({ err: getMessage().RULE_NOT_FOUND }, { status: 400 });
	const databaseConfigId = await resolveRuleEngineDatabaseConfigId(request);
	const { err, data }: any = await getRuleById(id, databaseConfigId);
	if (err) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.RULE_GET_FAILURE,
			startTimestamp,
		});
		return Response.json(err, { status: 400 });
	}

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.RULE_GET_SUCCESS,
		startTimestamp,
	});
	return Response.json(data);
}

async function PUTHandler(request: Request, context: { params: { id: string } }) {
	const startTimestamp = Date.now();
	const { id } = context.params;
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
		updateRule(id, ruleInput, { databaseConfigId })
	);
	if (err) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.RULE_UPDATE_FAILURE,
			startTimestamp,
		});
		return Response.json(err, { status: 400 });
	}

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.RULE_UPDATE_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

async function DELETEHandler(request: Request, context: { params: { id: string } }) {
	const startTimestamp = Date.now();
	const { id } = context.params;
	const databaseConfigId = await resolveRuleEngineDatabaseConfigId(request);
	const [err, res] = await deleteRule(id, { databaseConfigId });
	if (err) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.RULE_DELETE_FAILURE,
			startTimestamp,
		});
		return Response.json(err, { status: 400 });
	}

	PostHogServer.fireEvent({
		event: SERVER_EVENTS.RULE_DELETE_SUCCESS,
		startTimestamp,
	});
	return Response.json(res);
}

// SHIELD: the module gate on the read too (it had none): Security's, and
// Engineering's rule panel (lib/modules/routes.ts WORKSPACE_DETAIL_READS).
export const GET = withResolvedParams(withModuleAccess(GETHandler));

export const PUT = withResolvedParams(withAudit(withRouteAccess("rule_engine.configure", PUTHandler)));

export const DELETE = withResolvedParams(withAudit(withRouteAccess("rule_engine.configure", DELETEHandler)));
