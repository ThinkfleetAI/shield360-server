/**
 * @jest-environment node
 */
const findFirst = jest.fn();
const roleFindUnique = jest.fn();

jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		role: { findUnique: (...a: unknown[]) => roleFindUnique(...a) },
		organisationUser: { findFirst: (...a: unknown[]) => findFirst(...a), findUnique: jest.fn() },
		databaseConfig: { findUnique: jest.fn() },
	},
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn() }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));

import { getCurrentUser } from "@/lib/session";
import {
	requireCurrentOrganisationEntitledPermission,
	requireCurrentOrganisationPermission,
	withCurrentOrganisationPermission,
} from "@/lib/rbac/current";
import { useEntitlementProvider } from "@/lib/rbac/entitlements";

const user = getCurrentUser as jest.Mock;

beforeEach(() => {
	jest.clearAllMocks();
	useEntitlementProvider(null);
	user.mockResolvedValue({ id: "u1" });
	findFirst.mockResolvedValue({ organisationId: "org-1", roleId: null, role: "admin" });
	roleFindUnique.mockResolvedValue(null);
});

describe("organization permissions", () => {
	it("allows what the role grants, in either spelling", async () => {
		expect(await requireCurrentOrganisationPermission("dashboard:read")).toBeNull();
		expect(await requireCurrentOrganisationPermission("dashboard.read")).toBeNull();
	});

	it("refuses what it does not", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "r", role: "member" });
		roleFindUnique.mockResolvedValue({ id: "r", key: "viewer", permissions: ["metrics.read"] });
		const denied = await requireCurrentOrganisationPermission("vault:write");
		expect(denied?.status).toBe(403);
	});

	it("wraps a handler and keeps it from running when it refuses", async () => {
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "r", role: "member" });
		roleFindUnique.mockResolvedValue({ id: "r", key: "viewer", permissions: [] });
		const handler = jest.fn(async (_request?: unknown, _context?: unknown) => new Response("ok"));
		const response = await withCurrentOrganisationPermission("vault:read", handler)(new Request("http://x/api/x"), {});
		expect(response.status).toBe(403);
		expect(handler).not.toHaveBeenCalled();
	});
});

describe("permissions that also need the plan", () => {
	it("allows everything when no subscription provider is wired in (self-hosted)", async () => {
		expect(await requireCurrentOrganisationEntitledPermission("feature.alerts", "dashboard.read")).toBeNull();
	});

	it("asks the provider when there is one, and says what is missing", async () => {
		useEntitlementProvider({ includes: async (feature) => feature !== "feature.alerts" });
		expect(await requireCurrentOrganisationEntitledPermission("feature.other", "dashboard.read")).toBeNull();
		const denied = await requireCurrentOrganisationEntitledPermission("feature.alerts", "dashboard.read");
		expect(denied?.status).toBe(402);
		expect(await denied!.json()).toMatchObject({ feature: "feature.alerts", upgrade: true });
	});

	it("checks the permission before the plan, so a refusal never reveals the plan", async () => {
		useEntitlementProvider({ includes: async () => false });
		findFirst.mockResolvedValue({ organisationId: "org-1", roleId: "r", role: "member" });
		roleFindUnique.mockResolvedValue({ id: "r", key: "viewer", permissions: [] });
		const denied = await requireCurrentOrganisationEntitledPermission("feature.alerts", "dashboard.read");
		expect(denied?.status).toBe(403);
	});

	it("lets the work through when the provider cannot answer", async () => {
		useEntitlementProvider({ includes: async () => { throw new Error("base316 unreachable"); } });
		expect(await requireCurrentOrganisationEntitledPermission("feature.alerts", "dashboard.read")).toBeNull();
	});
});
