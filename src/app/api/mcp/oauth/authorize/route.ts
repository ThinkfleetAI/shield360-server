import getMessage from "@/constants/messages";
import { getCurrentUser } from "@/lib/session";
import { appBaseUrl } from "@/lib/alerts/channels/format";
import { organisationOfConfig, writeAuditEvent } from "@/lib/audit/record";
import {
	allowedRedirectUri,
	clientForAuthorize,
	isPkceChallenge,
	issueCode,
	normaliseScope,
	OAuthError,
	signConsent,
	stillMember,
	verifyConsent,
	type ConsentRequest,
} from "@/lib/platform/agent-gateway/oauth";

export const dynamic = "force-dynamic";

// GET  /api/mcp/oauth/authorize — SHIELD: the OAuth 2.0 authorization
//      endpoint. A signed-in member of the organisation that owns the agent
//      is shown what is asking and decides; a signed-out person is sent to
//      sign in first.
// POST /api/mcp/oauth/authorize — the decision, from that page only: the
//      form carries a token signed for this person and these parameters,
//      and the request must come from the deployment's own origin.
//
// The redirect_uri must be one of Microsoft's callback addresses (or listed
// in SHIELD360_OAUTH_REDIRECT_URIS); an unknown client or address is answered
// here and never redirected to.

const MAX_BODY_BYTES = 8 * 1024;

const escapeHtml = (value: string) =>
	value.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] as string);

function page(title: string, body: string, status = 200): Response {
	const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escapeHtml(title)}</title>
<style>body{font-family:system-ui,-apple-system,Segoe UI,sans-serif;background:#fafaf9;color:#1c1917;margin:0;padding:16px}main{max-width:480px;margin:48px auto;background:#fff;border:1px solid #e7e5e4;border-radius:12px;padding:24px}h1{font-size:20px;margin:0 0 12px}p{line-height:1.5}dl{display:grid;grid-template-columns:auto 1fr;gap:4px 12px}dt{color:#78716c}dd{margin:0;word-break:break-all}.row{display:flex;gap:8px;margin-top:20px}button{font:inherit;padding:8px 16px;border-radius:8px;border:1px solid #d6d3d1;background:#fff;cursor:pointer}button.primary{background:#1c1917;color:#fff;border-color:#1c1917}@media (prefers-color-scheme:dark){body{background:#0c0a09;color:#e7e5e4}main{background:#1c1917;border-color:#292524}button{background:#292524;color:#e7e5e4;border-color:#44403c}button.primary{background:#e7e5e4;color:#1c1917}}</style>
</head><body><main><h1>${escapeHtml(title)}</h1>${body}</main></body></html>`;
	return new Response(html, {
		status,
		headers: {
			"Content-Type": "text/html; charset=utf-8",
			"Cache-Control": "no-store",
			"X-Frame-Options": "DENY",
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; form-action 'self' https:; frame-ancestors 'none'",
			"Referrer-Policy": "no-referrer",
		},
	});
}

function errorPage(message: string, status = 400) {
	return page(getMessage().AGENT_OAUTH_ERROR_TITLE, `<p>${escapeHtml(message)}</p>`, status);
}

function redirectWith(redirectUri: string, params: Record<string, string>): Response {
	const url = new URL(redirectUri);
	for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
	return new Response(null, { status: 303, headers: { Location: url.toString(), "Cache-Control": "no-store" } });
}

type Params = { clientId: string; redirectUri: string; state: string; codeChallenge: string; codeChallengeMethod: string; scope: string; responseType: string };

function readParams(source: URLSearchParams): Params {
	return {
		clientId: source.get("client_id") || "",
		redirectUri: source.get("redirect_uri") || "",
		state: (source.get("state") || "").slice(0, 500),
		codeChallenge: source.get("code_challenge") || "",
		codeChallengeMethod: source.get("code_challenge_method") || "",
		scope: source.get("scope") || "",
		responseType: source.get("response_type") || "",
	};
}

/** Checks the request before anything is shown; returns the agent and the normalised request, or a response. */
type Validated = { response: Response } | { client: { id: string; name: string; tenantId: string }; redirectUri: string; scope: string };

async function validate(params: Params): Promise<Validated> {
	const m = getMessage();
	const client = await clientForAuthorize(params.clientId);
	if (!client) return { response: errorPage(m.AGENT_OAUTH_UNKNOWN_CLIENT) };
	const redirectUri = allowedRedirectUri(params.redirectUri);
	if (!redirectUri) return { response: errorPage(m.AGENT_OAUTH_BAD_REDIRECT) };
	// From here on, errors go back to the client.
	if (params.responseType !== "code") return { response: redirectWith(redirectUri, { error: "unsupported_response_type", state: params.state }) };
	if (params.codeChallenge && (params.codeChallengeMethod !== "S256" || !isPkceChallenge(params.codeChallenge))) {
		return { response: redirectWith(redirectUri, { error: "invalid_request", error_description: "Use PKCE with S256.", state: params.state }) };
	}
	let scope: string;
	try {
		scope = normaliseScope(params.scope);
	} catch (error) {
		if (error instanceof OAuthError) return { response: redirectWith(redirectUri, { error: "invalid_scope", state: params.state }) };
		throw error;
	}
	return { client, redirectUri, scope };
}

async function audit(request: Request, outcome: "success" | "denied", tenantId: string, agentId: string, userId: string, decision: string) {
	await writeAuditEvent(
		{ category: "auth", action: "agent_oauth.authorize", outcome, method: "POST", path: "/api/mcp/oauth/authorize", targetType: "agent", targetId: agentId, metadata: { decision } },
		{ actorType: "user", actorId: userId, databaseConfigId: tenantId, organisationId: await organisationOfConfig(tenantId).catch(() => undefined) },
		request
	);
}

export async function GET(request: Request): Promise<Response> {
	const m = getMessage();
	const url = new URL(request.url);
	const params = readParams(url.searchParams);
	const checked = await validate(params);
	if ("response" in checked) return checked.response;
	const { client, redirectUri, scope } = checked;

	const user = await getCurrentUser();
	if (!user) {
		const back = `${url.pathname}${url.search}`;
		return new Response(null, { status: 303, headers: { Location: `/login?callbackUrl=${encodeURIComponent(back)}`, "Cache-Control": "no-store" } });
	}
	if (!(await stillMember(user.id, client.tenantId))) return errorPage(m.AGENT_OAUTH_NOT_MEMBER, 403);

	const consent: ConsentRequest = { userId: user.id, clientId: client.id, redirectUri, state: params.state, codeChallenge: params.codeChallenge, scope };
	const hidden = {
		client_id: client.id,
		redirect_uri: redirectUri,
		state: params.state,
		code_challenge: params.codeChallenge,
		code_challenge_method: params.codeChallenge ? "S256" : "",
		scope,
		response_type: "code",
		consent: signConsent(consent),
	};
	const inputs = Object.entries(hidden)
		.map(([k, v]) => `<input type="hidden" name="${k}" value="${escapeHtml(v)}">`)
		.join("");
	const target = new URL(redirectUri).host;
	return page(
		m.AGENT_OAUTH_CONSENT_TITLE,
		`<p>${escapeHtml(m.AGENT_OAUTH_CONSENT_INTRO(client.name))}</p>
<dl><dt>${escapeHtml(m.AGENT_OAUTH_CONSENT_AGENT)}</dt><dd>${escapeHtml(client.name)}</dd><dt>${escapeHtml(m.AGENT_OAUTH_CONSENT_SIGNED_IN)}</dt><dd>${escapeHtml(user.email || user.id)}</dd><dt>${escapeHtml(m.AGENT_OAUTH_CONSENT_RETURNS_TO)}</dt><dd>${escapeHtml(target)}</dd></dl>
<p>${escapeHtml(m.AGENT_OAUTH_CONSENT_EXPLAIN)}</p>
<form method="post" action="/api/mcp/oauth/authorize">${inputs}<div class="row"><button class="primary" type="submit" name="decision" value="allow">${escapeHtml(m.AGENT_OAUTH_ALLOW)}</button><button type="submit" name="decision" value="deny">${escapeHtml(m.AGENT_OAUTH_DENY)}</button></div></form>`
	);
}

function sameOrigin(request: Request): boolean {
	const base = appBaseUrl();
	const origin = request.headers.get("origin");
	if (!origin) return false;
	if (base && origin === base) return true;
	const host = request.headers.get("host");
	try {
		return !!host && new URL(origin).host === host;
	} catch {
		return false;
	}
}

export async function POST(request: Request): Promise<Response> {
	const m = getMessage();
	if (!sameOrigin(request)) return errorPage(m.AGENT_OAUTH_BAD_FORM, 403);
	const raw = await request.text();
	if (raw.length > MAX_BODY_BYTES) return errorPage(m.AGENT_OAUTH_BAD_FORM);
	if (!(request.headers.get("content-type") || "").toLowerCase().startsWith("application/x-www-form-urlencoded")) return errorPage(m.AGENT_OAUTH_BAD_FORM);
	const form = new URLSearchParams(raw);
	const params = readParams(form);
	const checked = await validate(params);
	if ("response" in checked) return checked.response;
	const { client, redirectUri, scope } = checked;

	const user = await getCurrentUser();
	if (!user) return errorPage(m.AGENT_OAUTH_SIGN_IN_AGAIN, 401);
	const consent: ConsentRequest = { userId: user.id, clientId: client.id, redirectUri, state: params.state, codeChallenge: params.codeChallenge, scope };
	if (!verifyConsent(form.get("consent"), consent)) return errorPage(m.AGENT_OAUTH_BAD_FORM, 403);
	if (!(await stillMember(user.id, client.tenantId))) return errorPage(m.AGENT_OAUTH_NOT_MEMBER, 403);

	if (form.get("decision") !== "allow") {
		await audit(request, "denied", client.tenantId, client.id, user.id, "deny");
		return redirectWith(redirectUri, { error: "access_denied", state: params.state });
	}
	const code = await issueCode(client, user.id, { redirectUri, codeChallenge: params.codeChallenge, scope });
	await audit(request, "success", client.tenantId, client.id, user.id, "allow");
	return redirectWith(redirectUri, { code, state: params.state });
}
