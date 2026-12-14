/**
 * @jest-environment node
 *
 * SHIELD: app limits (SaaS) — the applications list on every hosted plan.
 * /agents and GET /api/agents are Security's; an organisation holding
 * Observability without Security (Free included) reaches them through the
 * module system's shared routes and gets the applications-only view, capped
 * at the plan's production apps with the counted apps first. Agent detail,
 * live traffic and anything else of Security's stay locked; with Security
 * the list is unchanged; a self-hosted licence decides its modules alone.
 */
const mockModules = { modules: ["developer", "observability"] as string[] };
jest.mock("@/lib/rbac/permissions", () => ({ ...jest.requireActual("@/lib/rbac/permissions"), currentPrincipal: jest.fn(async () => null) }));
jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => true,
	holdsModule: jest.fn(async (_org: string, module: string) => mockModules.modules.includes(module)),
}));
const mockHosted = { value: true };
jest.mock("@/lib/base316/config", () => ({ ...jest.requireActual("@/lib/base316/config"), usesBase316: () => mockHosted.value }));
jest.mock("@/lib/licensing/required", () => ({ licenseRequired: () => !mockHosted.value }));

import { moduleAccessOf } from "@/lib/modules/access";
import { narrowedModuleFor, refuseMissingModule } from "@/lib/modules/enforcement";
import { moduleForApiPath, moduleForPagePath, sharedModulesForApi, sharedModulesForPage } from "@/lib/modules/routes";
import { applicationsOnly } from "@/lib/platform/agents/applications-only";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";
import type { UnifiedAgent } from "@/types/agents";

const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method });
const snapshot = (granted: string[], channel: "hosted" | "self-hosted" = "hosted"): ModuleAccessSnapshot =>
	({ enforced: true, granted, channel, auditor: false, grants: [], discover: [], seatWarnings: [] }) as unknown as ModuleAccessSnapshot;

beforeEach(() => {
	mockModules.modules = ["developer", "observability"];
	mockHosted.value = true;
});

describe("the routes", () => {
	it("stay Security's, opened to Observability exactly at the list", () => {
		expect(moduleForPagePath("/agents")).toBe("security");
		expect(moduleForApiPath("/api/agents")).toBe("security");
		expect(sharedModulesForPage("/agents")).toEqual(["observability"]);
		expect(sharedModulesForApi("/api/agents", "GET")).toEqual(["observability"]);
		expect(sharedModulesForPage("/agents/checkout")).toEqual([]);
		expect(sharedModulesForApi("/api/agents/checkout/traffic", "GET")).toEqual([]);
		expect(sharedModulesForApi("/api/agents/materialize", "POST")).toEqual([]);
		expect(sharedModulesForApi("/api/agents", "POST")).toEqual([]);
	});
});

describe("on the server", () => {
	it("opens GET /api/agents to Observability without Security, narrowed", async () => {
		expect(await refuseMissingModule(req("/api/agents"), "org-1")).toBeNull();
		expect(await narrowedModuleFor(req("/api/agents"), "org-1")).toBe("security");
	});

	it("keeps agent detail and live traffic Security's", async () => {
		for (const path of ["/api/agents/checkout", "/api/agents/checkout/traffic", "/api/agents/checkout/graph", "/api/traffic"]) {
			expect((await refuseMissingModule(req(path), "org-1"))?.status).toBe(402);
		}
	});

	it("serves the full list with Security", async () => {
		mockModules.modules = ["observability", "security"];
		expect(await refuseMissingModule(req("/api/agents"), "org-1")).toBeNull();
		expect(await narrowedModuleFor(req("/api/agents"), "org-1")).toBeNull();
	});

	it("refuses an organisation with neither, and opens nothing off the hosted SaaS", async () => {
		mockModules.modules = ["finance"];
		expect((await refuseMissingModule(req("/api/agents"), "org-1"))?.status).toBe(402);
		mockModules.modules = ["developer", "observability"];
		mockHosted.value = false;
		expect((await refuseMissingModule(req("/api/agents"), "org-1"))?.status).toBe(402);
		expect(await narrowedModuleFor(req("/api/agents"), "org-1")).toBeNull();
	});
});

describe("in the client", () => {
	it("unlocks /agents with the narrowed view on Free, and keeps the rest locked", () => {
		const access = moduleAccessOf(snapshot(["developer", "observability"]));
		expect(access.lockedModuleFor("/agents")).toBeNull();
		expect(access.narrowedModuleFor("/agents")).toBe("security");
		expect(access.lockedModuleFor("/agents/checkout")).toBe("security");
		expect(access.lockedModuleFor("/traffic")).toBe("security");
		expect(access.lockedModuleForApi("/api/agents", "GET")).toBeNull();
		expect(access.lockedModuleForApi("/api/agents/checkout", "GET")).toBe("security");
	});

	it("is the full page with Security, and locked under a self-hosted licence without it", () => {
		expect(moduleAccessOf(snapshot(["observability", "security"])).narrowedModuleFor("/agents")).toBeNull();
		const licensed = moduleAccessOf(snapshot(["observability"], "self-hosted"));
		expect(licensed.lockedModuleFor("/agents")).toBe("security");
		expect(licensed.narrowedModuleFor("/agents")).toBeNull();
	});
});

const row = (over: Partial<UnifiedAgent>): UnifiedAgent =>
	({
		agent_key: over.service_name,
		service_name: "app",
		environment: "production",
		cluster_id: "",
		source: "sdk",
		primary_model: "gpt-4o",
		models: ["gpt-4o"],
		providers: ["openai"],
		tool_names: ["secret_tool"],
		tool_count: 1,
		request_count_24h: 10,
		current_version_hash: "abc",
		sdk_language: "python",
		first_seen: "2026-10-01T00:00:00Z",
		last_seen: "2026-10-28T00:00:00Z",
		...over,
	}) as UnifiedAgent;

describe("the applications-only view", () => {
	const rows = [
		row({ service_name: "recent", last_seen: "2026-10-29T00:00:00Z" }),
		row({ service_name: "checkout", last_seen: "2026-10-20T00:00:00Z" }),
		row({ service_name: "Checkout", environment: "staging", request_count_24h: 5, models: ["claude"] }),
		row({ service_name: "controller-only", source: "controller" }),
		row({ service_name: "claude-code", source: "coding", cluster_id: "coding" }),
	];

	it("on Free: one app, the counted one first, the rest only counted", () => {
		const view = applicationsOnly(rows, { limit: 1, counted: ["checkout"] });
		expect(view.limit).toBe(1);
		expect(view.hidden).toBe(1);
		expect(view.data).toHaveLength(1);
		expect(view.data[0]).toEqual({
			name: "checkout",
			environments: ["production", "staging"],
			models: ["gpt-4o", "claude"],
			providers: ["openai"],
			requests24h: 15,
			sdkLanguage: "python",
			firstSeen: "2026-10-01T00:00:00Z",
			lastSeen: "2026-10-28T00:00:00Z",
			counted: true,
		});
		// Nothing agent-specific leaves the server.
		expect(JSON.stringify(view)).not.toContain("secret_tool");
		expect(JSON.stringify(view)).not.toContain("current_version_hash");
	});

	it("lists only SDK and OpenTelemetry services, never coding agents or controller-only rows", () => {
		const view = applicationsOnly(rows, { limit: null, counted: [] });
		expect(view.data.map((a) => a.name)).toEqual(["recent", "checkout"]);
		expect(view.hidden).toBe(0);
	});

	it("caps at the plan's app count with an add-on, most recent first after the counted", () => {
		const many = ["a", "b", "c", "d", "e"].map((name, i) => row({ service_name: name, last_seen: `2026-10-2${i}T00:00:00Z` }));
		const view = applicationsOnly(many, { limit: 4, counted: ["a"] });
		expect(view.data.map((a) => a.name)).toEqual(["a", "e", "d", "c"]);
		expect(view.hidden).toBe(1);
	});
});
