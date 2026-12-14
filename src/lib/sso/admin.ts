import type { Prisma } from "@prisma/client";
import getMessage from "@/constants/messages";
import { allowsOrganisationWide, currentPrincipal, type Principal } from "@/lib/rbac/permissions";
import { fetchIdpMetadata, MetadataError, parseIdpMetadata } from "@/lib/sso/saml/metadata";
import { getSsoSettings, serviceProviderUrls, ssoConfigRow, settingsFromRow, type SettingsInput, type SsoSettings } from "@/lib/sso/settings";

// SHIELD: SAML and SCIM — the organisation security settings routes' shared
// pieces. Managing sign-in and provisioning decides who can join the
// organisation and with which role, so it takes the permission that manages
// members; the routes check it on the server (withRouteAccess) and again here
// against the organisation role alone.

const db = async () => (await import("@/lib/prisma")).default;

export const MANAGE_IDENTITY = "organisation.members";
export const NO_STORE = { "Cache-Control": "no-store" };

export type AdminCaller = { principal: Principal; organisationId: string; userId: string; canEdit: boolean };

export async function identityCaller(request: Request, write: boolean): Promise<{ caller: AdminCaller } | { denied: Response }> {
	const m = getMessage();
	const principal = await currentPrincipal(request);
	if (!principal) return { denied: Response.json({ err: m.UNAUTHORIZED_USER }, { status: 401 }) };
	if (!principal.organisationId) return { denied: Response.json({ err: m.SSO_NO_ORGANISATION }, { status: 403 }) };
	// Only a person signed in to the app; an API key never changes how people sign in.
	if (principal.kind !== "user") return { denied: Response.json({ err: m.SSO_USER_ONLY }, { status: 403 }) };
	const canEdit = allowsOrganisationWide(principal, MANAGE_IDENTITY);
	if (write && !canEdit) return { denied: Response.json({ err: m.SSO_NOT_ALLOWED }, { status: 403 }) };
	return { caller: { principal, organisationId: principal.organisationId, userId: principal.userId, canEdit } };
}

export type SsoView = {
	settings: SsoSettings;
	serviceProvider: ReturnType<typeof serviceProviderUrls>;
	domains: { id: string; domain: string; verified: boolean; txtName: string; txtValue: string; createdAt: string }[];
	members: { userId: string; email: string; name: string | null }[];
	ownerUserId: string;
	scim: { tokens: Awaited<ReturnType<typeof import("@/lib/scim/tokens").listScimTokens>>; users: number; groups: number };
	canEdit: boolean;
};

export async function ssoView(caller: AdminCaller): Promise<SsoView> {
	const prisma = await db();
	const { organisationId } = caller;
	const { txtRecordFor } = await import("@/lib/sso/domains");
	const { listScimTokens } = await import("@/lib/scim/tokens");
	const [settings, domains, organisation, members, tokens, users, groups] = await Promise.all([
		getSsoSettings(organisationId),
		prisma.organisationSsoDomain.findMany({ where: { organisationId }, orderBy: { createdAt: "asc" } }),
		prisma.organisation.findUnique({ where: { id: organisationId }, select: { createdByUserId: true } }),
		prisma.organisationUser.findMany({
			where: { organisationId, role: { in: ["owner", "admin"] } },
			select: { user: { select: { id: true, email: true, name: true } } },
			take: 200,
		}),
		listScimTokens(organisationId),
		prisma.scimUser.count({ where: { organisationId } }),
		prisma.scimGroup.count({ where: { organisationId } }),
	]);
	return {
		settings,
		serviceProvider: serviceProviderUrls(organisationId),
		domains: domains.map((d) => ({
			id: d.id,
			domain: d.domain,
			verified: !!d.verifiedAt,
			txtName: d.domain,
			txtValue: txtRecordFor(d.verificationToken),
			createdAt: d.createdAt.toISOString(),
		})),
		members: members.map((mm) => ({ userId: mm.user.id, email: mm.user.email, name: mm.user.name })),
		ownerUserId: organisation?.createdByUserId || "",
		scim: { tokens, users, groups },
		canEdit: caller.canEdit,
	};
}

export type SaveResult = { ok: true; before: SsoSettings; after: SsoSettings } | { ok: false; status: number; err: string };

/** Reads the metadata (pasted, or from the URL when it is new or nothing is stored yet) and saves. */
export async function saveSsoSettings(caller: AdminCaller, input: SettingsInput, fetchImpl?: typeof fetch): Promise<SaveResult> {
	const m = getMessage();
	const prisma = await db();
	const { organisationId } = caller;
	const row = await ssoConfigRow(organisationId);
	const before = settingsFromRow(row);

	let metadata: { xml: string; entityId: string; ssoUrl: string; certificates: string[] } | null = null;
	const urlChanged = input.idpMetadataUrl && input.idpMetadataUrl !== row?.idpMetadataUrl;
	const needsMetadata = input.samlEnabled && !row?.idpCertificates.length;
	try {
		if (input.idpMetadataXml) {
			metadata = { xml: input.idpMetadataXml, ...parseIdpMetadata(input.idpMetadataXml) };
		} else if (input.idpMetadataUrl && (urlChanged || needsMetadata)) {
			const xml = await fetchIdpMetadata(input.idpMetadataUrl, fetchImpl);
			metadata = { xml, ...parseIdpMetadata(xml) };
		}
	} catch (error) {
		const reason = error instanceof MetadataError ? error.reason : "unreachable";
		return { ok: false, status: 400, err: m.SSO_METADATA_INVALID(reason) };
	}
	const hasMetadata = !!metadata || !!row?.idpCertificates.length;
	if (input.samlEnabled && !hasMetadata) return { ok: false, status: 400, err: m.SSO_METADATA_REQUIRED };
	if (input.enforceSso && !input.samlEnabled) return { ok: false, status: 400, err: m.SSO_ENFORCE_NEEDS_SAML };

	if (input.breakGlassUserId) {
		const member = await prisma.organisationUser.findUnique({
			where: { organisationId_userId: { organisationId, userId: input.breakGlassUserId } },
			select: { role: true },
		});
		if (!member || !["owner", "admin"].includes(member.role)) return { ok: false, status: 400, err: m.SSO_BREAK_GLASS_INVALID };
	}

	const data: Prisma.OrganisationSsoConfigUncheckedCreateInput = {
		organisationId,
		samlEnabled: input.samlEnabled,
		idpMetadataUrl: input.idpMetadataUrl,
		emailAttribute: input.emailAttribute,
		nameAttribute: input.nameAttribute,
		groupsAttribute: input.groupsAttribute,
		roleMap: input.roleMap as unknown as Prisma.InputJsonValue,
		syncRolesOnLogin: input.syncRolesOnLogin,
		allowIdpInitiated: input.allowIdpInitiated,
		enforceSso: input.enforceSso,
		breakGlassUserId: input.breakGlassUserId,
		updatedByUserId: caller.userId,
		...(metadata
			? {
					idpMetadataXml: metadata.xml,
					idpEntityId: metadata.entityId,
					idpSsoUrl: metadata.ssoUrl,
					idpCertificates: metadata.certificates,
					metadataReadAt: new Date(),
				}
			: {}),
	};
	const { organisationId: _id, ...update } = data;
	const saved = await prisma.organisationSsoConfig.upsert({ where: { organisationId }, create: data, update });
	return { ok: true, before, after: settingsFromRow(saved) };
}
