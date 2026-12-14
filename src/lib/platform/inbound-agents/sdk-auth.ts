import getMessage from "@/constants/messages";
import { getVerifiedApiKey } from "@/helpers/server/api-key-binding";
import { isValidTenantId } from "@/lib/platform/collector/tenant";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: inbound agents — the SDK verifiers' routes authenticate with the
// receiver environment's Shield360 API key (Bearer). Middleware verifies the
// key and binds its database config; here the key is looked up again (by its
// hash, so no key is ever compared character by character) and must name
// that same config. The key's own environment is the tenant: nothing in the
// request can name another. A session is never accepted on these routes.

export type InboundKeyContext = { tenantId: string; keyId: string };

const NO_STORE = { "Cache-Control": "no-store" };

export async function inboundKey(request: Request, bucket: "policy" | "decisions", perMinute: number): Promise<{ denied: Response } | ({ denied?: undefined } & InboundKeyContext)> {
	const m = getMessage();
	const key = await getVerifiedApiKey(request);
	if (!key?.id || !key.createdByUserId || !isValidTenantId(key.databaseConfigId)) {
		return { denied: Response.json({ err: m.NO_API_KEY }, { status: 401, headers: NO_STORE }) };
	}
	// Per key: one receiver's verifiers share an allowance, and another key's traffic never spends it.
	const limit = await getLimiter().consume(`inbound-agents:${bucket}:${key.id}`, perMinute, 60_000);
	if (!limit.allowed) {
		return {
			denied: Response.json(
				{ err: m.INBOUND_AGENTS_RATE_LIMITED },
				{ status: 429, headers: { ...NO_STORE, "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } }
			),
		};
	}
	return { tenantId: key.databaseConfigId, keyId: key.id };
}
