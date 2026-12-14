import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { botCheckAllowance, refuseExtraBotCheckSite } from "@/lib/billing/bot-check";
import { NO_STORE, readSiteJson, siteInputError, withSiteScope } from "@/lib/platform/bot-check/routes";
import { createSite, listSites, parseSiteInput } from "@/lib/platform/bot-check/store";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — the sites of the caller's current environment.
// Keys are credentials, so the API key permissions apply. The secret is in the
// create answer and nowhere else, and the audit record never carries it. On
// the SaaS, the list carries the plan's allowance and a site past the plan's
// count is refused with a 402 (lib/billing/bot-check).

async function GETHandler(request: Request) {
	return withSiteScope(request, async (scope) => {
		const [data, allowance] = await Promise.all([listSites(scope), botCheckAllowance(scope.organisationId)]);
		return Response.json({ data, allowance }, { headers: NO_STORE });
	});
}

async function POSTHandler(request: Request) {
	const [bad, body] = await readSiteJson(request);
	if (bad) return bad;
	const input = parseSiteInput(body);
	if ("error" in input) return siteInputError(input.error);
	return withSiteScope(request, async (scope) => {
		const refusal = await refuseExtraBotCheckSite(scope.organisationId);
		if (refusal) return refusal;
		return Response.json({ data: await createSite(scope, input) }, { status: 201, headers: NO_STORE });
	});
}

export const GET = withRouteAccess("api_key.read", GETHandler, { requireDbConfig: true });
export const POST = withRouteAccess("api_key.create", withAudit(POSTHandler), { requireDbConfig: true });
