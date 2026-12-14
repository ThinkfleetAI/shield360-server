import { opsMfaAcr, opsTrustIdpMfa } from "@/lib/ops/config";

// SHIELD: operator console — whether a sign-in used more than one factor.
//
// Read once, when the session begins (the jwt callback in app/auth.ts keeps
// the answer on the token), and required on every operator console request.
// Only the deployment's own single sign-on can say so: an OpenID Connect
// sign-in whose `amr` names a second factor (RFC 8176) or whose `acr` is one
// the operator listed. A password, Google, GitHub or Base316 sign-in never
// counts. SHIELD360_OPS_TRUST_IDP_MFA=1 accepts any sign-in through the
// provider's own identity provider (OIDC or SAML) for one that enforces MFA
// on every sign-in without saying so in the token.

/** RFC 8176 methods that are a second factor, or a factor beyond a password. */
const MFA_METHODS = new Set(["mfa", "otp", "hwk", "swk", "sms", "tel", "fpt", "face", "iris", "retina", "vbm", "pop", "sc", "pin"]);

type Env = Record<string, string | undefined>;

export function signInUsedMfa(provider: string | undefined, profile: unknown, env: Env = process.env): boolean {
	if (provider !== "sso" && provider !== "saml") return false;
	if (opsTrustIdpMfa(env)) return true;
	if (provider !== "sso" || !profile || typeof profile !== "object") return false;
	const claims = profile as Record<string, unknown>;
	const amr = Array.isArray(claims.amr) ? claims.amr : typeof claims.amr === "string" ? [claims.amr] : [];
	if (amr.some((method) => typeof method === "string" && MFA_METHODS.has(method.toLowerCase()))) return true;
	const acr = typeof claims.acr === "string" ? claims.acr : null;
	return !!acr && opsMfaAcr(env).includes(acr);
}
