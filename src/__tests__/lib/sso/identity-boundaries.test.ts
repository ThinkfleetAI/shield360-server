/**
 * @jest-environment node
 *
 * SHIELD: SAML and SCIM — the boundaries around who an identity provider may
 * speak for: metadata parsing, settings validation, SAML admission (verified
 * domains, accounts that live in other organisations, SCIM deactivation),
 * deprovisioning (memberships, API keys, sessions; owner and break-glass
 * protected), enforced SSO with a break-glass account, and session revocation.
 */
const prisma = {
	user: { findUnique: jest.fn(), update: jest.fn() },
	organisation: { findUnique: jest.fn() },
	organisationUser: {
		findUnique: jest.fn(),
		findMany: jest.fn(),
		findFirst: jest.fn(),
		count: jest.fn(),
		create: jest.fn(),
		updateMany: jest.fn(),
		delete: jest.fn(),
		update: jest.fn(),
	},
	organisationInvitedUser: { findUnique: jest.fn(), deleteMany: jest.fn() },
	organisationSsoDomain: { findUnique: jest.fn() },
	scimUser: { findUnique: jest.fn() },
	databaseConfigUser: { deleteMany: jest.fn() },
	role: { findFirst: jest.fn(), findUnique: jest.fn() },
	$transaction: jest.fn(),
};

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: prisma }));
jest.mock("@/lib/rbac/roles", () => ({ defaultRoleFor: jest.fn(async () => "role-member") }));
jest.mock("@/lib/billing/limits", () => ({ checkPlanLimit: jest.fn(async () => null) }));
jest.mock("@/lib/user", () => ({ createFederatedUser: jest.fn(async ({ email }: { email: string }) => ({ id: `new:${email}` })) }));
jest.mock("@/lib/organisation", () => ({
	revokeMemberAPIKeys: jest.fn(async () => 2),
	shareOrganisationDatabaseConfigs: jest.fn(async () => undefined),
}));

import { revokeMemberAPIKeys, shareOrganisationDatabaseConfigs } from "@/lib/organisation";
import { createFederatedUser } from "@/lib/user";
import { normaliseDomain, domainPublishesToken, txtRecordFor } from "@/lib/sso/domains";
import { ssoRequiredFor } from "@/lib/sso/enforcement";
import { deprovisionMember } from "@/lib/sso/membership";
import { admitSamlUser } from "@/lib/sso/saml/admission";
import { parseIdpMetadata } from "@/lib/sso/saml/metadata";
import type { SamlContext } from "@/lib/sso/saml/service";
import { isSessionRevoked } from "@/lib/sso/sessions";
import { DEFAULT_SSO_SETTINGS, parseRoleMap, parseSettingsInput } from "@/lib/sso/settings";

const CTX: SamlContext = {
	organisationId: "org-acme",
	idpEntityId: "https://idp.acme.test",
	idpSsoUrl: "https://idp.acme.test/sso",
	idpCertificates: ["MIIB"],
	allowIdpInitiated: false,
	emailAttribute: "email",
	nameAttribute: "name",
	groupsAttribute: "groups",
	roleMap: {},
	syncRolesOnLogin: true,
};
const identity = (email: string) => ({ email, name: "Ana", groups: [], nameId: email, idpInitiated: false });

beforeEach(() => {
	jest.resetAllMocks();
	(revokeMemberAPIKeys as jest.Mock).mockResolvedValue(2);
	(shareOrganisationDatabaseConfigs as jest.Mock).mockResolvedValue(undefined);
	(createFederatedUser as jest.Mock).mockImplementation(async ({ email }: { email: string }) => ({ id: `new:${email}` }));
	prisma.$transaction.mockImplementation(async (arg: unknown) => (typeof arg === "function" ? (arg as (tx: unknown) => unknown)(prisma) : Promise.all(arg as unknown[])));
	prisma.organisationUser.updateMany.mockResolvedValue({ count: 0 });
	prisma.organisationUser.create.mockResolvedValue({});
	prisma.organisationInvitedUser.deleteMany.mockResolvedValue({ count: 0 });
	prisma.organisation.findUnique.mockResolvedValue({ createdByUserId: "owner-1", memberProvisioning: "manual", ssoConfig: null });
});

describe("IdP metadata", () => {
	const metadata = (body: string) =>
		`<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="https://idp.acme.test"><md:IDPSSODescriptor protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">${body}</md:IDPSSODescriptor></md:EntityDescriptor>`;
	const cert = `<md:KeyDescriptor use="signing"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>MIIC
AbCd==</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>`;
	const sso = `<md:SingleSignOnService Binding="urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect" Location="https://idp.acme.test/sso"/>`;

	it("reads the entity ID, the redirect SSO URL and the signing certificates", () => {
		expect(parseIdpMetadata(metadata(cert + sso))).toEqual({
			entityId: "https://idp.acme.test",
			ssoUrl: "https://idp.acme.test/sso",
			certificates: ["MIICAbCd=="],
		});
	});

	it("refuses a document type declaration (entity expansion)", () => {
		expect(() => parseIdpMetadata(`<!DOCTYPE x [<!ENTITY a "b">]>${metadata(cert + sso)}`)).toThrow("malformed");
	});

	it("refuses metadata without a signing certificate or an HTTPS redirect URL", () => {
		expect(() => parseIdpMetadata(metadata(sso))).toThrow("no_certificate");
		expect(() => parseIdpMetadata(metadata(cert + sso.replace("https://", "http://")))).toThrow("no_sso_url");
		expect(() => parseIdpMetadata(metadata(cert + `<md:KeyDescriptor use="encryption"><ds:KeyInfo><ds:X509Data><ds:X509Certificate>MIIE</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor>` + sso))).not.toThrow();
		expect(() => parseIdpMetadata("<not-metadata/>")).toThrow("no_idp");
		expect(() => parseIdpMetadata("<<<")).toThrow();
	});
});

describe("settings input", () => {
	it("accepts a well-formed change", () => {
		const parsed = parseSettingsInput(
			{ samlEnabled: true, idpMetadataUrl: "https://idp.acme.test/metadata", roleMap: [{ group: "Security", role: "compliance" }] },
			DEFAULT_SSO_SETTINGS
		);
		expect(parsed.ok).toBe(true);
	});

	it.each([
		[{ samlEnabled: "yes" }, "samlEnabled"],
		[{ idpMetadataUrl: "http://idp.acme.test/metadata" }, "idpMetadataUrl"],
		[{ idpMetadataUrl: "https://user:pw@idp.acme.test/metadata" }, "idpMetadataUrl"],
		[{ emailAttribute: "bad name" }, "emailAttribute"],
		[{ roleMap: [{ group: "Security", role: "not a role!" }] }, "roleMap"],
		[{ roleMap: "Security=owner" }, "roleMap"],
		[{ breakGlassUserId: "../../etc" }, "breakGlassUserId"],
		[[], "body"],
	])("refuses %j", (body, field) => {
		expect(parseSettingsInput(body, DEFAULT_SSO_SETTINGS)).toEqual({ ok: false, field });
	});

	it("maps nobody from a malformed stored mapping", () => {
		expect(parseRoleMap({ Security: "owner" })).toEqual([]);
		expect(parseRoleMap([{ group: "", role: "owner" }, { group: "Eng", role: "analyst" }])).toEqual([{ group: "Eng", role: "analyst" }]);
	});
});

describe("domains", () => {
	it("normalizes and refuses what is not a domain", () => {
		expect(normaliseDomain(" Acme.TEST. ")).toBe("acme.test");
		expect(normaliseDomain("localhost")).toBeNull();
		expect(normaliseDomain("-bad.test")).toBeNull();
		expect(normaliseDomain("a@b.test")).toBeNull();
	});

	it("verifies only the exact TXT record", async () => {
		const lookup = jest.fn(async () => [["v=spf1 -all"], [txtRecordFor("tok").slice(0, 10), txtRecordFor("tok").slice(10)]]);
		expect(await domainPublishesToken("acme.test", "tok", lookup)).toBe(true);
		expect(await domainPublishesToken("acme.test", "other", lookup)).toBe(false);
		expect(await domainPublishesToken("acme.test", "tok", async () => { throw new Error("NXDOMAIN"); })).toBe(false);
	});
});

describe("SAML admission", () => {
	const verified = (organisationId: string | null) =>
		prisma.organisationSsoDomain.findUnique.mockResolvedValue(organisationId ? { organisationId, verifiedAt: new Date() } : null);

	it("signs in an existing member on a verified domain", async () => {
		verified("org-acme");
		prisma.user.findUnique.mockResolvedValue({ id: "u1", name: "Ana" });
		prisma.organisationUser.findUnique.mockResolvedValue({ id: "m1" });
		prisma.scimUser.findUnique.mockResolvedValue(null);
		expect(await admitSamlUser(CTX, identity("ana@acme.test"))).toEqual({ admitted: true, userId: "u1", created: false });
	});

	it("refuses an existing member whose email is outside the organization's verified domains", async () => {
		verified(null);
		prisma.user.findUnique.mockResolvedValue({ id: "u1", name: "Ana" });
		prisma.organisationUser.findUnique.mockResolvedValue({ id: "m1" });
		prisma.scimUser.findUnique.mockResolvedValue(null);
		expect(await admitSamlUser(CTX, identity("consultant@gmail.test"))).toEqual({ admitted: false, reason: "unverified_domain" });
		verified("org-other");
		expect(await admitSamlUser(CTX, identity("ana@other.test"))).toEqual({ admitted: false, reason: "unverified_domain" });
		prisma.organisationSsoDomain.findUnique.mockResolvedValue({ organisationId: "org-acme", verifiedAt: null });
		expect(await admitSamlUser(CTX, identity("ana@pending.test"))).toEqual({ admitted: false, reason: "unverified_domain" });
		expect(prisma.organisationUser.updateMany).not.toHaveBeenCalled();
		expect(prisma.organisationUser.create).not.toHaveBeenCalled();
	});

	it("refuses an account that lives in another organization when this one has not verified its domain", async () => {
		verified(null);
		prisma.user.findUnique.mockResolvedValue({ id: "victim", name: "V" });
		prisma.organisationUser.findUnique.mockResolvedValue(null);
		prisma.scimUser.findUnique.mockResolvedValue(null);
		expect(await admitSamlUser(CTX, identity("ceo@victim.test"))).toEqual({ admitted: false, reason: "unverified_domain" });
		expect(prisma.organisationUser.create).not.toHaveBeenCalled();
	});

	it("refuses to create an account for an address on a domain another organization verified", async () => {
		verified("org-other");
		prisma.user.findUnique.mockResolvedValue(null);
		expect(await admitSamlUser(CTX, identity("new@other.test"))).toEqual({ admitted: false, reason: "unverified_domain" });
		expect(createFederatedUser).not.toHaveBeenCalled();
	});

	it("on a verified domain, admits a newcomer only when the organization admits newcomers", async () => {
		verified("org-acme");
		prisma.user.findUnique.mockResolvedValue(null);
		prisma.organisationInvitedUser.findUnique.mockResolvedValue(null);
		expect(await admitSamlUser(CTX, identity("new@acme.test"))).toEqual({ admitted: false, reason: "not_invited" });

		prisma.organisation.findUnique.mockResolvedValue({ createdByUserId: "owner-1", memberProvisioning: "automatic", ssoConfig: null });
		prisma.organisationUser.findUnique.mockResolvedValue(null);
		prisma.organisationUser.findFirst.mockResolvedValue(null);
		expect(await admitSamlUser(CTX, identity("new@acme.test"))).toEqual({ admitted: true, userId: "new:new@acme.test", created: true });
		expect(prisma.organisationUser.create).toHaveBeenCalledWith({
			data: expect.objectContaining({ organisationId: "org-acme", userId: "new:new@acme.test", role: "member" }),
		});
	});

	it("keeps a SCIM-deactivated person out", async () => {
		verified("org-acme");
		prisma.user.findUnique.mockResolvedValue({ id: "u1", name: "Ana" });
		prisma.organisationUser.findUnique.mockResolvedValue(null);
		prisma.scimUser.findUnique.mockResolvedValue({ active: false });
		expect(await admitSamlUser(CTX, identity("ana@acme.test"))).toEqual({ admitted: false, reason: "deactivated" });
	});
});

describe("deprovisioning", () => {
	const member = (role = "member") => {
		prisma.organisationUser.findUnique.mockImplementation(async ({ select }: { select: Record<string, boolean> }) =>
			select.role ? { role } : { id: "m1", isCurrent: true }
		);
	};

	it("removes database links, API keys and the membership together, then ends sessions", async () => {
		member();
		prisma.organisationUser.findFirst.mockResolvedValue(null);
		prisma.organisationUser.count.mockResolvedValue(0);
		prisma.user.findUnique.mockResolvedValue({ email: "ana@acme.test" });
		prisma.organisationSsoDomain.findUnique.mockResolvedValue(null);

		expect(await deprovisionMember("org-acme", "u1")).toEqual({ status: "removed", revokedApiKeys: 2, sessionsRevoked: true });
		expect(prisma.databaseConfigUser.deleteMany).toHaveBeenCalledWith({
			where: { userId: "u1", databaseConfig: { project: { organisationId: "org-acme" } } },
		});
		expect(revokeMemberAPIKeys).toHaveBeenCalledWith(prisma, "org-acme", "u1", null);
		expect(prisma.organisationUser.delete).toHaveBeenCalledWith({ where: { id: "m1" } });
		expect(prisma.user.update).toHaveBeenCalledWith({ where: { id: "u1" }, data: { sessionsRevokedAt: expect.any(Date) } });
	});

	it("does not sign somebody out of their other organizations unless this one owns their domain", async () => {
		member();
		prisma.organisationUser.findFirst.mockResolvedValue({ id: "m2" });
		prisma.organisationUser.count.mockResolvedValue(1);
		prisma.user.findUnique.mockResolvedValue({ email: "consultant@elsewhere.test" });
		prisma.organisationSsoDomain.findUnique.mockResolvedValue(null);
		expect(await deprovisionMember("org-acme", "u1")).toMatchObject({ status: "removed", sessionsRevoked: false });
		expect(prisma.user.update).not.toHaveBeenCalled();
	});

	it("never removes the owner or the break-glass account", async () => {
		expect(await deprovisionMember("org-acme", "owner-1")).toEqual({ status: "protected" });
		prisma.organisation.findUnique.mockResolvedValue({ createdByUserId: "owner-1", ssoConfig: { breakGlassUserId: "bg-1" } });
		expect(await deprovisionMember("org-acme", "bg-1")).toEqual({ status: "protected" });
		member("owner");
		expect(await deprovisionMember("org-acme", "co-owner")).toEqual({ status: "protected" });
		expect(prisma.organisationUser.delete).not.toHaveBeenCalled();
	});
});

describe("enforced SSO", () => {
	const enforcing = (breakGlassUserId: string | null) =>
		prisma.organisationUser.findMany.mockResolvedValue([
			{ organisationId: "org-acme", organisation: { createdByUserId: "owner-1", ssoConfig: { breakGlassUserId } } },
		]);

	it("requires SAML for members, but not for the break-glass account", async () => {
		enforcing(null);
		expect(await ssoRequiredFor("u1")).toEqual({ organisationId: "org-acme" });
		expect(await ssoRequiredFor("owner-1")).toBeNull();
		enforcing("bg-1");
		expect(await ssoRequiredFor("bg-1")).toBeNull();
		expect(await ssoRequiredFor("owner-1")).toEqual({ organisationId: "org-acme" });
	});

	it("only looks at organizations that enforce SSO with SAML on", async () => {
		prisma.organisationUser.findMany.mockResolvedValue([]);
		expect(await ssoRequiredFor("u1")).toBeNull();
		expect(prisma.organisationUser.findMany).toHaveBeenCalledWith(
			expect.objectContaining({
				// SHIELD: managed services — a provider's staff member is held to their own provider's sign-in, not each customer's.
				where: { userId: "u1", role: { not: "provider" }, organisation: { ssoConfig: { is: { enforceSso: true, samlEnabled: true } } } },
			})
		);
	});
});

describe("session revocation", () => {
	it("ends sessions begun before the revocation, and tokens that predate the stamp", () => {
		const revokedAt = new Date("2026-10-14T12:00:00Z");
		expect(isSessionRevoked({ signedInAt: revokedAt.getTime() - 1 }, revokedAt)).toBe(true);
		expect(isSessionRevoked({}, revokedAt)).toBe(true);
		expect(isSessionRevoked({ signedInAt: "later" }, revokedAt)).toBe(true);
		expect(isSessionRevoked({ signedInAt: revokedAt.getTime() + 1 }, revokedAt)).toBe(false);
		expect(isSessionRevoked({}, null)).toBe(false);
	});
});
