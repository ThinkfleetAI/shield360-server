import getMessage from "@/constants/messages";
import { policyErrorResponse, policyScope, readPolicyJson, routeParam } from "@/lib/platform/sequence-policies/scope";
import { consoleLog } from "@/utils/log";
import type { SettingsError } from "./model";
import type { BadgeScope } from "./store";

// SHIELD: "Secured by Shield360" badge — plumbing shared by the settings
// routes: the caller's scope (their current database config, checked to be in
// their organisation), the JSON body, the id param and error answers.

export const NO_STORE = { "Cache-Control": "private, no-store" };

export { readPolicyJson as readBadgeJson, routeParam };

const CUID = /^[a-z0-9]{20,40}$/;
export const isBadgeRowId = (value: unknown): value is string => typeof value === "string" && CUID.test(value);

export async function withBadgeScope(request: Request, work: (scope: BadgeScope) => Promise<Response>): Promise<Response> {
	try {
		const scope = await policyScope(request);
		return await work({ databaseConfigId: scope.databaseConfigId, userId: scope.userId });
	} catch (err) {
		if (err && typeof err === "object" && "status" in err) return policyErrorResponse(err);
		consoleLog(`Badge request failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: getMessage().OPERATION_FAILED }, { status: 500 });
	}
}

export function settingsErrorResponse(error: SettingsError): Response {
	const m = getMessage();
	const message =
		error === "checks" ? m.APP_BADGE_CHECKS_INVALID : error === "domains" ? m.APP_BADGE_DOMAINS_INVALID : error === "display_name" ? m.APP_BADGE_DISPLAY_NAME_INVALID : m.MALFORMED_INPUTS;
	return Response.json({ err: message }, { status: 400 });
}

export const notFound = () => Response.json({ err: getMessage().APP_BADGE_NOT_FOUND }, { status: 404 });
