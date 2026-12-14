import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { followDefaultsEverywhere } from "@/lib/security/rasp/defaults";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: RASP environment defaults — POST /api/app-security/rasp/defaults/follow-all
// switches every app in the caller's current environment that uses its own
// settings to the defaults. An app's own attack-type modes stay as overrides;
// on/off, the kill switch, snippets, allow-lists, sink rules, route patches
// and decoys are untouched. Needs policies.manage; audited with the apps
// switched. Takes no body.

const NO_STORE = { "Cache-Control": "private, no-store" };
const AUDIT_APPS = 20;

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		consoleLog(`RASP follow-all request failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_DEFAULTS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const apps = await followDefaultsEverywhere(scope.databaseConfigId, scope.userId || null);
		if (apps.length) {
			await recordAuditEvent({
				action: "rasp.defaults.follow_all",
				category: "change",
				targetType: "environment",
				targetId: scope.databaseConfigId,
				metadata: { count: apps.length, apps: apps.slice(0, AUDIT_APPS).join(", "), unlisted: Math.max(0, apps.length - AUDIT_APPS) },
			});
		}
		return Response.json({ data: { switched: apps } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`RASP follow-all failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_DEFAULTS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
