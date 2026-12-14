import getMessage from "@/constants/messages";
import { policyErrorResponse, policyScope, readPolicyJson, routeParam } from "@/lib/platform/sequence-policies/scope";
import { consoleLog } from "@/utils/log";
import type { BotCheckScope, SiteInputError } from "./store";

// SHIELD: Shield360 Bot Check — plumbing shared by the console routes: the
// caller's scope (their current database config, checked to be in their
// organization), the JSON body, the id param and error answers.

export const NO_STORE = { "Cache-Control": "private, no-store" };

export { readPolicyJson as readSiteJson, routeParam };

const CUID = /^[a-z0-9]{20,40}$/;
export const isSiteId = (value: unknown): value is string => typeof value === "string" && CUID.test(value);

export async function withSiteScope(request: Request, work: (scope: BotCheckScope) => Promise<Response>): Promise<Response> {
	try {
		const scope = await policyScope(request);
		return await work({ databaseConfigId: scope.databaseConfigId, userId: scope.userId, organisationId: scope.organisationId });
	} catch (err) {
		if (err && typeof err === "object" && "status" in err) return policyErrorResponse(err);
		consoleLog(`Bot check request failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

export function siteInputError(error: SiteInputError): Response {
	const m = getMessage();
	const message = error === "name" ? m.BOT_CHECK_NAME_INVALID : error === "hostnames" ? m.BOT_CHECK_HOSTNAMES_INVALID : error === "mode" ? m.BOT_CHECK_MODE_INVALID : m.MALFORMED_INPUTS;
	return Response.json({ err: message }, { status: 400 });
}

export const siteNotFound = () => Response.json({ err: getMessage().BOT_CHECK_SITE_NOT_FOUND }, { status: 404 });
