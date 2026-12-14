import getMessage from "@/constants/messages";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: agent request signing — the SDK routes authenticate with the
// environment's Shield360 API key (Bearer), looked up by its hash. The key's
// own environment is the tenant: nothing in the request can name another. A
// session is never accepted here.

export const NO_STORE = { "Cache-Control": "no-store" };

export async function signingKeyAuth(request: Request, bucket: "signer" | "keys", perMinute: number): Promise<{ denied: Response } | { denied?: undefined; tenantId: string; keyId: string }> {
	const m = getMessage();
	const key = await getVerifiedApiKey(request);
	if (!key?.id || !key.createdByUserId || !isValidTenantId(key.databaseConfigId)) {
		return { denied: Response.json({ err: m.NO_API_KEY }, { status: 401, headers: NO_STORE }) };
	}
	const limit = await getLimiter().consume(`agent-signing:${bucket}:${key.id}`, perMinute, 60_000);
	if (!limit.allowed) {
		return {
			denied: Response.json(
				{ err: m.AGENT_SIGNING_RATE_LIMITED },
				{ status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }
			),
		};
	}
	return { tenantId: key.databaseConfigId, keyId: key.id };
}
