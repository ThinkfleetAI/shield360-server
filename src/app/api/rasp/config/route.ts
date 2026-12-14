import getMessage from "@/constants/messages";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { publicJwk } from "@/lib/platform/agent-authorization/signing";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { moduleJobGate } from "@/lib/modules/jobs";
import { contentPolicyFor } from "@/lib/platform/retention/store";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { noteProtectedApps } from "@/lib/billing/protected-apps";
import { appNameOf } from "@/lib/security/app-identity";
import { buildRaspClaims, etagMatches, raspConfigBody, raspConfigEtag, raspConfigVersion, signRaspConfig, withBehavior } from "@/lib/security/rasp/config";
// SHIELD: behavior profiles.
import { signedBehaviorFor } from "@/lib/security/rasp/behavior-store";
import { listLegacyCustomRules } from "@/lib/security/rasp/custom-rules-store";
import { getRaspSettings, inheritedDecoyPaths, withInheritedDecoys } from "@/lib/security/rasp/settings";
import { defaultRaspSettings } from "@/lib/security/rasp/types";
// SHIELD: security rules engine — the rule set merged into the app's config.
import { raspWithRules } from "@/lib/security/rules/serve";
import { importQuietly } from "@/lib/security/rules/import";
import { consoleLog } from "@/utils/log";
// SHIELD: uploads.
import { signedUploadsFor } from "@/lib/security/uploads/store";
// SHIELD: protection triangle.
import { edgeContextSection } from "@/lib/platform/edge/context-keys";

export const dynamic = "force-dynamic";

// SHIELD: runtime protection (RASP).
//
// GET /api/rasp/config?app=<application name> — the signed config an SDK
// polls (sdk/rasp/README.md): { config: <compact JWS>, keys: [JWK] }. Bearer
// API key only; the key's own environment is the tenant and nothing in the
// request can name another. If-None-Match is honoured (304).
//
// A runtime route: never refused for a missing module. Without the Security
// module the config is the contract's defaults, managed by nobody
// (config.ts raspConfigBody).

const PER_MINUTE = Number(process.env.SHIELD360_RASP_CONFIG_PER_MINUTE) || 1200;
const CACHE = "private, max-age=30";

export async function GET(request: Request) {
	const m = getMessage();
	const [authErr, auth] = await resolveRequestAuth(request);
	const tenantId = auth?.databaseConfigId;
	if (authErr || !auth || auth.via !== "apiKey" || !isValidTenantId(tenantId)) {
		return Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401, headers: { "Cache-Control": "no-store" } });
	}
	const app = appNameOf(new URL(request.url).searchParams.get("app"));
	if (!app) return Response.json({ err: m.RASP_CONFIG_APP_REQUIRED }, { status: 400, headers: { "Cache-Control": "no-store" } });

	const limit = await getLimiter().consume(`rasp:config:${tenantId}`, PER_MINUTE, 60_000);
	if (!limit.allowed) {
		return Response.json(
			{ err: m.RASP_CONFIG_RATE_LIMITED },
			{ status: 429, headers: { "Cache-Control": "no-store", "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }
		);
	}

	// SHIELD: four-pillar billing — the hosted product counts this app as protected this month (never refuses).
	noteProtectedApps(tenantId as string, [app], "rasp");
	try {
		const managed = await moduleJobGate("security").allowsConfig(tenantId);
		// SHIELD: RASP environment defaults — what the app gets once they apply.
		const own = managed ? (await getRaspSettings(tenantId as string, app)).effective : defaultRaspSettings(app);
		// Snippets need both the app's setting and the organisation storing content.
		const storesContent = managed && own.snippets ? (await contentPolicyFor(tenantId as string)).settings.storeContent === true : false;
		// SHIELD: custom rules — the environment's rules that apply to this app.
		// SHIELD: security rules engine — the old custom rules move into the rule set the first time they are seen;
		// until that has run they are sent as before, after the compiled rules.
		let ownRules = managed ? (await listLegacyCustomRules(tenantId as string)).rules : [];
		if (ownRules.length && (await importQuietly(tenantId as string))?.imported) ownRules = (await listLegacyCustomRules(tenantId as string)).rules;
		// SHIELD: security rules engine — compiled rules first, the environment's own after.
		const { settings, customRules } = managed ? await raspWithRules(tenantId as string, own, ownRules) : { settings: own, customRules: ownRules };
		// SHIELD: deception — the environment's decoy paths come with every app's own.
		const inherited = managed ? await inheritedDecoyPaths(tenantId as string) : [];
		let body = raspConfigBody(withInheritedDecoys(settings, inherited), { managed, storesContent }, customRules);
		// SHIELD: behavior profiles — the app's learned profile and mode, managed apps only; absent when off.
		if (managed) body = withBehavior(body, await signedBehaviorFor(tenantId as string, app).catch(() => null));
		// SHIELD: protection triangle — the app verifies Edge's context and signs its verdicts with this key.
		if (managed) {
			const edgeContext = await edgeContextSection(tenantId as string).catch(() => undefined);
			if (edgeContext) body.edgeContext = edgeContext;
		}
		// SHIELD: uploads — the upload policy and deep scan settings (environment and app), managed apps only.
		if (managed) {
			const uploads = await signedUploadsFor(tenantId as string, app).catch(() => null);
			if (uploads) body.uploads = uploads;
		}
		const key = await getAttestationKey(tenantId as string);
		const now = new Date();
		const etag = raspConfigEtag(raspConfigVersion(app, body), key.keyId, now);
		const headers = { "Cache-Control": CACHE, ETag: etag };
		if (etagMatches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
		const config = signRaspConfig(buildRaspClaims(app, body, now), { keyId: key.keyId, privateKeyPem: key.privateKeyPem });
		return Response.json({ config, keys: [publicJwk(key.publicKeyPem, key.keyId)] }, { headers });
	} catch (err) {
		consoleLog(`RASP config unavailable: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.RASP_CONFIG_UNAVAILABLE }, { status: 503, headers: { "Cache-Control": "no-store" } });
	}
}
