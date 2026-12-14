import { PROVIDER_ID } from "@/lib/security/rules/model";

// SHIELD: identity-aware access — identity providers people sign in with at
// Shield360 Edge (Security → Identity providers): generic OpenID Connect,
// with presets for Okta, Microsoft Entra ID, Google Workspace, Auth0 and
// Keycloak. Rules in the security rules engine name a provider by its id
// (slug). Pure and client-safe: the routes, the store and the page read it.
//
// SAML is not offered: no maintained Go SAML library we could vet makes the
// assertion parsing (XML signature wrapping) safe enough to own in Edge for
// this release. Every preset here speaks OpenID Connect, which each of these
// providers supports.

export const IDP_PRESETS = ["generic", "okta", "entra", "google", "auth0", "keycloak"] as const;
export type IdpPreset = (typeof IDP_PRESETS)[number];

export type PresetDefaults = {
	/** An example issuer, with <placeholders> to replace. */
	issuerExample: string;
	scopes: string[];
	groupsClaim: string;
	/** Whether the provider can put groups in the ID token at all. */
	groups: boolean;
};

export const PRESET_DEFAULTS: Record<IdpPreset, PresetDefaults> = {
	generic: { issuerExample: "https://idp.example.com", scopes: ["openid", "email", "profile"], groupsClaim: "groups", groups: true },
	okta: { issuerExample: "https://<your-org>.okta.com/oauth2/default", scopes: ["openid", "email", "profile", "groups"], groupsClaim: "groups", groups: true },
	entra: { issuerExample: "https://login.microsoftonline.com/<tenant-id>/v2.0", scopes: ["openid", "email", "profile"], groupsClaim: "groups", groups: true },
	google: { issuerExample: "https://accounts.google.com", scopes: ["openid", "email", "profile"], groupsClaim: "groups", groups: false },
	auth0: { issuerExample: "https://<tenant>.us.auth0.com/", scopes: ["openid", "email", "profile"], groupsClaim: "https://example.com/groups", groups: true },
	keycloak: { issuerExample: "https://<host>/realms/<realm>", scopes: ["openid", "email", "profile"], groupsClaim: "groups", groups: true },
};

export const IDP_LIMITS = { providers: 20, name: 80, issuer: 512, clientId: 256, clientSecret: 2048, scopes: 20, scope: 64 } as const;

/** Where Edge receives the provider's answer, on every protected host. */
export const CALLBACK_PATH = "/.shield360/auth/callback";
export const JWKS_PATH = "/.shield360/auth/jwks.json";
export const LOGOUT_PATH = "/.shield360/auth/logout";

const CONTROL = /[\u0000-\u001f\u007f]/;
const SCOPE = /^[\x21\x23-\x5b\x5d-\x7e]{1,64}$/;
const CLAIM = /^[A-Za-z0-9_:./-]{1,64}$/;

/** What the page and the routes show: never the client secret, only whether one is stored. */
export type IdentityProviderView = {
	id: string;
	slug: string;
	name: string;
	preset: IdpPreset;
	issuer: string;
	clientId: string;
	hasClientSecret: boolean;
	scopes: string[];
	groupsClaim: string;
	enabled: boolean;
	discovery: DiscoveryView | null;
	discoveredAt: string | null;
	updatedAt: string;
	/** Rules in force that name this provider. */
	usedBy: number;
};

export type DiscoveryView = {
	authorizationEndpoint: string;
	tokenEndpoint: string;
	jwksUri: string;
	endSessionEndpoint: string | null;
	pkceS256: boolean | null;
};

export type ProviderInput = {
	slug: string;
	name: string;
	preset: IdpPreset;
	issuer: string;
	clientId: string;
	/** undefined: keep the stored one; null: remove it; a string: store it. */
	clientSecret: string | null | undefined;
	scopes: string[];
	groupsClaim: string;
	enabled: boolean;
};

export type InputProblem = "invalid" | "slug" | "name" | "preset" | "issuer" | "client_id" | "client_secret" | "scopes" | "groups_claim" | "enabled";

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** An issuer as stored: https, no credentials, query or fragment. Kept as written otherwise (a trailing slash matters to some providers). */
export function normaliseIssuer(raw: unknown, allowHttp = false): string | null {
	if (typeof raw !== "string") return null;
	const v = raw.trim();
	if (!v || v.length > IDP_LIMITS.issuer || CONTROL.test(v) || v.includes("<") || v.includes(">")) return null;
	let u: URL;
	try {
		u = new URL(v);
	} catch {
		return null;
	}
	if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) return null;
	if (u.username || u.password || u.search || u.hash || !u.hostname) return null;
	return v;
}

/**
 * A provider from a request. `existing`: the stored provider for a change
 * (fields left out keep their values). A changed issuer needs the client
 * secret again (or its removal): a stored secret never goes to a new
 * address it was not entered for.
 */
export function parseProviderInput(raw: unknown, existing?: ProviderInput): { ok: true; input: ProviderInput } | { ok: false; problem: InputProblem } {
	if (!isObject(raw)) return { ok: false, problem: "invalid" };
	const pick = <K extends keyof ProviderInput>(k: K, fallback: ProviderInput[K]) => (raw[k] === undefined ? (existing ? existing[k] : fallback) : raw[k]);
	const slug = existing ? existing.slug : raw.slug;
	if (typeof slug !== "string" || !PROVIDER_ID.test(slug)) return { ok: false, problem: "slug" };
	if (existing && raw.slug !== undefined && raw.slug !== existing.slug) return { ok: false, problem: "slug" };
	const name = pick("name", "");
	if (typeof name !== "string" || !name.trim() || name.trim().length > IDP_LIMITS.name || CONTROL.test(name)) return { ok: false, problem: "name" };
	const preset = pick("preset", "generic");
	if (typeof preset !== "string" || !(IDP_PRESETS as readonly string[]).includes(preset)) return { ok: false, problem: "preset" };
	const issuer = normaliseIssuer(pick("issuer", ""));
	if (!issuer) return { ok: false, problem: "issuer" };
	const clientId = pick("clientId", "");
	if (typeof clientId !== "string" || !clientId.trim() || clientId.trim().length > IDP_LIMITS.clientId || CONTROL.test(clientId)) return { ok: false, problem: "client_id" };
	let clientSecret: string | null | undefined = undefined;
	if (raw.clientSecret === null) clientSecret = null;
	else if (raw.clientSecret !== undefined) {
		if (typeof raw.clientSecret !== "string" || raw.clientSecret.length > IDP_LIMITS.clientSecret || CONTROL.test(raw.clientSecret)) return { ok: false, problem: "client_secret" };
		clientSecret = raw.clientSecret.trim() || null;
	}
	if (existing && issuer !== existing.issuer && clientSecret === undefined && existing.clientSecret !== null) return { ok: false, problem: "client_secret" };
	const scopesRaw = pick("scopes", PRESET_DEFAULTS[preset as IdpPreset].scopes);
	if (!Array.isArray(scopesRaw) || scopesRaw.length > IDP_LIMITS.scopes || !scopesRaw.every((s) => typeof s === "string" && SCOPE.test(s))) return { ok: false, problem: "scopes" };
	const scopes = Array.from(new Set(["openid", ...(scopesRaw as string[])]));
	const groupsClaim = pick("groupsClaim", PRESET_DEFAULTS[preset as IdpPreset].groupsClaim);
	if (typeof groupsClaim !== "string" || !CLAIM.test(groupsClaim)) return { ok: false, problem: "groups_claim" };
	const enabled = pick("enabled", true);
	if (typeof enabled !== "boolean") return { ok: false, problem: "enabled" };
	return { ok: true, input: { slug, name: name.trim(), preset: preset as IdpPreset, issuer, clientId: clientId.trim(), clientSecret, scopes, groupsClaim, enabled } };
}
