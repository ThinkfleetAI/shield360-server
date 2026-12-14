import type { Prisma } from "@prisma/client";

// SHIELD: SAML single sign-on and SCIM provisioning — one organisation's
// identity settings.
//
// The deployment-wide OIDC provider (config.ts) reads its settings from the
// environment, because a self-hosted install has one customer. SAML is set per
// organisation, from the organisation's security settings, so the hosted
// service can give each enterprise customer its own identity provider.
//
// The group-to-role mapping here is shared by SAML sign-in and SCIM group
// pushes: the same group gives the same role whichever way it arrives.

const db = async () => (await import("@/lib/prisma")).default;

export type RoleMapping = { group: string; role: string };

export type SsoSettings = {
	samlEnabled: boolean;
	idpMetadataUrl: string | null;
	idpEntityId: string | null;
	idpSsoUrl: string | null;
	/** How many signing certificates the metadata named; the certificates themselves are not sent to the page. */
	idpCertificateCount: number;
	metadataReadAt: string | null;
	emailAttribute: string;
	nameAttribute: string;
	groupsAttribute: string;
	roleMap: RoleMapping[];
	syncRolesOnLogin: boolean;
	allowIdpInitiated: boolean;
	enforceSso: boolean;
	breakGlassUserId: string | null;
};

export const DEFAULT_SSO_SETTINGS: SsoSettings = {
	samlEnabled: false,
	idpMetadataUrl: null,
	idpEntityId: null,
	idpSsoUrl: null,
	idpCertificateCount: 0,
	metadataReadAt: null,
	emailAttribute: "email",
	nameAttribute: "name",
	groupsAttribute: "groups",
	roleMap: [],
	syncRolesOnLogin: true,
	allowIdpInitiated: false,
	enforceSso: false,
	breakGlassUserId: null,
};

const MAX_ATTRIBUTE = 256;
const MAX_MAPPINGS = 100;
const MAX_GROUP = 256;
const ROLE_KEY = /^[a-z0-9][a-z0-9_.-]{0,63}$/i;

/** The ordered mapping a stored JSON value holds; anything malformed maps nobody. */
export function parseRoleMap(raw: unknown): RoleMapping[] {
	if (!Array.isArray(raw)) return [];
	const out: RoleMapping[] = [];
	for (const entry of raw.slice(0, MAX_MAPPINGS)) {
		if (!entry || typeof entry !== "object") continue;
		const { group, role } = entry as Record<string, unknown>;
		if (typeof group !== "string" || typeof role !== "string") continue;
		const g = group.trim();
		const r = role.trim();
		if (!g || g.length > MAX_GROUP || !ROLE_KEY.test(r)) continue;
		out.push({ group: g, role: r });
	}
	return out;
}

/** The mapping as the `{group: role}` object roleKeyForGroups reads, order kept. */
export function roleMapObject(mappings: RoleMapping[]): Record<string, string> {
	const map: Record<string, string> = {};
	for (const { group, role } of mappings) if (!(group in map)) map[group] = role;
	return map;
}

/** Attribute names are compared exactly; a URI-style name is allowed. */
function attributeName(value: unknown, fallback: string): string | null {
	if (value === undefined) return fallback;
	if (typeof value !== "string") return null;
	const trimmed = value.trim();
	if (!trimmed || trimmed.length > MAX_ATTRIBUTE || /[\s<>"']/.test(trimmed)) return null;
	return trimmed;
}

export type SettingsInput = {
	samlEnabled: boolean;
	idpMetadataUrl: string | null;
	/** Pasted metadata, or undefined to keep (or re-read from the URL). */
	idpMetadataXml?: string;
	emailAttribute: string;
	nameAttribute: string;
	groupsAttribute: string;
	roleMap: RoleMapping[];
	syncRolesOnLogin: boolean;
	allowIdpInitiated: boolean;
	enforceSso: boolean;
	breakGlassUserId: string | null;
};

export type ParsedSettings = { ok: true; input: SettingsInput } | { ok: false; field: string };

const MAX_METADATA_BYTES = 512 * 1024;
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Validates what the settings page sent, against what is stored now. */
export function parseSettingsInput(body: unknown, current: SsoSettings): ParsedSettings {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const b = body as Record<string, unknown>;
	const bool = (key: string, fallback: boolean): boolean | null => {
		const v = b[key];
		if (v === undefined) return fallback;
		return typeof v === "boolean" ? v : null;
	};

	const samlEnabled = bool("samlEnabled", current.samlEnabled);
	if (samlEnabled === null) return { ok: false, field: "samlEnabled" };
	const syncRolesOnLogin = bool("syncRolesOnLogin", current.syncRolesOnLogin);
	if (syncRolesOnLogin === null) return { ok: false, field: "syncRolesOnLogin" };
	const allowIdpInitiated = bool("allowIdpInitiated", current.allowIdpInitiated);
	if (allowIdpInitiated === null) return { ok: false, field: "allowIdpInitiated" };
	const enforceSso = bool("enforceSso", current.enforceSso);
	if (enforceSso === null) return { ok: false, field: "enforceSso" };

	let idpMetadataUrl = current.idpMetadataUrl;
	if (b.idpMetadataUrl !== undefined) {
		if (b.idpMetadataUrl === null || b.idpMetadataUrl === "") idpMetadataUrl = null;
		else if (typeof b.idpMetadataUrl !== "string") return { ok: false, field: "idpMetadataUrl" };
		else {
			try {
				const url = new URL(b.idpMetadataUrl.trim());
				if (url.protocol !== "https:" || url.username || url.password) return { ok: false, field: "idpMetadataUrl" };
				idpMetadataUrl = url.toString();
			} catch {
				return { ok: false, field: "idpMetadataUrl" };
			}
		}
	}

	let idpMetadataXml: string | undefined;
	if (b.idpMetadataXml !== undefined && b.idpMetadataXml !== null && b.idpMetadataXml !== "") {
		if (typeof b.idpMetadataXml !== "string" || Buffer.byteLength(b.idpMetadataXml) > MAX_METADATA_BYTES) {
			return { ok: false, field: "idpMetadataXml" };
		}
		idpMetadataXml = b.idpMetadataXml;
	}

	const emailAttribute = attributeName(b.emailAttribute, current.emailAttribute);
	if (!emailAttribute) return { ok: false, field: "emailAttribute" };
	const nameAttribute = attributeName(b.nameAttribute, current.nameAttribute);
	if (!nameAttribute) return { ok: false, field: "nameAttribute" };
	const groupsAttribute = attributeName(b.groupsAttribute, current.groupsAttribute);
	if (!groupsAttribute) return { ok: false, field: "groupsAttribute" };

	let roleMap = current.roleMap;
	if (b.roleMap !== undefined) {
		if (!Array.isArray(b.roleMap) || b.roleMap.length > MAX_MAPPINGS) return { ok: false, field: "roleMap" };
		roleMap = parseRoleMap(b.roleMap);
		if (roleMap.length !== b.roleMap.length) return { ok: false, field: "roleMap" };
	}

	let breakGlassUserId = current.breakGlassUserId;
	if (b.breakGlassUserId !== undefined) {
		if (b.breakGlassUserId === null || b.breakGlassUserId === "") breakGlassUserId = null;
		else if (typeof b.breakGlassUserId !== "string" || !ID.test(b.breakGlassUserId)) return { ok: false, field: "breakGlassUserId" };
		else breakGlassUserId = b.breakGlassUserId;
	}

	return {
		ok: true,
		input: {
			samlEnabled,
			idpMetadataUrl,
			idpMetadataXml,
			emailAttribute,
			nameAttribute,
			groupsAttribute,
			roleMap,
			syncRolesOnLogin,
			allowIdpInitiated,
			enforceSso,
			breakGlassUserId,
		},
	};
}

type Row = Prisma.OrganisationSsoConfigGetPayload<object>;

export function settingsFromRow(row: Row | null): SsoSettings {
	if (!row) return { ...DEFAULT_SSO_SETTINGS };
	return {
		samlEnabled: row.samlEnabled,
		idpMetadataUrl: row.idpMetadataUrl,
		idpEntityId: row.idpEntityId,
		idpSsoUrl: row.idpSsoUrl,
		idpCertificateCount: row.idpCertificates.length,
		metadataReadAt: row.metadataReadAt ? row.metadataReadAt.toISOString() : null,
		emailAttribute: row.emailAttribute,
		nameAttribute: row.nameAttribute,
		groupsAttribute: row.groupsAttribute,
		roleMap: parseRoleMap(row.roleMap),
		syncRolesOnLogin: row.syncRolesOnLogin,
		allowIdpInitiated: row.allowIdpInitiated,
		enforceSso: row.enforceSso,
		breakGlassUserId: row.breakGlassUserId,
	};
}

export async function ssoConfigRow(organisationId: string): Promise<Row | null> {
	const prisma = await db();
	return prisma.organisationSsoConfig.findUnique({ where: { organisationId } });
}

export async function getSsoSettings(organisationId: string): Promise<SsoSettings> {
	return settingsFromRow(await ssoConfigRow(organisationId));
}

/** The settings names that differ, for the audit log (never their values). */
export function changedSettings(before: SsoSettings, after: SsoSettings): string[] {
	const keys = Object.keys(DEFAULT_SSO_SETTINGS) as (keyof SsoSettings)[];
	return keys.filter((key) => JSON.stringify(before[key]) !== JSON.stringify(after[key]));
}

/** The app's public origin. Never the request's Host header, which the caller writes. */
export function publicOrigin(env: Record<string, string | undefined> = process.env): string {
	return (env.NEXTAUTH_URL || "").replace(/\/$/, "");
}

/** What the administrator gives their identity provider for this organisation. */
export function serviceProviderUrls(organisationId: string, origin = publicOrigin()) {
	const base = `${origin}/api/auth/saml/${encodeURIComponent(organisationId)}`;
	return {
		// One entity ID per organisation, so an assertion addressed to one
		// organisation's audience is never accepted by another's.
		entityId: `${base}/metadata`,
		acsUrl: `${base}/acs`,
		loginUrl: `${base}/login`,
		metadataUrl: `${base}/metadata`,
		scimBaseUrl: `${origin}/api/scim/v2`,
	};
}
