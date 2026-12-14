import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { evaluateBadge } from "@/lib/security/badges/evaluate";
import { badgeAppOf } from "@/lib/security/badges/model";
import { NO_STORE, readBadgeJson, settingsErrorResponse, withBadgeScope } from "@/lib/security/badges/routes";
import { badgeById, badgeForApp, createBadge } from "@/lib/security/badges/store";

export const dynamic = "force-dynamic";

// SHIELD: "Secured by Shield360" badge — an app's badge in the caller's
// current environment (Security module).
//
//   GET  ?app=<service.name>    the badge and its last evaluation, or null
//   POST { app, enabled?, checks?, allowedDomains?, showOrganisation?, displayName? }
//                               creates it (off, every check, by default) and
//                               evaluates it at once when it is switched on
//
// Reading needs Data protection, like the Security tab; creating needs the
// permission to manage policies, because a badge is a public statement.

async function GETHandler(request: Request) {
	const app = badgeAppOf(new URL(request.url).searchParams.get("app"));
	if (!app) return Response.json({ err: getMessage().APP_SECURITY_APP_REQUIRED }, { status: 400 });
	return withBadgeScope(request, async (scope) => Response.json({ data: await badgeForApp(scope, app) }, { headers: NO_STORE }));
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readBadgeJson(request);
	if (bad) return bad;
	if (!body || typeof body !== "object" || Array.isArray(body)) return Response.json({ err: getMessage().MALFORMED_INPUTS }, { status: 400 });
	const { app: rawApp, ...settings } = body as Record<string, unknown>;
	const app = badgeAppOf(rawApp);
	if (!app) return Response.json({ err: getMessage().APP_SECURITY_APP_REQUIRED }, { status: 400 });
	return withBadgeScope(request, async (scope) => {
		const outcome = await createBadge(scope, app, settings);
		if ("error" in outcome) return settingsErrorResponse(outcome.error);
		let badge = outcome.badge;
		if (outcome.created && badge.enabled) {
			await evaluateBadge(badge.id);
			badge = (await badgeById(scope, badge.id)) || badge;
		}
		return Response.json({ data: badge }, { status: outcome.created ? 201 : 200, headers: NO_STORE });
	});
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("policies.manage", withAudit(POSTHandler), { requireDbConfig: true });
