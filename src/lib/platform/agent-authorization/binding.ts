import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { findActiveProxyKeys, hasHostedProxySecret, HOSTED_PROXY_SECRET_HEADER, hostedProxySecret, isProxyKeyShaped } from "@/lib/platform/collector/proxy-keys";

// SHIELD: agent authorization — the environment an enforcement point vouches for.
//
// The check API decides the agent from its own token. An enforcement point
// that also proves which environment it enforces for binds the decision to
// it, and an agent of any other environment is refused: the AI proxy sends
// its collector token, the hosted proxy its service secret and the proxy key
// the request came in on. Nothing in the request body chooses either.
//
//   none        not bound (a customer-run SDK wrapper holding only the agent's token)
//   bound       the environment the point proved
//   rejected    a credential was sent and is not valid: the point cannot vouch

export const PROXY_KEY_HEADER = "x-shield360-proxy-key";

export type PointBinding = { kind: "none" } | { kind: "bound"; tenantId: string; via: "collector" | "hosted_proxy" } | { kind: "rejected" };

export async function enforcementPointBinding(request: Request, now = new Date()): Promise<PointBinding> {
	const headers = request.headers;
	if (headers.has(HOSTED_PROXY_SECRET_HEADER)) {
		const secret = hostedProxySecret();
		// Compared in constant time (proxy-keys.ts).
		if (!secret || !hasHostedProxySecret(request, secret)) return { kind: "rejected" };
		const key = headers.get(PROXY_KEY_HEADER)?.trim() ?? "";
		if (!isProxyKeyShaped(key)) return { kind: "rejected" };
		const found = (await findActiveProxyKeys([key], now)).get(key);
		return found ? { kind: "bound", tenantId: found.databaseConfigId, via: "hosted_proxy" } : { kind: "rejected" };
	}
	const token = headers.get(COLLECTOR_TOKEN_HEADER)?.trim();
	if (token) {
		const collector = await authenticateCollector(token);
		return collector ? { kind: "bound", tenantId: collector.databaseConfigId, via: "collector" } : { kind: "rejected" };
	}
	return { kind: "none" };
}
