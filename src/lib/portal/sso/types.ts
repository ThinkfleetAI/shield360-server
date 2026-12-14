// SHIELD: customer portal SSO — what the APIs answer, shared with the pages.
// No secret ever appears here: the OIDC client secret is reported as set or
// not, and IdP certificates by count and fingerprint.

export const PORTAL_SSO_PROTOCOLS = ["saml", "oidc"] as const;
export type PortalSsoProtocol = (typeof PORTAL_SSO_PROTOCOLS)[number];

export type PortalSsoDomainView = {
	id: string;
	domain: string;
	verified: boolean;
	verifiedAt: string | null;
	/** Where the TXT record goes (the domain itself) and what it must say. */
	txtName: string;
	txtValue: string;
};

export type PortalSsoAdminView = {
	configured: boolean;
	protocol: PortalSsoProtocol;
	enabled: boolean;
	enforced: boolean;
	jitProvisioning: boolean;
	breakGlassUserId: string | null;
	/** Whether the chosen protocol has everything sign-in needs. */
	complete: boolean;
	saml: {
		idpEntityId: string | null;
		idpSsoUrl: string | null;
		certificateCount: number;
		/** SHA-256 fingerprints of the configured signing certificates. */
		certificateFingerprints: string[];
		emailAttribute: string;
		nameAttribute: string;
	};
	oidc: {
		issuer: string | null;
		clientId: string | null;
		clientSecretSet: boolean;
		scopes: string;
	};
	domains: PortalSsoDomainView[];
	/** Null when the portal host is not configured. */
	urls: {
		entityId: string;
		acsUrl: string;
		metadataUrl: string;
		loginUrl: string;
		oidcCallbackUrl: string;
	} | null;
	owners: { id: string; email: string }[];
	updatedAt: string | null;
};

/** What a customer's owner sees on the Team page: status only. */
export type PortalSsoStatusView = {
	configured: boolean;
	protocol: PortalSsoProtocol | null;
	enabled: boolean;
	enforced: boolean;
	jitProvisioning: boolean;
	/** Whether the signed-in owner is the break-glass account. */
	breakGlassSelf: boolean;
	domains: { domain: string; verified: boolean }[];
};

/** Error codes the SSO routes put on the sign-in page (?sso_error=). */
export const PORTAL_SSO_ERRORS = [
	"unavailable",
	"failed",
	"expired",
	"browser",
	"unverified_domain",
	"other_customer",
	"not_provisioned",
	"disabled",
	"suspended",
	"no_email",
] as const;
export type PortalSsoErrorCode = (typeof PORTAL_SSO_ERRORS)[number];
