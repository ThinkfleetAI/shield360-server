import { safeFetch, SsrfError, type LookupFn } from "@/lib/platform/connectors/datasource/http/safe-fetch";
import type { DiscoveryView } from "./model";

// SHIELD: identity-aware access — OpenID Connect discovery, read by the
// server when a provider is saved, to check the issuer before Edge relies on
// it. The issuer is typed by an administrator, so the read is SSRF-safe:
// https only, no credentials in the URL, every address the name resolves to
// checked (private, loopback, link-local and cloud metadata refused), every
// redirect re-checked, 5 s and 256 KiB at most (safe-fetch.ts).
//
// A self-hosted Shield360 whose identity provider lives on the same private
// network may allow private addresses with EDGE_IDP_ALLOW_PRIVATE_NETWORK=true;
// the hosted (cloud) edition ignores it. Edge reads discovery again itself,
// from its own network, when it first sends someone to sign in.

export const IDP_PRIVATE_NETWORK_ENV = "EDGE_IDP_ALLOW_PRIVATE_NETWORK";
const MAX_BYTES = 256 * 1024;

export function idpAllowsPrivateNetwork(env: NodeJS.ProcessEnv = process.env): boolean {
	if (env.SHIELD360_EDITION === "cloud") return false;
	return String(env[IDP_PRIVATE_NETWORK_ENV] || "").toLowerCase() === "true";
}

export type DiscoveryProblem = "unreachable" | "blocked" | "not_json" | "issuer_mismatch" | "endpoints" | "no_code_flow";
export type DiscoveryResult = { ok: true; discovery: DiscoveryView } | { ok: false; problem: DiscoveryProblem };

const httpsUrl = (v: unknown): string | null => {
	if (typeof v !== "string" || v.length > 1024) return null;
	try {
		const u = new URL(v);
		return u.protocol === "https:" && !u.username && !u.password ? v : null;
	} catch {
		return null;
	}
};

export type DiscoverOptions = { lookup?: LookupFn; fetchImpl?: typeof fetch; env?: NodeJS.ProcessEnv };

/** The provider's discovery document, checked: the same issuer, https endpoints, the code flow. */
export async function discoverIssuer(issuer: string, o: DiscoverOptions = {}): Promise<DiscoveryResult> {
	const url = `${issuer.replace(/\/+$/, "")}/.well-known/openid-configuration`;
	let doc: unknown;
	try {
		doc = await safeFetch(url, {
			allowHttp: false,
			allowPrivateNetwork: idpAllowsPrivateNetwork(o.env),
			timeoutMs: 5000,
			maxResponseBytes: MAX_BYTES,
			headers: { accept: "application/json" },
			lookup: o.lookup,
			fetchImpl: o.fetchImpl,
		});
	} catch (err) {
		return { ok: false, problem: err instanceof SsrfError ? "blocked" : "unreachable" };
	}
	if (!doc || typeof doc !== "object" || Array.isArray(doc)) return { ok: false, problem: "not_json" };
	const d = doc as Record<string, unknown>;
	// OpenID Connect Discovery 1.0 §4.3: the issuer in the document is exactly the one asked for.
	if (d.issuer !== issuer) return { ok: false, problem: "issuer_mismatch" };
	const authorizationEndpoint = httpsUrl(d.authorization_endpoint);
	const tokenEndpoint = httpsUrl(d.token_endpoint);
	const jwksUri = httpsUrl(d.jwks_uri);
	if (!authorizationEndpoint || !tokenEndpoint || !jwksUri) return { ok: false, problem: "endpoints" };
	if (Array.isArray(d.response_types_supported) && !d.response_types_supported.includes("code")) return { ok: false, problem: "no_code_flow" };
	const methods = Array.isArray(d.code_challenge_methods_supported) ? d.code_challenge_methods_supported : null;
	return {
		ok: true,
		discovery: {
			authorizationEndpoint,
			tokenEndpoint,
			jwksUri,
			endSessionEndpoint: httpsUrl(d.end_session_endpoint),
			pkceS256: methods ? methods.includes("S256") : null,
		},
	};
}
