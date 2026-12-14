import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { NO_STORE, isSiteId, readSiteJson, routeParam, siteInputError, siteNotFound, withSiteScope } from "@/lib/platform/bot-check/routes";
import { deleteSite, parseSiteInput, updateSite } from "@/lib/platform/bot-check/store";
import { withResolvedParams } from "@/lib/next/route-params";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — one site in the caller's current environment.
//   PUT     { name, hostnames, mode } replaces its settings.
//   DELETE  removes it and its checks; its keys answer "unknown" from then on.

type Context = { params: Promise<Record<string, string>> | Record<string, string> };

async function PUTHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isSiteId(id)) return siteNotFound();
	const [bad, body] = await readSiteJson(request);
	if (bad) return bad;
	const input = parseSiteInput(body);
	if ("error" in input) return siteInputError(input.error);
	return withSiteScope(request, async (scope) => {
		const site = await updateSite(scope, id, input);
		return site ? Response.json({ data: site }, { headers: NO_STORE }) : siteNotFound();
	});
}

async function DELETEHandler(request: Request, context: Context) {
	const id = await routeParam(context);
	if (!isSiteId(id)) return siteNotFound();
	return withSiteScope(request, async (scope) => ((await deleteSite(scope, id)) ? Response.json({ data: { deleted: true } }, { headers: NO_STORE }) : siteNotFound()));
}

export const PUT = withResolvedParams(withRouteAccess("api_key.create", withAudit(PUTHandler), { requireDbConfig: true }));
export const DELETE = withResolvedParams(withRouteAccess("api_key.delete", withAudit(DELETEHandler), { requireDbConfig: true }));
