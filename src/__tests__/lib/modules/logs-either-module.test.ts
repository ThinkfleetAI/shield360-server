/**
 * @jest-environment node
 *
 * SHIELD: logs — Logs is included with Security or Observability. /logs and
 * /logs/traces stay Observability's in the module tables; Security opens only
 * the read routes behind them, on every channel, from its own pages
 * /security/logs and /security/traces (workspace isolation: /logs is
 * Engineering's alone). The page gate, the sidebar lock and the server must
 * give the same answer.
 */
const mockModules = { modules: ["security"] as string[], discover: [] as string[] };
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn(async () => null) }));
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => true,
	holdsModule: jest.fn(
		async (_org: string, module: string, _unknown: string, options?: { discover?: boolean }) =>
			mockModules.modules.includes(module) || (Boolean(options?.discover) && mockModules.discover.includes(module))
	),
}));
const mockHosted = { value: false };
jest.mock("@/lib/base316/config", () => ({ ...jest.requireActual("@/lib/base316/config"), usesBase316: () => mockHosted.value }));
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => !mockHosted.value }));

import { existsSync, readFileSync } from "fs";
import { join } from "path";
import { moduleAccessOf } from "@/lib/modules/access";
import { refuseMissingModule } from "@/lib/modules/enforcement";
import { EITHER_MODULE_API_ROUTES, EITHER_MODULE_PAGE_ROUTES, LOGS_EITHER_API_ROUTES, moduleForApiPath, moduleForPagePath } from "@/lib/modules/routes";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";

const API_ROOT = join(__dirname, "../../../app/api");
const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });
const snapshot = (granted: string[], channel: "hosted" | "self-hosted" = "self-hosted", discover: string[] = []): ModuleAccessSnapshot =>
	({ enforced: true, granted, channel, auditor: false, grants: [], discover, seatWarnings: [] }) as unknown as ModuleAccessSnapshot;

const READS: [string, string][] = [
	["/api/telemetry/logs", "POST"],
	["/api/telemetry/logs/config", "POST"],
	["/api/telemetry/logs/attribute-keys", "POST"],
	["/api/telemetry/logs/facets", "POST"],
	["/api/telemetry/logs/levels", "POST"],
	["/api/telemetry/logs/patterns", "POST"],
	["/api/telemetry/summary/logs", "POST"],
	["/api/telemetry/logs/123", "GET"],
	["/api/telemetry/logs/123/context", "GET"],
	["/api/telemetry/logs/views", "GET"],
	["/api/telemetry/logs/metrics", "GET"],
	["/api/telemetry/logs/metrics/m1/points", "GET"],
	["/api/telemetry/request", "POST"],
	["/api/telemetry/request/config", "POST"],
	["/api/telemetry/request/attribute-keys", "POST"],
	["/api/telemetry/request/grouped", "POST"],
	["/api/telemetry/summary/traces", "POST"],
	["/api/telemetry/traces/facets", "POST"],
	["/api/telemetry/llm/generation-health", "POST"],
	["/api/telemetry/llm/agent-loop", "POST"],
	["/api/telemetry/query-jobs", "GET"],
	["/api/telemetry/request/span/s1", "GET"],
	["/api/telemetry/request/span/s1/heirarchy", "GET"],
	["/api/telemetry/request/span/s1/governance", "GET"],
	["/api/telemetry/feedback/trace/t1", "GET"],
];

const CLOSED: [string, string][] = [
	// The rest of /api/telemetry.
	["/api/telemetry/services", "GET"],
	["/api/telemetry/exception", "POST"],
	["/api/telemetry/metrics", "POST"],
	["/api/telemetry/summary/metrics", "POST"],
	["/api/telemetry/summary/exceptions", "POST"],
	["/api/telemetry/llm/cost/total", "POST"],
	["/api/telemetry/uptime", "GET"],
	["/api/telemetry/issues", "GET"],
	["/api/telemetry/logs/pipeline", "GET"],
	["/api/telemetry/request/trace/t1", "GET"],
	["/api/telemetry/request/span/s1/governance/export", "GET"],
	["/api/telemetry/query-jobs/j1/download", "GET"],
	// Writes, and a read's path with a writing method.
	["/api/telemetry/logs/views", "POST"],
	["/api/telemetry/logs/views/v1", "PATCH"],
	["/api/telemetry/logs/views/v1", "DELETE"],
	["/api/telemetry/logs/metrics", "POST"],
	["/api/telemetry/logs/metrics/m1", "PATCH"],
	["/api/telemetry/logs/metrics/m1", "DELETE"],
	["/api/telemetry/logs/pipeline", "PUT"],
	["/api/telemetry/logs/pipeline/preview", "POST"],
	["/api/telemetry/logs/explain", "POST"],
	["/api/telemetry/query-jobs", "POST"],
	["/api/telemetry/logs", "DELETE"],
	["/api/telemetry/logs/123", "DELETE"],
];

beforeEach(() => {
	mockModules.modules = ["security"];
	mockModules.discover = [];
	mockHosted.value = false;
});

describe("the tables", () => {
	it("keep every opened route and page Observability's, so one module still owns each path", () => {
		for (const route of LOGS_EITHER_API_ROUTES) expect(moduleForApiPath(route.path.replace(/\*/g, "x"))).toBe("observability");
		// SHIELD: workspace detail drawers — every other entry opens a route to a module that does not own it.
		for (const route of EITHER_MODULE_API_ROUTES) expect(route.modules).not.toContain(moduleForApiPath(route.path.replace(/\*/g, "x")));
		for (const page of Object.keys(EITHER_MODULE_PAGE_ROUTES)) expect(moduleForPagePath(page)).toBe("observability");
		expect(moduleForPagePath("/telemetry")).toBe("observability");
	});

	it("open reads only: nothing that writes, and no method but GET or a read's POST", () => {
		for (const route of EITHER_MODULE_API_ROUTES) {
			expect(route.methods.length).toBe(1);
			expect(["GET", "POST"]).toContain(route.methods[0]);
			const file = join(API_ROOT, route.path.replace(/^\/api\//, ""), "route.ts");
			if (!existsSync(file)) continue;
			const source = readFileSync(file, "utf8");
			const handler = new RegExp(`export const ${route.methods[0]} = ([^\\n]*)`).exec(source)?.[1] ?? "";
			expect(handler).not.toMatch(/withAudit|withDemoReadOnly/);
		}
	});
});

describe("a Security holder without Observability", () => {
	it.each([[false], [true]])("reads logs and traces on the server (hosted: %s)", async (hosted) => {
		mockHosted.value = hosted;
		for (const [path, method] of READS) expect(await refuseMissingModule(req(path, method), "org-1")).toBeNull();
	});

	it.each(CLOSED)("is refused %s %s", async (path, method) => {
		const refused = await refuseMissingModule(req(path, method), "org-1");
		expect(refused?.status).toBe(402);
		expect((await refused?.json()).module).toBe("observability");
	});

	it.each([["self-hosted"], ["hosted"]] as const)("sees the same locks as the server (%s)", (channel) => {
		const access = moduleAccessOf(snapshot(["security"], channel));
		for (const page of ["/security/logs", "/security/traces", "/security/logs?services=api"]) expect(access.lockedModuleFor(page)).toBeNull();
		for (const page of ["/logs", "/logs/traces", "/telemetry", "/telemetry/traces/s1", "/telemetry/logs/1", "/logs/other"]) expect(access.lockedModuleFor(page)).toBe("observability");
		for (const [path, method] of READS) expect(access.lockedModuleForApi(path, method)).toBeNull();
		for (const [path, method] of CLOSED) expect(access.lockedModuleForApi(path, method)).toBe("observability");
		expect(access.narrowedModuleFor("/security/logs")).toBeNull();
		expect(access.readOnlyModuleFor("/security/logs")).toBeNull();
	});
});

describe("someone with neither module", () => {
	beforeEach(() => (mockModules.modules = ["finance"]));

	it("is refused the reads and the pages", async () => {
		const access = moduleAccessOf(snapshot(["finance"]));
		for (const [path, method] of READS) {
			expect((await refuseMissingModule(req(path, method), "org-1"))?.status).toBe(402);
			expect(access.lockedModuleForApi(path, method)).toBe("observability");
		}
		expect(access.lockedModuleFor("/logs")).toBe("observability");
		expect(access.lockedModuleFor("/logs/traces")).toBe("observability");
	});

	it("is not let in by Security's discovery tier", async () => {
		mockModules.discover = ["security"];
		mockHosted.value = true;
		const access = moduleAccessOf(snapshot(["finance"], "hosted", ["security"]));
		expect((await refuseMissingModule(req("/api/telemetry/logs", "POST"), "org-1"))?.status).toBe(402);
		expect(access.lockedModuleFor("/logs")).toBe("observability");
	});
});

describe("an Observability holder", () => {
	it("is unchanged: pages, reads and writes all open, with Telemetry", async () => {
		mockModules.modules = ["observability"];
		const access = moduleAccessOf(snapshot(["observability"]));
		for (const [path, method] of [...READS, ...CLOSED]) {
			expect(await refuseMissingModule(req(path, method), "org-1")).toBeNull();
			expect(access.lockedModuleForApi(path, method)).toBeNull();
		}
		for (const page of ["/logs", "/logs/traces", "/telemetry"]) expect(access.lockedModuleFor(page)).toBeNull();
	});
});
