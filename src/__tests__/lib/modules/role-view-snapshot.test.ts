/**
 * @jest-environment node
 */

// SHIELD: role views — what the page gate and the sidebar are told. Narrowed
// wherever modules are sold or not, and when the organization's modules
// cannot be read; nobody else changes.

const mockChannel = { value: "hosted" as "hosted" | "self-hosted" | null };
const mockEntitlements = { known: true };
const mockMembership = { value: { organisationId: "org-1", role: "finance" } };

jest.mock("@/lib/modules/entitlements", () => ({
	moduleChannel: () => mockChannel.value,
	entitlementsFor: jest.fn(async () => ({
		known: mockEntitlements.known,
		modules: ["developer", "observability", "finance", "compliance", "security"],
		grants: [{ module: "finance", source: "subscription", seats: null, startsAt: null, endsAt: null }],
		discover: ["security"],
	})),
}));
jest.mock("@/lib/rbac/permissions", () => ({ currentPrincipal: jest.fn() }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u1" })) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: { organisationUser: { findFirst: jest.fn(async () => mockMembership.value) } },
}));
jest.mock("@/lib/demo/config", () => ({ isDemoOrganisationId: () => false }));
jest.mock("@/lib/modules/seats", () => ({ seatWarningsFor: jest.fn(async () => []) }));
jest.mock("@/lib/usage/store", () => ({ usageWarningsFor: jest.fn(async () => []) }));

import { moduleAccessOf } from "@/lib/modules/access";
import { moduleAccessSnapshot, OPEN_MODULE_SNAPSHOT } from "@/lib/modules/snapshot";
import { currentPrincipal } from "@/lib/rbac/permissions";

const asRole = (roleKey: string) => {
	(currentPrincipal as jest.Mock).mockResolvedValue({ roleKey, permissions: new Set() });
	mockMembership.value = { organisationId: "org-1", role: roleKey };
};

beforeEach(() => {
	mockChannel.value = "hosted";
	mockEntitlements.known = true;
});

describe("the module snapshot for a role view", () => {
	it("narrows finance staff, with no upsell and no discovery view", async () => {
		asRole("finance");
		const snapshot = await moduleAccessSnapshot();
		expect(snapshot).toMatchObject({ enforced: true, roleView: "finance", auditor: false, grants: [], discover: [] });
		expect(snapshot.granted).toEqual(["developer", "observability", "finance"]);
		const access = moduleAccessOf(snapshot);
		expect(access.lockedModuleFor("/compliance/controls")).toBe("compliance");
		expect(access.lockedModuleFor("/visibility")).toBe("security");
		expect(access.lockedModuleFor("/costs")).toBeNull();
	});

	it("narrows an Auditor as before", async () => {
		asRole("auditor");
		const snapshot = await moduleAccessSnapshot();
		expect(snapshot).toMatchObject({ enforced: true, roleView: "auditor", auditor: true, granted: ["compliance"] });
	});

	it("narrows where modules are not sold", async () => {
		mockChannel.value = null;
		asRole("finance");
		const snapshot = await moduleAccessSnapshot();
		expect(snapshot).toMatchObject({ enforced: true, channel: null, roleView: "finance" });
		expect(snapshot.granted).toEqual(["developer", "observability", "finance"]);
	});

	it("narrows when the organization's modules cannot be read", async () => {
		mockEntitlements.known = false;
		asRole("finance");
		expect(await moduleAccessSnapshot()).toMatchObject({ enforced: true, channel: "hosted", roleView: "finance" });
	});

	it("leaves everyone else as they were", async () => {
		asRole("admin");
		const snapshot = await moduleAccessSnapshot();
		expect(snapshot).toMatchObject({ enforced: true, roleView: null, auditor: false, discover: ["security"] });
		expect(snapshot.granted).toHaveLength(5);
		mockChannel.value = null;
		expect(await moduleAccessSnapshot()).toBe(OPEN_MODULE_SNAPSHOT);
	});
});
