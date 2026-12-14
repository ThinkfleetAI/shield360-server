import { withAccessLog } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { parseWindow } from "@/lib/platform/collector/queries";
import { collectorReadError, collectorRequestContext } from "@/lib/platform/collector/read-context";
import { appNameOf, isValidAppName } from "@/lib/security/app-identity";
import { getRaspAttacks } from "@/lib/security/rasp/attacks";
import { aliasNames } from "@/lib/security/app-aliases";
import { resolveAppAliases } from "@/lib/security/app-aliases-read";
import { raspAttackFilters } from "@/lib/security/rasp/attacks-shared";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/attacks
//
// SHIELD: RASP attacks — Security → RASP → Attacks: every app's runtime
// protection events over a window, one row per app, route and attack type,
// open work first. Body: { timeLimit?, app?, attack?, decision? }; a filter
// that is not valid is dropped. Never an input or a snippet.

async function POSTHandler(request: Request) {
	const context = await collectorRequestContext(request);
	if (context.denied) return context.denied;
	const body = (context.body || {}) as Record<string, unknown>;
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400 });
	const filters = raspAttackFilters(body, isValidAppName);
	try {
		// SHIELD: app identity — one app's attacks under every name it goes by, shared Edge names included;
		// a group's own events stay that group's.
		if (filters.app && !filters.events) {
			const aliases = await resolveAppAliases(context.tenantId!, filters.app);
			if (aliases) filters.apps = aliasNames(aliases);
		}
		return Response.json({ data: await getRaspAttacks(context.tenantId!, window, filters) });
	} catch (err) {
		return collectorReadError(err);
	}
}

export const POST = withAccessLog(
	"security.rasp.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "app", targetId: appNameOf(body.app) || undefined })
);
