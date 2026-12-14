// SHIELD: trust center — the host that serves the trust page at its root.
//
// SHIELD360_TRUST_HOST (trust.shield360.ai) names it; unset means the trust
// page is only at /trust on the app's own hosts. On the trust host the
// middleware lets through the trust center's API, Bot Check's challenge (the
// form's widget) and the health probe, shows the trust page for the root (the
// root page sends "/" to "/home", which is rewritten to "/trust"), and
// answers 404 for every other path the middleware sees: sign-in, the console
// and every API. Paths outside the middleware matcher (the public /trust
// pages, static files) are served as on any host.
//
// Pure and edge-safe: the middleware imports it.

type Env = Record<string, string | undefined>;
type HeaderSource = { get(name: string): string | null };

export function configuredTrustHost(env: Env = { SHIELD360_TRUST_HOST: process.env.SHIELD360_TRUST_HOST }): string | null {
	const raw = (env.SHIELD360_TRUST_HOST || "").trim().toLowerCase();
	if (!raw) return null;
	return /^[a-z0-9.-]+(:\d{1,5})?$/.test(raw) ? raw : null;
}

function hostMatches(candidate: string, configured: string): boolean {
	const host = candidate.trim().toLowerCase();
	if (!host) return false;
	if (host === configured) return true;
	return !configured.includes(":") && host.split(":")[0] === configured;
}

/** Whether the Host header or any X-Forwarded-Host entry names the trust host. */
export function isTrustHostRequest(headers: HeaderSource, env?: Env): boolean {
	const configured = configuredTrustHost(env);
	if (!configured) return false;
	const candidates = [headers.get("host") || "", ...(headers.get("x-forwarded-host") || "").split(",")];
	return candidates.some((candidate) => hostMatches(candidate, configured));
}

export type TrustHostDecision = { kind: "pass" } | { kind: "rewrite"; pathname: string } | { kind: "not_found" };

const under = (path: string, prefix: string) => path === prefix || path.startsWith(`${prefix}/`);

/** What the trust host does with a path that reached the middleware. */
export function trustHostDecision(pathname: string): TrustHostDecision {
	const path = pathname.toLowerCase().replace(/\/{2,}/g, "/");
	if (path.includes("..")) return { kind: "not_found" };
	if (under(path, "/api/trust")) return { kind: "pass" };
	if (path === "/api/bot-check/challenge" || path === "/api/health") return { kind: "pass" };
	if (path === "/home" || path === "/home/") return { kind: "rewrite", pathname: "/trust" };
	return { kind: "not_found" };
}
