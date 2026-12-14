import { signedConfig } from "@/lib/platform/ai-security/config";
import { aiSecurityError, appName, sdkTenant } from "@/lib/platform/ai-security/route";

export const dynamic = "force-dynamic";

// SHIELD: AI app security — GET /api/ai-security/config?app=<service name>
//
// The policy an app's SDK runs its AI security checks with, as a compact JWS
// signed with the environment's Ed25519 attestation key, and that key's
// public JWK. API keys only; the key's environment is the tenant. SDKs fetch
// it in the background every minute and keep the last good one.

const PER_MINUTE = Number(process.env.SHIELD360_AI_SECURITY_CONFIG_PER_MINUTE) || 600;

export async function GET(request: Request) {
	try {
		const tenantId = await sdkTenant(request, "config", PER_MINUTE);
		const app = appName(new URL(request.url).searchParams.get("app"));
		const config = await signedConfig(tenantId, app);
		return Response.json(config, { headers: { "Cache-Control": "private, max-age=30" } });
	} catch (err) {
		return aiSecurityError(err);
	}
}
