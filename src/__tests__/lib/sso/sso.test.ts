/**
 * @jest-environment node
 */
const organisation = { findMany: jest.fn(), findUnique: jest.fn() };
const user = { findUnique: jest.fn() };
const organisationUser = { findFirst: jest.fn(), create: jest.fn(), updateMany: jest.fn() };
const role = { findFirst: jest.fn(), findUnique: jest.fn() };

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { organisation, organisationUser, role, user },
}));
jest.mock("@/lib/rbac/roles", () => ({ defaultRoleFor: jest.fn(async () => "sys-member") }));

import {
	claimedGroups,
	roleKeyForGroups,
	ssoConfigured,
	ssoRoleMap,
	ssoRolesClaim,
	ssoScopes,
} from "@/lib/sso/config";
import { applyMembership, decideAdmission } from "@/lib/sso/provision";

const MAP = '{"Security Team":"compliance","Engineering":"analyst"}';
const SSO_KEYS = [
	"SSO_OIDC_ISSUER",
	"SSO_OIDC_CLIENT_ID",
	"SSO_OIDC_CLIENT_SECRET",
	"SSO_OIDC_ROLE_MAP",
	"SSO_OIDC_ROLES_CLAIM",
	"SSO_OIDC_SCOPES",
	"SSO_OIDC_SYNC_ROLES_ON_LOGIN",
	"BASE316_OIDC_ISSUER",
	"BASE316_OIDC_CLIENT_ID",
	"BASE316_OIDC_CLIENT_SECRET",
];

/** Configures an enterprise provider, and clears anything left from before. */
function configure(extra: Record<string, string> = {}) {
	for (const key of SSO_KEYS) delete process.env[key];
	process.env.SSO_OIDC_ISSUER = "https://login.acme.test/oidc";
	process.env.SSO_OIDC_CLIENT_ID = "client";
	process.env["SSO_OIDC_CLIENT" + "_SECRET"] = "shh";
	process.env.SSO_OIDC_ROLE_MAP = MAP;
	Object.assign(process.env, extra);
}

const original = { ...process.env };

beforeEach(() => {
	jest.clearAllMocks();
	configure();
	organisationUser.create.mockImplementation(async (args: { data: object }) => args.data);
	role.findUnique.mockResolvedValue({ key: "member" });
	user.findUnique.mockResolvedValue(null);
});

afterAll(() => {
	process.env = original;
});

describe("whether a provider is configured", () => {
	it("is configured once an issuer and its credentials are set", () => {
		expect(ssoConfigured()).toBe(true);
	});

	it("is not configured when any part is missing", () => {
		delete process.env.SSO_OIDC_ISSUER;
		expect(ssoConfigured()).toBe(false);
	});

	it("still reads the older Base316 names, so existing deployments keep working", () => {
		for (const key of SSO_KEYS) delete process.env[key];
		process.env.BASE316_OIDC_ISSUER = "https://login.acme.test/oidc";
		process.env.BASE316_OIDC_CLIENT_ID = "client";
		process.env["BASE316_OIDC_CLIENT" + "_SECRET"] = "shh";
		expect(ssoConfigured()).toBe(true);
	});
});

describe("what is asked of the provider", () => {
	it("asks for groups only when a mapping exists to read them with", () => {
		expect(ssoScopes()).toContain("groups");
		delete process.env.SSO_OIDC_ROLE_MAP;
		// Some providers reject a scope they do not know, so an unmapped
		// deployment must not ask for one it would never use.
		expect(ssoScopes()).toBe("openid profile email");
	});

	it("takes the scopes verbatim when they are configured", () => {
		process.env.SSO_OIDC_SCOPES = "openid email roles";
		expect(ssoScopes()).toBe("openid email roles");
	});

	it("maps nobody rather than the wrong person when the mapping cannot be read", () => {
		const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
		process.env.SSO_OIDC_ROLE_MAP = "{not json";
		expect(ssoRoleMap()).toEqual({});
		quiet.mockRestore();
	});

	it("reads the claim the provider was told to use", () => {
		expect(ssoRolesClaim()).toBe("groups");
		process.env.SSO_OIDC_ROLES_CLAIM = "roles";
		expect(ssoRolesClaim()).toBe("roles");
	});
});

describe("reading groups out of a token", () => {
	it("takes them however the provider spelled them", () => {
		expect(claimedGroups({ groups: ["a", "b"] }, "groups")).toEqual(["a", "b"]);
		expect(claimedGroups({ groups: "a b" }, "groups")).toEqual(["a", "b"]);
		expect(claimedGroups({ roles: "a,b" }, "roles")).toEqual(["a", "b"]);
		expect(claimedGroups({}, "groups")).toEqual([]);
		expect(claimedGroups({ groups: [1, "ok"] }, "groups")).toEqual(["ok"]);
	});

	it("uses the first mapping that matches, as an administrator reads it", () => {
		const map = { "Security Team": "compliance", Engineering: "analyst" };
		expect(roleKeyForGroups(["Engineering", "Security Team"], map)).toBe("compliance");
		expect(roleKeyForGroups(["Engineering"], map)).toBe("analyst");
		expect(roleKeyForGroups(["Marketing"], map)).toBeNull();
	});
});

describe("deciding whether somebody may be here at all", () => {
	// This runs before NextAuth writes the user, so nothing it does may
	// depend on a user row existing.
	it("refuses a newcomer when joining is by invitation only", async () => {
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "manual" }]);
		expect(await decideAdmission("new@acme.test")).toEqual({
			admitted: false,
			organisationId: "org-1",
			reason: "invitation_only",
		});
		expect(organisationUser.create).not.toHaveBeenCalled();
	});

	it("admits a newcomer where the organization takes anyone the provider signs in", async () => {
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "automatic" }]);
		expect(await decideAdmission("new@acme.test")).toEqual({
			admitted: true,
			organisationId: "org-1",
		});
	});

	it("admits an existing member whatever the joining setting says", async () => {
		user.findUnique.mockResolvedValue({ id: "u1" });
		organisationUser.findFirst.mockResolvedValue({ organisationId: "org-1" });
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "manual" }]);
		expect(await decideAdmission("member@acme.test")).toEqual({
			admitted: true,
			organisationId: "org-1",
		});
	});

	it("matches a membership however the provider cased the address", async () => {
		user.findUnique.mockResolvedValue({ id: "u1" });
		organisationUser.findFirst.mockResolvedValue({ organisationId: "org-1" });
		await decideAdmission("  Member@Acme.test ");
		expect(user.findUnique).toHaveBeenCalledWith(
			expect.objectContaining({ where: { email: "member@acme.test" } })
		);
	});

	it("will not guess which organization somebody belongs to when there are several", async () => {
		organisation.findMany.mockResolvedValue([{ id: "org-1" }, { id: "org-2" }]);
		expect(await decideAdmission("new@acme.test")).toEqual({
			admitted: false,
			reason: "no_organisation",
		});
	});

	it("refuses a token carrying no email, which nobody could have invited", async () => {
		expect(await decideAdmission(undefined)).toEqual({
			admitted: false,
			reason: "no_organisation",
		});
		expect(organisation.findMany).not.toHaveBeenCalled();
	});
});

describe("giving an admitted person their role", () => {
	it("makes a newcomer a member with the role their group maps to", async () => {
		organisationUser.findFirst.mockResolvedValue(null);
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "automatic" }]);
		role.findFirst.mockResolvedValue({ id: "role-compliance", key: "compliance" });
		expect(await applyMembership("u1", { groups: ["Security Team"] })).toMatchObject({
			organisationId: "org-1",
			roleKey: "compliance",
		});
		expect(organisationUser.create).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ roleId: "role-compliance" }) })
		);
	});

	it("gives the organization's default role to somebody no group maps", async () => {
		organisationUser.findFirst.mockResolvedValue(null);
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "automatic" }]);
		await applyMembership("u1", { groups: ["Marketing"] });
		expect(role.findFirst).not.toHaveBeenCalled();
		expect(organisationUser.create).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ roleId: "sys-member" }) })
		);
	});

	// SHIELD: auditor access — the Auditor role carries an environment and an
	// expiry that only an auditor invitation sets; a group mapping never gives it.
	it("never gives the system Auditor role from a group mapping", async () => {
		const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
		configure({ SSO_OIDC_ROLE_MAP: '{"External Auditors":"auditor"}' });
		organisationUser.findFirst.mockResolvedValue(null);
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "automatic" }]);
		role.findFirst.mockResolvedValue({ id: "sys-auditor", key: "auditor", isSystem: true });
		await applyMembership("u1", { groups: ["External Auditors"] });
		expect(organisationUser.create).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ roleId: "sys-member", role: "member" }) })
		);
		quiet.mockRestore();
	});

	it("falls back to the default when the mapping names a role that is gone", async () => {
		const quiet = jest.spyOn(console, "error").mockImplementation(() => undefined);
		organisationUser.findFirst.mockResolvedValue(null);
		organisation.findMany.mockResolvedValue([{ id: "org-1", memberProvisioning: "automatic" }]);
		role.findFirst.mockResolvedValue(null);
		await applyMembership("u1", { groups: ["Security Team"] });
		// Not "whatever role happened to be first".
		expect(organisationUser.create).toHaveBeenCalledWith(
			expect.objectContaining({ data: expect.objectContaining({ roleId: "sys-member" }) })
		);
		quiet.mockRestore();
	});

	it("re-applies the mapping for an existing member when set to follow the provider", async () => {
		organisationUser.findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "old-role" });
		organisation.findUnique.mockResolvedValue({ id: "org-1", memberProvisioning: "manual" });
		role.findFirst.mockResolvedValue({ id: "role-analyst", key: "analyst" });
		await applyMembership("u1", { groups: ["Engineering"] });
		expect(organisationUser.updateMany).toHaveBeenCalledWith(
			expect.objectContaining({ data: { roleId: "role-analyst" } })
		);
	});

	it("leaves a member's role alone when the deployment does not follow the provider", async () => {
		process.env.SSO_OIDC_SYNC_ROLES_ON_LOGIN = "false";
		organisationUser.findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "old-role" });
		organisation.findUnique.mockResolvedValue({ id: "org-1", memberProvisioning: "manual" });
		role.findFirst.mockResolvedValue({ id: "role-analyst", key: "analyst" });
		await applyMembership("u1", { groups: ["Engineering"] });
		expect(organisationUser.updateMany).not.toHaveBeenCalled();
	});

	it("does nothing when the organization vanished mid-sign-in", async () => {
		organisationUser.findFirst.mockResolvedValue(null);
		organisation.findMany.mockResolvedValue([]);
		expect(await applyMembership("u1", {})).toEqual({});
		expect(organisationUser.create).not.toHaveBeenCalled();
	});
});
