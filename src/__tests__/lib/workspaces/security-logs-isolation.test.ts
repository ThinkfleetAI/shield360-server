/**
 * @jest-environment node
 *
 * SHIELD: workspace isolation — Security reads logs and traces at its own pages
 * (/security/logs, /security/traces), which render the shared explorers. The
 * server must answer those pages' reads for a Security-only person, and must
 * refuse an Engineering-only person every Security API with a 403.
 */
const mockPlan = { modules: ["security"] as string[] };

jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => true,
	holdsModule: jest.fn(async (_org: string, module: string) => mockPlan.modules.includes(module)),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));

import { moduleAccessOf } from "@/lib/modules/access";
import { refuseMissingModule } from "@/lib/modules/enforcement";
import { LOGS_EITHER_API_ROUTES, moduleForPagePath } from "@/lib/modules/routes";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { SECURITY_LOGS_PATH, SECURITY_TRACES_PATH } from "@/lib/platform/logs/links";
import { workspaceOfRoute } from "@/lib/workspaces/routes";

const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
const as = (...permissions: string[]) =>
	(currentPrincipal as jest.Mock).mockResolvedValue({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "custom", permissions: new Set(permissions) });
const snapshot = (granted: string[], workspaces?: string[]): ModuleAccessSnapshot =>
	({ enforced: true, granted, channel: "self-hosted", auditor: false, grants: [], discover: [], seatWarnings: [], ...(workspaces ? { workspaces } : {}) }) as unknown as ModuleAccessSnapshot;

// Every read the shared log and trace explorers send (LOGS_EITHER_API_ROUTES), with a concrete id.
const EXPLORER_READS = LOGS_EITHER_API_ROUTES.map((route) => [route.path.replace(/\*/g, "x1"), route.methods[0]] as const);

// Security's own APIs, a sample across its pages.
const SECURITY_APIS: [string, string][] = [
	["/api/cases", "GET"],
	["/api/compliance/violations", "POST"],
	["/api/command/security", "GET"],
	["/api/rule-engine/rules", "GET"],
	["/api/visibility/people", "GET"],
	["/api/analyst/findings", "GET"],
];

beforeEach(() => {
	(currentPrincipal as jest.Mock).mockReset();
	mockPlan.modules = ["security"];
});

describe("Security's own logs and traces", () => {
	it("are Security's pages, behind Security's module", () => {
		for (const page of [SECURITY_LOGS_PATH, SECURITY_TRACES_PATH]) {
			expect(workspaceOfRoute(page)).toBe("security");
			expect(moduleForPagePath(page)).toBe("security");
		}
	});

	it("open for a Security-only person, and Engineering's /logs does not", () => {
		const access = moduleAccessOf(snapshot(["security"], ["security"]));
		expect(access.lockedModuleFor(SECURITY_LOGS_PATH)).toBeNull();
		expect(access.lockedModuleFor(SECURITY_TRACES_PATH)).toBeNull();
		expect(access.lockedModuleFor("/logs")).toBe("observability");
		expect(access.lockedModuleFor("/logs/traces")).toBe("observability");
	});

	it("have every read they send answered for a Security-only person (plan and role)", async () => {
		as("workspace.security", "telemetry.read");
		expect(EXPLORER_READS.length).toBeGreaterThan(20);
		for (const [path, method] of EXPLORER_READS) expect([path, await refuseMissingModule(req(path, method), "org-1")]).toEqual([path, null]);
	});

	it("still leave Observability's other routes closed to Security (the app picker is left out)", async () => {
		as("workspace.security");
		expect((await refuseMissingModule(req("/api/telemetry/services"), "org-1"))?.status).toBe(403);
		as("telemetry.read");
		expect((await refuseMissingModule(req("/api/telemetry/services"), "org-1"))?.status).toBe(402);
	});
});

describe("an Engineering-only person", () => {
	beforeEach(() => {
		mockPlan.modules = ["observability", "developer", "security"];
		as("workspace.engineering", "telemetry.read", "cases.read");
	});

	it("is refused every Security API with a 403, though the plan holds Security", async () => {
		for (const [path, method] of SECURITY_APIS) {
			const refused = await refuseMissingModule(req(path, method), "org-1");
			expect([path, refused?.status]).toEqual([path, 403]);
			expect((await refused!.json()).workspace).toBe(true);
		}
	});

	it("reads Engineering's logs and traces", async () => {
		for (const [path, method] of EXPLORER_READS) expect([path, await refuseMissingModule(req(path, method), "org-1")]).toEqual([path, null]);
	});
});
