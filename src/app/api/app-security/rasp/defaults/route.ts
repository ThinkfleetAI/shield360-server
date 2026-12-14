import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { getRaspDefaults, parseRaspDefaultsInput, raspDefaultsUsage, saveRaspDefaults } from "@/lib/security/rasp/defaults";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: RASP environment defaults — Security → RASP → Rules & setup, "Defaults for all apps".
//
// GET /api/app-security/rasp/defaults — the environment's defaults (the
//   contract's own when none were saved), which apps use their own settings,
//   which following apps change an attack type for themselves, and whether
//   the caller may change them.
// PUT /api/app-security/rasp/defaults { mode, attacks, iast } — replaces them.
//   Needs policies.manage; audited with the defaults before and after.
//
// The environment is always the caller's current one (policyScope).

const NO_STORE = { "Cache-Control": "private, no-store" };

function scopeError(err: unknown): Response {
	if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`RASP defaults request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().RASP_DEFAULTS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
}

async function GETHandler(request: Request) {
	try {
		const scope = await policyScope(request);
		const [stored, usage] = await Promise.all([getRaspDefaults(scope.databaseConfigId), raspDefaultsUsage(scope.databaseConfigId)]);
		return Response.json({ data: { ...stored, ...usage, canManage: scope.canManage } }, { headers: NO_STORE });
	} catch (err) {
		return scopeError(err);
	}
}

async function PUTHandler(request: Request) {
	const m = getMessage();
	const refused = await refuseWhenReadOnly(request);
	if (refused) return refused;
	const parsed = await parseJsonBody(request, m.MALFORMED_INPUTS);
	if (!parsed.ok) return parsed.response;
	const input = parseRaspDefaultsInput(parsed.data);
	if (!input.ok) return Response.json({ err: input.error }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return scopeError(err);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const { before, after } = await saveRaspDefaults(scope.databaseConfigId, input.defaults, scope.userId || null);
		await recordAuditEvent({ action: "rasp.defaults.update", category: "change", targetType: "environment", targetId: scope.databaseConfigId, metadata: { before, after } });
		return Response.json({ data: { defaults: after, saved: true } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`RASP defaults could not be saved: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_DEFAULTS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
