import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { checkChange } from "@/lib/platform/change-control/settings";
import { CHANGE_COMMENT_FIELD } from "@/lib/platform/change-control/types";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { isAutoPromoteMode, saveAutoPromote } from "@/lib/security/rasp/defaults";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: virtual patching — PUT /api/security/virtual-patching/auto-promote
//   { mode: "off" | "kev", changeComment? }
//
// Switches automatic promotion monitor -> block (lib/security/patch-feed/
// promote.ts) on or off for the caller's current environment. Opt-in: off
// until someone switches it on. "kev": the scheduled run raises protections
// of known exploited CVEs that watched 14 clean days of real traffic to
// block, and steps them back on a false-positive signal. Off stops new
// promotions; the step back keeps watching protections already promoted.
//
// policies.manage, as the Protect action; the change freeze and comment rules
// apply; audited (virtual_patch.auto_promote). Malformed JSON, another mode
// or another field is 400.

const NO_STORE = { "Cache-Control": "private, no-store" };
const KEYS = new Set(["mode", CHANGE_COMMENT_FIELD]);

async function PUTHandler(request: Request) {
	const m = getMessage();
	const closed = await refuseWhenReadOnly(request);
	if (closed) return closed;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const body = parsed.data as Record<string, unknown> | null;
	if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some((k) => !KEYS.has(k)) || !isAutoPromoteMode(body.mode)) {
		return Response.json({ err: m.MALFORMED_INPUTS, field: "mode" }, { status: 400, headers: NO_STORE });
	}
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
		throw err;
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	const [stopped] = await checkChange(scope.organisationId, scope.userId, body[CHANGE_COMMENT_FIELD]);
	if (stopped) return stopped;
	try {
		const { before, after } = await saveAutoPromote(scope.databaseConfigId, body.mode, scope.userId || null);
		await recordAuditEvent({
			action: "virtual_patch.auto_promote",
			category: "change",
			targetType: "environment",
			targetId: scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, projectId: scope.projectId, before, after },
		}).catch(() => undefined);
		return Response.json({ data: { mode: after } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Known CVEs auto-promote setting failed: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.KCVE_PROMOTE_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
