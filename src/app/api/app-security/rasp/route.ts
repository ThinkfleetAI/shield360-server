import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { withRouteAccess } from "@/lib/access/route-access";
import { recordAuditEvent } from "@/lib/audit/route";
import { withLicensedChange } from "@/lib/licensing/enforcement";
import { refuseWhenReadOnly } from "@/lib/offboarding/read-only";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { publicJwk } from "@/lib/platform/agent-authorization/signing";
import { PolicyError, policyScope } from "@/lib/platform/sequence-policies/scope";
import { appNameOf } from "@/lib/security/app-identity";
// SHIELD: free app protection — the plan's protected apps on the free tool.
import { refuseUnprotectedApp } from "@/lib/billing/app-protection";
import { getRaspSettings, inheritedDecoyPaths, parseRaspSettingsInput, saveRaspSettings } from "@/lib/security/rasp/settings";
import type { RaspSettings } from "@/lib/security/rasp/types";
import { consoleLog } from "@/utils/log";
import { parseJsonBody } from "@/utils/request-json";

export const dynamic = "force-dynamic";

// SHIELD: runtime protection (RASP) — one app's settings, on WAF & RASP → RASP.
//
// GET /api/app-security/rasp?app=<service name> — the settings (the
//   contract's defaults when none were saved), whether the organisation
//   stores content (snippets need it), whether the caller may change them, and
//   the environment's public key (JWK) the SDKs must pin, the environment's
//   decoy paths the app inherits, and (SHIELD: RASP environment defaults) the
//   defaults it follows and what it gets with them (`effective`).
// PUT /api/app-security/rasp { app, enabled, killSwitch, snippets, mode,
//   attacks, allow, sinks, iast, deception, followDefaults } — replaces them. Needs
//   policies.manage; audited with the settings before and after, and the
//   decoy change spelled out (the audit record keeps no lists).
//
// The environment is always the caller's current one, checked to belong to
// their organisation (policyScope); a config id in the request is ignored.
// The SDKs read the settings as a signed config at /api/rasp/config.

const NO_STORE = { "Cache-Control": "private, no-store" };

function scopeError(err: unknown): Response {
	if (err instanceof PolicyError) return Response.json({ err: err.message }, { status: err.status, headers: NO_STORE });
	consoleLog(`RASP settings request failed: ${err instanceof Error ? err.name : "error"}`);
	return Response.json({ err: getMessage().RASP_SETTINGS_LOAD_FAILED }, { status: 500, headers: NO_STORE });
}

async function storesContent(tenantId: string): Promise<boolean> {
	return (await contentPolicyFor(tenantId)).settings.storeContent === true;
}

/**
 * The environment's public key the SDKs pin to verify the signed config
 * (sdk/rasp/README.md "Key pinning"), as a JWK; null when it cannot be read.
 * Public by nature; the private half never leaves the key store.
 */
async function configPublicKey(tenantId: string): Promise<Record<string, string> | null> {
	try {
		const key = await getAttestationKey(tenantId);
		return publicJwk(key.publicKeyPem, key.keyId);
	} catch {
		return null;
	}
}

/** SHIELD: deception — the decoy settings in one short line: action, TTL and how many paths. */
function deceptionState(settings: RaspSettings | null): string {
	const d = settings?.deception;
	if (!d?.paths.length) return "off";
	return `${d.action} ${d.ttlSeconds}s, ${d.paths.length} ${d.paths.length === 1 ? "path" : "paths"}`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/**
 * SHIELD: deception — what the audit record keeps of a decoy change, in the
 * shape the audit sanitiser stores (lib/audit/record.ts: no lists, at most 20
 * keys, 256 characters a string): the state before and after, a digest of
 * each whole block, how many paths were added and removed, and as many of
 * those paths as fit (`a_n` added, `r_n` removed; a path is at most 256
 * characters), with `unlisted` counting the rest. Paths are URLs the app does
 * not serve, never secrets.
 */
function deceptionAudit(before: RaspSettings | null, after: RaspSettings): Record<string, unknown> {
	const old = before?.deception?.paths || [];
	const now = after.deception?.paths || [];
	const added = now.filter((p) => !old.includes(p));
	const removed = old.filter((p) => !now.includes(p));
	const out: Record<string, unknown> = {
		before: deceptionState(before),
		after: deceptionState(after),
		digestBefore: sha256(JSON.stringify(before?.deception || null)),
		digestAfter: sha256(JSON.stringify(after.deception || null)),
		added: added.length,
		removed: removed.length,
	};
	// 20 keys at most: the six above, `unlisted`, and 13 paths.
	const room = 13;
	const listed = [...added.map((p, i) => [`a_${i + 1}`, p]), ...removed.map((p, i) => [`r_${i + 1}`, p])].slice(0, room);
	for (const [k, p] of listed) out[k] = p;
	out.unlisted = added.length + removed.length - listed.length;
	return out;
}

async function GETHandler(request: Request) {
	const m = getMessage();
	const app = appNameOf(new URL(request.url).searchParams.get("app"));
	if (!app) return Response.json({ err: m.APP_SECURITY_APP_REQUIRED }, { status: 400, headers: NO_STORE });
	try {
		const scope = await policyScope(request);
		const [stored, content, publicKey, inheritedDecoys] = await Promise.all([getRaspSettings(scope.databaseConfigId, app), storesContent(scope.databaseConfigId), configPublicKey(scope.databaseConfigId), inheritedDecoyPaths(scope.databaseConfigId)]);
		return Response.json({ data: { ...stored, storesContent: content, canManage: scope.canManage, publicKey, inheritedDecoys } }, { headers: NO_STORE });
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
	const input = parseRaspSettingsInput(parsed.data);
	if (!input.ok) return Response.json({ err: input.error }, { status: 400, headers: NO_STORE });
	let scope;
	try {
		scope = await policyScope(request);
	} catch (err) {
		return scopeError(err);
	}
	if (!scope.canManage) return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 403, headers: NO_STORE });
	// SHIELD: free app protection — switching protection on for one app more than the plan includes is refused with an upgrade.
	if (input.settings.enabled) {
		const limited = await refuseUnprotectedApp(request, scope.organisationId, input.settings.app);
		if (limited) return limited;
	}
	try {
		const { before, after } = await saveRaspSettings(scope.databaseConfigId, input.settings, scope.userId || null);
		await recordAuditEvent({
			action: "rasp.settings.update",
			category: "change",
			targetType: "app",
			targetId: after.app,
			metadata: { tenantId: scope.databaseConfigId, before, after, deception: deceptionAudit(before, after) },
		});
		return Response.json({ data: { settings: after, saved: true } }, { headers: NO_STORE });
	} catch (err) {
		consoleLog(`RASP settings could not be saved: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_SETTINGS_SAVE_FAILED }, { status: 500, headers: NO_STORE });
	}
}

export const GET = withRouteAccess("compliance.dataprotection.view", GETHandler, { requireDbConfig: true });
export const PUT = withLicensedChange(withRouteAccess("policies.manage", PUTHandler, { requireDbConfig: true }));
