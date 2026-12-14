import { aliasNames } from "@/lib/security/app-aliases";
import { resolveAppAliases } from "@/lib/security/app-aliases-read";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { withAccessLog } from "@/lib/audit/route";
import { parseWindow } from "@/lib/platform/collector/queries";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { appNameOf } from "@/lib/security/app-identity";
import { getRaspQueue } from "@/lib/security/rasp/queue-store";
import { policyScope } from "@/lib/platform/sequence-policies/scope";
import { raspQueueError } from "@/lib/security/rasp/queue-errors";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// POST /api/app-security/rasp/queue { timeLimit?, app? }
//
// SHIELD: RASP decision queue — what runtime protection reported (not
// blocked) in the caller's current environment, grouped by app, attack type,
// rule and route, with the decision in force on each and every decision in
// force. A read (POST for the time filter); needs Data protection. The
// environment is the caller's current one, checked to belong to their
// organisation; nothing in the body can name another. Never an input value;
// a snippet only where the organisation stores content, masked again.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data && typeof parsed.data === "object" && !Array.isArray(parsed.data) ? parsed.data : null;
	if (!body) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400, headers: NO_STORE });
	let app: string | undefined;
	if (body.app !== undefined && body.app !== null && body.app !== "") {
		app = appNameOf(body.app);
		if (!app) return Response.json({ err: m.APP_SECURITY_APP_REQUIRED }, { status: 400, headers: NO_STORE });
	}
	const [rangeErr, window] = parseWindow(body);
	if (rangeErr || !window) return Response.json({ err: rangeErr }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		const storesContent = (await contentPolicyFor(scope.databaseConfigId)).settings.storeContent === true;
		// SHIELD: app identity — one app's queue under every name it goes by, shared Edge names included.
		const aliases = app ? await resolveAppAliases(scope.databaseConfigId, app) : null;
		const data = await getRaspQueue(scope.databaseConfigId, window, { app, ...(aliases ? { apps: aliasNames(aliases) } : {}), storesContent, canManage: scope.canManage });
		return Response.json({ data }, { headers: NO_STORE });
	} catch (err) {
		return raspQueueError(err, m.RASP_QUEUE_LOAD_FAILED);
	}
}

export const POST = withAccessLog(
	"security.rasp.queue.read",
	withRouteAccess("compliance.dataprotection.view", POSTHandler, { requireDbConfig: true }),
	(body) => ({ targetType: "app", targetId: appNameOf(body.app) || undefined })
);
