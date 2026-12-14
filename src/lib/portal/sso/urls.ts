import { portalUrl } from "@/lib/portal/host";

// SHIELD: customer portal SSO — the addresses a customer's IT gives their
// identity provider. One entity ID, ACS and OIDC callback per customer, so an
// assertion or a code meant for one customer is never accepted for another.

export type PortalSsoUrls = {
	entityId: string;
	acsUrl: string;
	metadataUrl: string;
	loginUrl: string;
	oidcCallbackUrl: string;
};

/** Null when the portal is off (no SHIELD360_PORTAL_HOST). */
export function portalSsoUrls(customerId: string, env?: Record<string, string | undefined>): PortalSsoUrls | null {
	const base = portalUrl(`/api/portal/sso/${encodeURIComponent(customerId)}`, env);
	if (!base) return null;
	return {
		entityId: `${base}/saml/metadata`,
		acsUrl: `${base}/saml/acs`,
		metadataUrl: `${base}/saml/metadata`,
		loginUrl: `${base}/login`,
		oidcCallbackUrl: `${base}/oidc/callback`,
	};
}
