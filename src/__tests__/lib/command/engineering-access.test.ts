/**
 * @jest-environment node
 *
 * SHIELD: Engineering command center — /command and its reads are
 * Engineering's: an Engineering-only person is let through, a Security-,
 * Finance- or Compliance-only person is refused with a 403 even when the plan
 * holds Observability, and a plan without Observability gets the 402.
 */
const mockPlan = { modules: ["observability", "developer", "security", "finance", "compliance"] as string[] };

jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => true,
	holdsModule: jest.fn(async (_org: string, module: string) => mockPlan.modules.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));

import { refuseMissingModule } from "@/lib/modules/enforcement";
import { moduleForApiPath, moduleForPagePath } from "@/lib/modules/routes";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { WORKSPACES } from "@/lib/workspaces/catalog";
import { hrefInWorkspace, isSharedRoute, workspaceOfRoute } from "@/lib/workspaces/routes";

const READS = ["/api/command/engineering?part=now", "/api/command/engineering?part=code", "/api/command/engineering/logs?level=error"];
const req = (path: string) => new Request(`http://x${path}`);
const as = (...permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) });

beforeEach(() => {
	(currentPrincipal as jest.Mock).mockReset();
	mockPlan.modules = ["observability", "developer", "security", "finance", "compliance"];
});

describe("the Engineering command center's place", () => {
	it("is Engineering's page and home, behind Observability", () => {
		expect(workspaceOfRoute("/command")).toBe("engineering");
		expect(isSharedRoute("/command")).toBe(false);
		expect(moduleForPagePath("/command")).toBe("observability");
		expect(WORKSPACES.engineering.home).toBe("/command");
		for (const path of READS) expect(moduleForApiPath(new URL(`http://x${path}`).pathname)).toBe("observability");
	});

	it("is not linked from another workspace", () => {
		for (const id of ["security", "finance"] as const) expect(hrefInWorkspace(id, "/command")).toBeNull();
		expect(hrefInWorkspace("engineering", "/command")).toBe("/command");
	});
});

describe("its reads", () => {
	it("answer an Engineering-only person", async () => {
		as("workspace.engineering", "command.read", "observability.read");
		for (const path of READS) expect([path, await refuseMissingModule(req(path), "org-1")]).toEqual([path, null]);
	});

	it("refuse a Security-only person with a 403, though the plan holds Observability", async () => {
		as("workspace.security", "command.read", "observability.read");
		for (const path of READS) {
			const refused = await refuseMissingModule(req(path), "org-1");
			expect([path, refused?.status]).toEqual([path, 403]);
			expect((await refused!.json()).workspace).toBe(true);
		}
	});

	it("refuse Finance-only and Compliance-only people too", async () => {
		for (const grant of ["workspace.finance", "workspace.compliance"]) {
			as(grant, "command.read");
			for (const path of READS) expect([grant, path, (await refuseMissingModule(req(path), "org-1"))?.status]).toEqual([grant, path, 403]);
		}
	});

	it("ask for the module on a plan without Observability", async () => {
		mockPlan.modules = ["security"];
		as("command.read", "observability.read");
		for (const path of READS) expect([path, (await refuseMissingModule(req(path), "org-1"))?.status]).toEqual([path, 402]);
	});
});
