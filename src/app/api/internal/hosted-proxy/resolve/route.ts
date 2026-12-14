import getMessage from "@/constants/messages";
import { authenticateHostedProxy, hostedProxyPolicy, readBoundedJson, type HostedProxyPolicy } from "@/lib/platform/collector/hosted-proxy";
import {
	findActiveProxyKeys,
	hostedTenantId,
	MAX_RESOLVE_KEYS,
	touchProxyKeys,
	ttlFor,
} from "@/lib/platform/collector/proxy-keys";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/internal/hosted-proxy/resolve — the hosted AI proxy asks
// what its keys are.
//
//   request   { keys: string[] }            at most 100
//   response  { results: [...] }            one per key, in order:
//             { valid: false }              unknown, revoked or expired (not which)
//             { valid: true, keyId, tenant, policy, ttlSeconds }
//
// `tenant` is an opaque keyed hash of the environment, never its id: the
// proxy keys its limits by it and can do nothing else with it. `policy` is
// the AI part of the device policy. The proxy may keep an answer for
// ttlSeconds (60, or less when the key expires sooner), so revocation takes
// effect within a minute.
//
// Authenticated by the service secret (X-Shield360-Hosted-Proxy-Secret);
// 404 where none is configured. A read-only licence or a closing
// organisation does not stop enforcement, so neither is checked here.

const MAX_BODY_BYTES = 64 * 1024;

async function POSTHandler(request: Request) {
	const m = getMessage();
	const [denied, secret] = authenticateHostedProxy(request);
	if (denied) return denied;

	const body = await readBoundedJson(request, MAX_BODY_BYTES);
	if (!body.ok) {
		return body.reason === "too-large"
			? Response.json({ err: m.HOSTED_PROXY_TOO_MANY_KEYS_IN_REQUEST }, { status: 413 })
			: Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const keys = (body.value as { keys?: unknown } | null)?.keys;
	if (!Array.isArray(keys) || keys.some((k) => typeof k !== "string")) {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	if (keys.length > MAX_RESOLVE_KEYS) {
		return Response.json({ err: m.HOSTED_PROXY_TOO_MANY_KEYS_IN_REQUEST }, { status: 413 });
	}

	const now = new Date();
	try {
		const active = await findActiveProxyKeys(keys as string[], now);
		const policies = new Map<string, Promise<HostedProxyPolicy>>();
		const policyOf = (databaseConfigId: string) => {
			let p = policies.get(databaseConfigId);
			if (!p) {
				p = hostedProxyPolicy(databaseConfigId);
				policies.set(databaseConfigId, p);
			}
			return p;
		};
		const results = await Promise.all(
			(keys as string[]).map(async (key) => {
				const found = active.get(key);
				if (!found) return { valid: false };
				return {
					valid: true,
					keyId: found.id,
					tenant: hostedTenantId(found.databaseConfigId, secret),
					policy: await policyOf(found.databaseConfigId),
					ttlSeconds: ttlFor(found, now),
				};
			})
		);
		await touchProxyKeys(Array.from(new Set(Array.from(active.values()).map((k) => k.id))), now);
		return Response.json({ results });
	} catch (err) {
		// The proxy keeps serving keys it already knows on their last policy.
		consoleLog(`Hosted proxy resolve failed: ${err instanceof Error ? err.message : String(err)}`);
		return Response.json({ err: m.HOSTED_PROXY_POLICY_UNAVAILABLE }, { status: 503 });
	}
}

export const POST = POSTHandler;
