import { createHash, X509Certificate } from "crypto";
import type { PortalSsoConfig, PortalSsoDomain } from "@prisma/client";
import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { domainPublishesToken, newVerificationToken, normaliseDomain, txtRecordFor, type TxtLookup } from "@/lib/sso/domains";
import { encryptValue } from "@/utils/crypto";
import { portalSsoUrls } from "@/lib/portal/sso/urls";
import { PORTAL_SSO_PROTOCOLS, type PortalSsoAdminView, type PortalSsoDomainView, type PortalSsoProtocol, type PortalSsoStatusView } from "@/lib/portal/sso/types";

// SHIELD: customer portal SSO — one customer's settings, set by a platform
// administrator (Settings → Super admin → Portal customers → SSO).
//
// - Enabling needs everything the chosen protocol needs to sign anyone in.
// - Enforcing needs SSO enabled and at least one verified domain: otherwise
//   nobody but the break-glass owner could get in.
// - The OIDC client secret is encrypted (enc:v1) before it is stored and is
//   never returned: views say only whether one is set. An empty secret in an
//   update keeps the one stored.
// - Domains reuse the SaaS's DNS TXT verification (lib/sso/domains.ts). A
//   domain belongs to one portal customer at most.

export type SsoConfigRow = PortalSsoConfig;

const MAX_URL = 2048;
const MAX_ENTITY = 1024;
const MAX_ATTRIBUTE = 256;
const MAX_CLIENT_ID = 512;
const MAX_SECRET = 2048;
const MAX_CERTIFICATES = 5;
const SCOPE = /^[\x21\x23-\x5B\x5D-\x7E]{1,64}$/;

export function samlComplete(row: Pick<SsoConfigRow, "samlIdpEntityId" | "samlIdpSsoUrl" | "samlIdpCertificates">): boolean {
	return Boolean(row.samlIdpEntityId && row.samlIdpSsoUrl && row.samlIdpCertificates.length);
}

export function oidcComplete(row: Pick<SsoConfigRow, "oidcIssuer" | "oidcClientId" | "oidcClientSecret">): boolean {
	return Boolean(row.oidcIssuer && row.oidcClientId && row.oidcClientSecret);
}

export function configComplete(row: SsoConfigRow): boolean {
	return row.protocol === "oidc" ? oidcComplete(row) : row.protocol === "saml" ? samlComplete(row) : false;
}

/** The customer's SSO settings when SSO is on and complete, else null. */
export async function activeSsoConfig(customerId: string): Promise<SsoConfigRow | null> {
	const row = await prisma.portalSsoConfig.findUnique({ where: { customerId } });
	return row && row.enabled && configComplete(row) ? row : null;
}

/** The customer whose verified domain this is, or null. */
export async function customerForVerifiedDomain(domain: string | null): Promise<string | null> {
	if (!domain) return null;
	const row = await prisma.portalSsoDomain.findUnique({ where: { domain } });
	return row?.verifiedAt ? row.customerId : null;
}

// ------------------------------------------------------------------ views

export function certificateFingerprint(base64Der: string): string {
	return createHash("sha256").update(Buffer.from(base64Der, "base64")).digest("hex").toUpperCase().replace(/(..)(?!$)/g, "$1:");
}

function domainView(row: PortalSsoDomain): PortalSsoDomainView {
	return {
		id: row.id,
		domain: row.domain,
		verified: Boolean(row.verifiedAt),
		verifiedAt: row.verifiedAt ? row.verifiedAt.toISOString() : null,
		txtName: row.domain,
		txtValue: txtRecordFor(row.verificationToken),
	};
}

export async function adminSsoView(customerId: string): Promise<PortalSsoAdminView> {
	const [row, domains, owners] = await Promise.all([
		prisma.portalSsoConfig.findUnique({ where: { customerId } }),
		prisma.portalSsoDomain.findMany({ where: { customerId }, orderBy: { createdAt: "asc" } }),
		prisma.portalUser.findMany({ where: { customerId, role: "owner", status: "active" }, orderBy: { createdAt: "asc" } }),
	]);
	return {
		configured: Boolean(row),
		protocol: (row?.protocol as PortalSsoProtocol) || "saml",
		enabled: row?.enabled ?? false,
		enforced: row?.enforced ?? false,
		jitProvisioning: row?.jitProvisioning ?? false,
		breakGlassUserId: row?.breakGlassUserId ?? null,
		complete: row ? configComplete(row) : false,
		saml: {
			idpEntityId: row?.samlIdpEntityId ?? null,
			idpSsoUrl: row?.samlIdpSsoUrl ?? null,
			certificateCount: row?.samlIdpCertificates.length ?? 0,
			certificateFingerprints: (row?.samlIdpCertificates ?? []).map(certificateFingerprint),
			emailAttribute: row?.samlEmailAttribute ?? "email",
			nameAttribute: row?.samlNameAttribute ?? "name",
		},
		oidc: {
			issuer: row?.oidcIssuer ?? null,
			clientId: row?.oidcClientId ?? null,
			clientSecretSet: Boolean(row?.oidcClientSecret),
			scopes: row?.oidcScopes ?? "openid email profile",
		},
		domains: domains.map(domainView),
		urls: portalSsoUrls(customerId),
		owners: owners.map((owner) => ({ id: owner.id, email: owner.email })),
		updatedAt: row ? row.updatedAt.toISOString() : null,
	};
}

export async function ownerSsoStatus(customerId: string, userId: string): Promise<PortalSsoStatusView> {
	const [row, domains] = await Promise.all([
		prisma.portalSsoConfig.findUnique({ where: { customerId } }),
		prisma.portalSsoDomain.findMany({ where: { customerId }, orderBy: { createdAt: "asc" } }),
	]);
	return {
		configured: Boolean(row),
		protocol: row ? (row.protocol as PortalSsoProtocol) : null,
		enabled: Boolean(row?.enabled && configComplete(row)),
		enforced: Boolean(row?.enabled && row.enforced && configComplete(row)),
		jitProvisioning: row?.jitProvisioning ?? false,
		breakGlassSelf: Boolean(row?.breakGlassUserId && row.breakGlassUserId === userId),
		domains: domains.map((d) => ({ domain: d.domain, verified: Boolean(d.verifiedAt) })),
	};
}

// ------------------------------------------------------------------ input

export type SsoInput = {
	protocol?: PortalSsoProtocol;
	enabled?: boolean;
	enforced?: boolean;
	jitProvisioning?: boolean;
	breakGlassUserId?: string | null;
	samlIdpEntityId?: string | null;
	samlIdpSsoUrl?: string | null;
	samlIdpCertificates?: string[];
	samlEmailAttribute?: string;
	samlNameAttribute?: string;
	/** IdP metadata to read entity ID, SSO URL and certificates from. */
	samlMetadataXml?: string;
	samlMetadataUrl?: string;
	oidcIssuer?: string | null;
	oidcClientId?: string | null;
	/** Plain text here; encrypted before it is stored. */
	oidcClientSecret?: string;
	oidcScopes?: string;
};

type Parsed = [string, null] | [null, SsoInput];

const invalid = (field: string): Parsed => [getMessage().PORTAL_SSO_INVALID(field), null];

/** An https URL, or null. No credentials, no fragment. */
export function httpsUrl(value: unknown, max = MAX_URL): string | null {
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > max) return null;
	try {
		const url = new URL(trimmed);
		if (url.protocol !== "https:" || url.username || url.password || url.hash) return null;
		return trimmed;
	} catch {
		return null;
	}
}

/** The armour lines around a PEM certificate. */
const PEM_ARMOUR = new RegExp("-{5}(BEGIN|END) CERTIFICATE-{5}", "g");

/** A certificate as base64 DER, from PEM or bare base64; null when it is not a certificate. */
export function normaliseCertificate(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const body = value.replace(PEM_ARMOUR, "").replace(/\s+/g, "");
	if (!body || body.length > 16_384 || !/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return null;
	try {
		new X509Certificate(Buffer.from(body, "base64"));
		return body;
	} catch {
		return null;
	}
}

const optionalText = (value: unknown, max: number): string | null | undefined => {
	if (value === undefined) return undefined;
	if (value === null || value === "") return null;
	if (typeof value !== "string") return undefined;
	const trimmed = value.trim();
	return trimmed && trimmed.length <= max && !/[\u0000-\u001f]/.test(trimmed) ? trimmed : undefined;
};

const isBool = (value: unknown): value is boolean => typeof value === "boolean";

export function parseSsoInput(body: Record<string, unknown>): Parsed {
	const out: SsoInput = {};
	if (body.protocol !== undefined) {
		if (!(PORTAL_SSO_PROTOCOLS as readonly unknown[]).includes(body.protocol)) return invalid("protocol");
		out.protocol = body.protocol as PortalSsoProtocol;
	}
	for (const key of ["enabled", "enforced", "jitProvisioning"] as const) {
		if (body[key] === undefined) continue;
		if (!isBool(body[key])) return invalid(key);
		out[key] = body[key] as boolean;
	}
	if (body.breakGlassUserId !== undefined) {
		if (body.breakGlassUserId === null || body.breakGlassUserId === "") out.breakGlassUserId = null;
		else if (typeof body.breakGlassUserId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(body.breakGlassUserId)) out.breakGlassUserId = body.breakGlassUserId;
		else return invalid("breakGlassUserId");
	}

	if (body.saml !== undefined) {
		if (!body.saml || typeof body.saml !== "object" || Array.isArray(body.saml)) return invalid("saml");
		const saml = body.saml as Record<string, unknown>;
		if (saml.metadataXml !== undefined && saml.metadataXml !== "") {
			if (typeof saml.metadataXml !== "string" || saml.metadataXml.length > 512 * 1024) return invalid("metadataXml");
			out.samlMetadataXml = saml.metadataXml;
		}
		if (saml.metadataUrl !== undefined && saml.metadataUrl !== "") {
			const url = httpsUrl(saml.metadataUrl);
			if (!url) return invalid("metadataUrl");
			out.samlMetadataUrl = url;
		}
		if (saml.idpEntityId !== undefined) {
			const entity = optionalText(saml.idpEntityId, MAX_ENTITY);
			if (entity === undefined) return invalid("idpEntityId");
			out.samlIdpEntityId = entity;
		}
		if (saml.idpSsoUrl !== undefined) {
			if (saml.idpSsoUrl === null || saml.idpSsoUrl === "") out.samlIdpSsoUrl = null;
			else {
				const url = httpsUrl(saml.idpSsoUrl);
				if (!url) return invalid("idpSsoUrl");
				out.samlIdpSsoUrl = url;
			}
		}
		if (saml.certificates !== undefined) {
			if (!Array.isArray(saml.certificates) || saml.certificates.length > MAX_CERTIFICATES) return invalid("certificates");
			const certificates: string[] = [];
			for (const raw of saml.certificates) {
				const cert = normaliseCertificate(raw);
				if (!cert) return invalid("certificates");
				if (!certificates.includes(cert)) certificates.push(cert);
			}
			out.samlIdpCertificates = certificates;
		}
		for (const [key, field] of [
			["emailAttribute", "samlEmailAttribute"],
			["nameAttribute", "samlNameAttribute"],
		] as const) {
			if (saml[key] === undefined) continue;
			const value = optionalText(saml[key], MAX_ATTRIBUTE);
			if (!value) return invalid(key);
			out[field] = value;
		}
	}

	if (body.oidc !== undefined) {
		if (!body.oidc || typeof body.oidc !== "object" || Array.isArray(body.oidc)) return invalid("oidc");
		const oidc = body.oidc as Record<string, unknown>;
		if (oidc.issuer !== undefined) {
			if (oidc.issuer === null || oidc.issuer === "") out.oidcIssuer = null;
			else {
				const issuer = httpsUrl(oidc.issuer, 512);
				if (!issuer || new URL(issuer).search) return invalid("issuer");
				out.oidcIssuer = issuer;
			}
		}
		if (oidc.clientId !== undefined) {
			const clientId = optionalText(oidc.clientId, MAX_CLIENT_ID);
			if (clientId === undefined) return invalid("clientId");
			out.oidcClientId = clientId;
		}
		if (oidc.clientSecret !== undefined && oidc.clientSecret !== "") {
			if (typeof oidc.clientSecret !== "string" || oidc.clientSecret.length > MAX_SECRET || /[\u0000-\u001f]/.test(oidc.clientSecret)) return invalid("clientSecret");
			out.oidcClientSecret = oidc.clientSecret;
		}
		if (oidc.scopes !== undefined) {
			if (typeof oidc.scopes !== "string") return invalid("scopes");
			const scopes = oidc.scopes.trim().split(/\s+/).filter(Boolean);
			if (!scopes.includes("openid") || scopes.length > 20 || !scopes.every((s) => SCOPE.test(s))) return invalid("scopes");
			out.oidcScopes = Array.from(new Set(scopes)).join(" ");
		}
	}
	return [null, out];
}

export type SaveResult = { ok: true } | { ok: false; error: string; status: number };

/**
 * Applies an update. Metadata (pasted or fetched) is read first and fills in
 * entity ID, SSO URL and certificates. The finished settings must be
 * consistent: enabled only when complete, enforced only when enabled with a
 * verified domain, the break-glass account an active owner of this customer.
 */
export async function saveSsoConfig(customerId: string, input: SsoInput, actorUserId: string, fetchMetadata?: (url: string) => Promise<string>): Promise<SaveResult> {
	const m = getMessage();
	const data: SsoInput = { ...input };
	if (data.samlMetadataUrl || data.samlMetadataXml) {
		const { MetadataError, fetchIdpMetadata, parseIdpMetadata } = await import("@/lib/sso/saml/metadata");
		try {
			const xml = data.samlMetadataXml ?? (await (fetchMetadata ?? fetchIdpMetadata)(data.samlMetadataUrl as string));
			const metadata = parseIdpMetadata(xml);
			data.samlIdpEntityId = metadata.entityId;
			data.samlIdpSsoUrl = metadata.ssoUrl;
			data.samlIdpCertificates = metadata.certificates;
		} catch (error) {
			return { ok: false, status: 400, error: error instanceof MetadataError ? m.SSO_METADATA_INVALID(error.reason) : m.PORTAL_SSO_METADATA_FETCH_FAILED };
		}
	}
	delete data.samlMetadataUrl;
	delete data.samlMetadataXml;

	const existing = await prisma.portalSsoConfig.findUnique({ where: { customerId } });
	const { oidcClientSecret, ...plain } = data;
	const merged = {
		protocol: "saml",
		enabled: false,
		enforced: false,
		jitProvisioning: false,
		breakGlassUserId: null,
		samlIdpEntityId: null,
		samlIdpSsoUrl: null,
		samlIdpCertificates: [] as string[],
		samlEmailAttribute: "email",
		samlNameAttribute: "name",
		oidcIssuer: null,
		oidcClientId: null,
		oidcClientSecret: null,
		oidcScopes: "openid email profile",
		...(existing || {}),
		...plain,
		...(oidcClientSecret ? { oidcClientSecret: "set" } : {}),
	} as SsoConfigRow;

	if (merged.enabled && !configComplete(merged)) return { ok: false, status: 400, error: m.PORTAL_SSO_INCOMPLETE };
	if (merged.enforced) {
		if (!merged.enabled) return { ok: false, status: 400, error: m.PORTAL_SSO_ENFORCE_NEEDS_ENABLED };
		const verified = await prisma.portalSsoDomain.count({ where: { customerId, verifiedAt: { not: null } } });
		if (!verified) return { ok: false, status: 400, error: m.PORTAL_SSO_ENFORCE_NEEDS_DOMAIN };
	}
	if (merged.breakGlassUserId) {
		const owner = await prisma.portalUser.findFirst({ where: { id: merged.breakGlassUserId, customerId, role: "owner", status: "active" } });
		if (!owner) return { ok: false, status: 400, error: m.PORTAL_SSO_INVALID("breakGlassUserId") };
	}

	const write = {
		...plain,
		...(oidcClientSecret ? { oidcClientSecret: encryptValue(oidcClientSecret) } : {}),
		updatedByUserId: actorUserId,
	};
	if (existing) await prisma.portalSsoConfig.update({ where: { customerId }, data: write });
	else await prisma.portalSsoConfig.create({ data: { customerId, ...write } });
	return { ok: true };
}

// ------------------------------------------------------------------ domains

export type DomainResult = { ok: true; domain: PortalSsoDomainView } | { ok: false; error: string; status: number };

export async function addSsoDomain(customerId: string, raw: unknown, actorUserId: string): Promise<DomainResult> {
	const m = getMessage();
	const domain = normaliseDomain(raw);
	if (!domain) return { ok: false, status: 400, error: m.PORTAL_SSO_INVALID("domain") };
	const taken = await prisma.portalSsoDomain.findUnique({ where: { domain } });
	if (taken) return { ok: false, status: 409, error: m.PORTAL_SSO_DOMAIN_TAKEN };
	try {
		const row = await prisma.portalSsoDomain.create({ data: { customerId, domain, verificationToken: newVerificationToken(), createdByUserId: actorUserId } });
		return { ok: true, domain: domainView(row) };
	} catch {
		return { ok: false, status: 409, error: m.PORTAL_SSO_DOMAIN_TAKEN };
	}
}

/** Checks DNS for the domain's TXT record and marks it verified when it is there. */
export async function verifySsoDomain(customerId: string, domainId: string, lookup?: TxtLookup): Promise<DomainResult> {
	const m = getMessage();
	const row = await prisma.portalSsoDomain.findFirst({ where: { id: domainId, customerId } });
	if (!row) return { ok: false, status: 404, error: m.PORTAL_NOT_FOUND };
	if (row.verifiedAt) return { ok: true, domain: domainView(row) };
	if (!(await domainPublishesToken(row.domain, row.verificationToken, lookup))) return { ok: false, status: 409, error: m.PORTAL_SSO_DOMAIN_NOT_FOUND_IN_DNS(txtRecordFor(row.verificationToken)) };
	const updated = await prisma.portalSsoDomain.update({ where: { id: row.id }, data: { verifiedAt: new Date() } });
	return { ok: true, domain: domainView(updated) };
}

export async function removeSsoDomain(customerId: string, domainId: string): Promise<{ ok: true } | { ok: false; error: string; status: number }> {
	const m = getMessage();
	const row = await prisma.portalSsoDomain.findFirst({ where: { id: domainId, customerId } });
	if (!row) return { ok: false, status: 404, error: m.PORTAL_NOT_FOUND };
	if (row.verifiedAt) {
		const config = await prisma.portalSsoConfig.findUnique({ where: { customerId } });
		const verified = await prisma.portalSsoDomain.count({ where: { customerId, verifiedAt: { not: null } } });
		if (config?.enforced && verified <= 1) return { ok: false, status: 409, error: m.PORTAL_SSO_LAST_DOMAIN };
	}
	await prisma.portalSsoDomain.deleteMany({ where: { id: row.id, customerId } });
	return { ok: true };
}
