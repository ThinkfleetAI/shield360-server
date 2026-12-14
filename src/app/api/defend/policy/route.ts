import getMessage from "@/constants/messages";
import { getAttestationKey } from "@/lib/platform/ai-code/attestation";
import { publicJwk } from "@/lib/platform/agent-authorization/signing";
import { moduleJobGate } from "@/lib/modules/jobs";
import { noteProtectedApps } from "@/lib/billing/protected-apps";
import { appNameOf } from "@/lib/security/app-identity";
import { defendKey, NO_STORE } from "@/lib/security/defend/http";
import { buildDefendClaims, defendPolicyVersion, signDefendPolicy } from "@/lib/security/defend/policy";
import { readDefendPolicyBody } from "@/lib/security/defend/serve";
import { notePolicyFetch } from "@/lib/security/defend/store";
import { etagMatches, raspConfigEtag } from "@/lib/security/rasp/config";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: Defend (the app-protection API).
//
// GET /api/defend/policy?app=<application name> — the signed policy the
// Defend SDK polls: { config: <compact JWS, typ shield360-defend+jws>, keys }.
// Same shape, key, ETag and caching as /api/rasp/config, so the SDK reuses
// its config client. Bearer project API key only; the key's environment is
// the tenant. A runtime route: never refused for a missing module (without
// the Security module the policy manages nothing). Records the app as
// running Defend (the rules page's "installed" signal).

const PER_MINUTE = Number(process.env.SHIELD360_DEFEND_POLICY_PER_MINUTE) || 1200;

export async function GET(request: Request) {
	const m = getMessage();
	const ctx = await defendKey(request, "policy", PER_MINUTE);
	if (ctx.denied) return ctx.denied;
	const app = appNameOf(new URL(request.url).searchParams.get("app"));
	if (!app) return Response.json({ err: m.DEFEND_APP_REQUIRED }, { status: 400, headers: NO_STORE });
	noteProtectedApps(ctx.tenantId, [app], "rasp");
	try {
		const managed = await moduleJobGate("security").allowsConfig(ctx.tenantId);
		const body = await readDefendPolicyBody(ctx.tenantId, app, managed);
		void notePolicyFetch(ctx.tenantId, app);
		const key = await getAttestationKey(ctx.tenantId);
		const now = new Date();
		const etag = raspConfigEtag(defendPolicyVersion(app, body), key.keyId, now);
		const headers = { "Cache-Control": "private, max-age=5", ETag: etag };
		if (etagMatches(request.headers.get("if-none-match"), etag)) return new Response(null, { status: 304, headers });
		const config = signDefendPolicy(buildDefendClaims(app, body, now), { keyId: key.keyId, privateKeyPem: key.privateKeyPem });
		return Response.json({ config, keys: [publicJwk(key.publicKeyPem, key.keyId)] }, { headers });
	} catch (err) {
		consoleLog(`Defend policy unavailable: ${err instanceof Error ? err.name : "error"}`);
		return Response.json({ err: m.DEFEND_POLICY_UNAVAILABLE }, { status: 503, headers: NO_STORE });
	}
}
