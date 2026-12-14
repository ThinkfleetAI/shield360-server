import { auditPortalAuth } from "@/lib/portal/audit";
import { signedInRedirect } from "@/lib/portal/sign-in";
import { admitPortalSsoUser } from "@/lib/portal/sso/admission";
import { clearedBindingCookie, portalLocation, safeReturnTo, toPortalSignIn } from "@/lib/portal/sso/flow";
import type { SsoConfigRow } from "@/lib/portal/sso/config";
import type { PortalSsoErrorCode } from "@/lib/portal/sso/types";

// SHIELD: customer portal SSO — the end of a sign-in both protocols share:
// admission (admission.ts), then a portal session exactly like the password
// and emailed-link sign-ins start (lib/portal/sign-in.ts), and the landing
// page chosen when the sign-in started. Every outcome is audited with ids and
// a reason code; never an assertion, a code or a token.

export type SsoMethod = "saml" | "oidc";

/** A refused sign-in: audited, the binding cookie cleared, back to the sign-in page. */
export async function refuseSso(request: Request, customerId: string, method: SsoMethod, reason: string, error: PortalSsoErrorCode, who: { userId?: string; email?: string } = {}): Promise<Response> {
	await auditPortalAuth(request, "portal.sign_in.sso", "denied", { ...who, customerId }, { method, reason });
	return toPortalSignIn(error, { "Set-Cookie": clearedBindingCookie() });
}

export async function finishSsoSignIn(
	request: Request,
	config: Pick<SsoConfigRow, "customerId" | "jitProvisioning">,
	identity: { email: string; name: string | null; returnTo: string | null },
	method: SsoMethod
): Promise<Response> {
	let admission;
	try {
		admission = await admitPortalSsoUser(config, identity);
	} catch {
		return refuseSso(request, config.customerId, method, "admission_failed", "failed", { email: identity.email });
	}
	if (!admission.admitted) {
		return refuseSso(request, config.customerId, method, admission.reason, admission.reason, { userId: admission.userId, email: identity.email });
	}
	await auditPortalAuth(request, "portal.sign_in.sso", "success", { userId: admission.userId, email: identity.email, customerId: config.customerId }, { method, ...(admission.created ? { provisioned: "jit" } : {}) });
	return signedInRedirect(request, admission.userId, portalLocation(safeReturnTo(identity.returnTo)), [clearedBindingCookie()]);
}
