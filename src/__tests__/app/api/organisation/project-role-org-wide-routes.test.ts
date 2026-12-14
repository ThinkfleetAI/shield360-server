/**
 * @jest-environment node
 *
 * SHIELD: project roles — a project role that grants more than the
 * organisation role must never reach data or settings of the whole
 * organisation. Each route below is called, as exported, by somebody who is
 * a Viewer in the organisation and an Administrator in their current project.
 */
const principal = jest.fn();
const memberFindFirst = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { organisationUser: { findFirst: (...a: unknown[]) => memberFindFirst(...a) } },
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u1", email: "v@acme.test" })) }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: (...a: unknown[]) => principal(...a),
}));
jest.mock("@/lib/licensing/enforcement", () => ({
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({})),
	writeAuditEvent: jest.fn(async () => undefined),
}));

import { combineGrants } from "@/lib/rbac/permissions";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";

const grants = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;

/** Viewer (or `organisationGrants`) in the organisation, Administrator in the current project. */
function widened(organisationGrants = grants("viewer")) {
	const organisation = { roleKey: "viewer", permissions: organisationGrants };
	return {
		kind: "user",
		userId: "u1",
		organisationId: "org-1",
		roleKey: "viewer",
		projectId: "proj-a",
		projectRoleKey: "admin",
		permissions: new Set(combineGrants(organisation, { permissions: grants("admin") })),
		organisationPermissions: new Set(organisation.permissions),
	};
}

const json = (method: string, body: unknown = {}) =>
	new Request("http://x/api/test", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const get = () => new Request("http://x/api/test");

beforeEach(() => {
	jest.clearAllMocks();
	principal.mockResolvedValue(widened());
	memberFindFirst.mockResolvedValue({ organisationId: "org-1" });
});

describe("a widened project role", () => {
	it("cannot change alerting", async () => {
		const rules = await import("@/app/api/alerting/rules/route");
		const channels = await import("@/app/api/alerting/channels/route");
		expect((await rules.POST(json("POST"))).status).toBe(403);
		expect((await channels.POST(json("POST"))).status).toBe(403);
	});

	it("cannot read alerting the organization role does not allow", async () => {
		principal.mockResolvedValue(widened(["metrics.read"]));
		const rules = await import("@/app/api/alerting/rules/route");
		const channels = await import("@/app/api/alerting/channels/route");
		expect((await rules.GET(get())).status).toBe(403);
		expect((await channels.GET(get())).status).toBe(403);
	});

	it("cannot read or change SIEM exports", async () => {
		const siem = await import("@/app/api/integrations/siem/route");
		expect((await siem.GET(get())).status).toBe(403);
		expect((await siem.POST(json("POST"))).status).toBe(403);
	});

	it("cannot read or change the organization's enforcement policy", async () => {
		const policy = await import("@/app/api/compliance/enforcement-policy/route");
		expect((await policy.PUT(json("PUT", { settings: {} }))).status).toBe(403);
		principal.mockResolvedValue(widened(["metrics.read"]));
		expect((await policy.GET(get())).status).toBe(403);
	});

	it("cannot change the organization's budget time zone", async () => {
		const settings = await import("@/app/api/budgets/settings/route");
		expect((await settings.PATCH(json("PATCH", { timeZone: "UTC" }))).status).toBe(403);
	});

	it("cannot export or erase a person's data across the organization", async () => {
		const personData = await import("@/app/api/visibility/person-data/route");
		const response = await personData.GET(new Request("http://x/api/visibility/person-data?user=ana"));
		expect(response.status).toBe(403);
	});

	it("is still refused organization membership changes", async () => {
		const role = await import("@/app/api/organisation/projects/[projectId]/members/[userId]/role/route");
		const response = await role.PUT(json("PUT", { roleId: null }), { params: Promise.resolve({ projectId: "proj-a", userId: "u2" }) });
		expect(response.status).toBe(403);
	});
});
