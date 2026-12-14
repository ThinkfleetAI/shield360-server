import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { appNameOf } from "@/lib/security/app-identity";
import { applyUploadAction, parseUploadAction } from "@/lib/security/uploads/actions";
import { getUploadSettings, saveUploadSettings } from "@/lib/security/uploads/store";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: uploads — the Uploads page's actions.
// POST /api/app-security/uploads/actions { app?, action: "allow_type", route, type }
//   or { app?, action: "mark_safe", sha256 } — changes the app's settings (no
//   app: the environment's; a file marked safe is always the environment's).
//   Needs policies.manage; audited. "Block the client everywhere" is the
//   event's own page (block everywhere), not this route.

const NO_STORE = { "Cache-Control": "private, no-store" };

async function POSTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data as Record<string, unknown>;
	const action = parseUploadAction(body);
	const app = body.app === undefined || body.app === "" ? "" : appNameOf(body.app);
	if (!action || app === null || app === undefined) return Response.json({ err: m.UPLOADS_ERROR("action"), code: "action" }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		return Response.json({ err: m.UPLOADS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	const target = action.action === "mark_safe" ? "" : app;
	try {
		const view = await getUploadSettings(scope.databaseConfigId, target);
		const next = applyUploadAction(view.settings, action, target ? view.environment : {});
		if (next) await saveUploadSettings(scope.databaseConfigId, target, next, scope.userId || null);
		await recordAuditEvent({
			action: `uploads.${action.action}`,
			category: "change",
			targetType: target ? "app" : "environment",
			targetId: target || scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, changed: !!next, ...(action.action === "allow_type" ? { route: action.route, type: action.type } : { sha256: action.sha256 }) },
		});
		return Response.json({ data: { changed: !!next, message: m.UPLOADS_ACTION_DONE } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Upload action failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.UPLOADS_ACTION_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const POST = withLicensedChange(withRouteAccess("policies.manage", POSTHandler, { requireDbConfig: true }));
