import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { appNameOf } from "@/lib/security/app-identity";
import { uploadSettingsAudit } from "@/lib/security/uploads/audit";
import { REPUTATION_PROVIDERS, parseUploadSettings } from "@/lib/security/uploads/shared";
import { getUploadSettings, saveUploadSettings, type ReputationChange } from "@/lib/security/uploads/store";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: uploads — upload protection settings (Security → Application
// security → Uploads; sdk/rasp/README.md "Upload policy and deep scan").
//
// GET /api/app-security/uploads/settings?app=<name> — one scope's settings
//   (no app: the environment's), what it inherits, the reputation provider and
//   whether a key is stored (never the key), and whether the caller may change
//   them. Needs the app-security read permission.
// PUT { app?, settings, reputation?: { provider?, key? } } — replaces that
//   scope's settings. Needs policies.manage; audited (never the key). Apps
//   receive the change in their signed config within a minute.
//
// The environment is always the caller's current one (policyScope).

const NO_STORE = { "Cache-Control": "private, no-store" };
const KEY = /^[\x21-\x7e]{8,256}$/;

function scopeError(err: unknown): Response {
	if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`Upload settings request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().UPLOADS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
}

const bad = (code: string, detail?: string) => Response.json({ err: getMessage().UPLOADS_ERROR(code, detail), code }, { status: 400, headers: NO_STORE });

async function GETHandler(request: Request) {
	const raw = new URL(request.url).searchParams.get("app");
	const app = raw ? appNameOf(raw) : "";
	if (raw && !app) return bad("app");
	try {
		const scope = await policyScope(request);
		const view = await getUploadSettings(scope.databaseConfigId, app || "");
		return Response.json({ data: { ...view, canManage: scope.canManage } }, { headers: NO_STORE });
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
	const body = parsed.data as Record<string, unknown>;
	const app = body.app === undefined || body.app === "" ? "" : appNameOf(body.app);
	if (app === null || app === undefined) return bad("app");
	const input = parseUploadSettings(body.settings, !app);
	if (!input.ok) return bad(input.error.code, input.error.detail);
	const reputation: ReputationChange = {};
	if (body.reputation !== undefined) {
		if (app) return bad("reputation_provider");
		const r = body.reputation as Record<string, unknown> | null;
		if (!r || typeof r !== "object" || Array.isArray(r)) return bad("reputation_provider");
		if (r.provider !== undefined) {
			if (r.provider !== null && !(REPUTATION_PROVIDERS as readonly unknown[]).includes(r.provider)) return bad("reputation_provider");
			reputation.provider = r.provider as ReputationChange["provider"];
		}
		if (r.key !== undefined) {
			if (r.key !== null && (typeof r.key !== "string" || !KEY.test(r.key))) return bad("reputation_key");
			reputation.key = r.key as string | null;
		}
	}
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return scopeError(err);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	try {
		const { before, after } = await saveUploadSettings(scope.databaseConfigId, app, input.settings, scope.userId || null, reputation);
		const keyChange = reputation.key === undefined ? "unchanged" : reputation.key ? "replaced" : "removed";
		await recordAuditEvent({
			action: "uploads.settings.update",
			category: "change",
			targetType: app ? "app" : "environment",
			targetId: app || scope.databaseConfigId,
			metadata: { tenantId: scope.databaseConfigId, ...uploadSettingsAudit(app, before.settings, after.settings, keyChange, after.reputation.provider) },
		});
		return Response.json({ data: { ...after, canManage: true, saved: true } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`Upload settings could not be saved: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.UPLOADS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
