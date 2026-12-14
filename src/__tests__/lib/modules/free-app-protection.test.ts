/**
 * @jest-environment node
 *
 * SHIELD: free app protection (SaaS) — WAF & RASP for one app without the
 * Security module. The WAF & RASP page, Application security (list and app
 * page), the RASP decision queue and the reads and writes they make are
 * Security's, opened to Observability through the shared routes on the hosted
 * SaaS only. The rest of Security stays locked; runtime routes stay open on
 * every plan; with Security, and under a self-hosted licence, nothing changes.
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

import { readFileSync } from "fs";
import { join } from "path";
import { moduleAccessOf } from "@/lib/modules/access";
import { narrowedModuleFor, refuseMissingModule } from "@/lib/modules/enforcement";
import { isRuntimeApiPath, moduleForApiPath, moduleForPagePath, sharedModulesForApi, sharedModulesForPage } from "@/lib/modules/routes";
import { PLANS, SAAS_ALLOWANCES, SAAS_TIERS, planIncludes, soldFeature } from "@/lib/base316/plans";
import type { ModuleAccessSnapshot } from "@/lib/modules/snapshot";

const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method });
const snapshot = (granted: string[], channel: "hosted" | "self-hosted" = "hosted"): ModuleAccessSnapshot =>
	({ enforced: true, granted, channel, auditor: false, grants: [], discover: [], seatWarnings: [] }) as unknown as ModuleAccessSnapshot;

/** Exactly what the free tool opens. */
const OPENED_API: [string, string][] = [
	["/api/application-security", "GET"],
	["/api/application-security/protection", "GET"],
	["/api/app-security/rasp", "GET"],
	["/api/app-security/rasp", "PUT"],
	["/api/app-security/rasp/rules", "GET"],
	["/api/app-security/rasp/rules", "PUT"],
	["/api/app-security/rasp/report", "POST"],
	["/api/app-security/rasp/queue", "POST"],
	["/api/app-security/rasp/queue/decisions", "POST"],
	["/api/app-security/rasp/queue/decisions/dec_1/undo", "POST"],
	["/api/app-security/runtime-events", "GET"],
];
// SHIELD: security consolidation — Events holds the WAF and RASP pages the free tool opened.
const OPENED_PAGES = ["/waf-rasp", "/application-security", "/application-security/checkout", "/compliance/rasp-decisions", "/security/events"];

/** The rest of Security, which stays locked. */
const CLOSED_API: [string, string][] = [
	["/api/app-security", "POST"],
	["/api/app-security/apps", "POST"],
	["/api/app-security/rasp/vulnerabilities", "GET"],
	["/api/app-security/rasp/learning", "GET"],
	["/api/app-security/rasp/learning/settings", "PUT"],
	["/api/app-security/edge-live", "GET"],
	["/api/app-security/edge-traffic", "GET"],
	["/api/app-security/events/evt_1", "GET"],
	["/api/application-security", "POST"],
	["/api/compliance/violations", "POST"],
	["/api/analyst/findings", "GET"],
	["/api/cases", "GET"],
	["/api/code-security/findings", "GET"],
	["/api/ai-security/settings", "GET"],
	["/api/openshell/decisions", "GET"],
	["/api/rule-engine", "GET"],
];
const CLOSED_PAGES = ["/security/vulnerabilities", "/compliance/vulnerabilities", "/security/code", "/detections", "/cases", "/analyst", "/compliance/sandbox-decisions", "/detections/runtime", "/application-security/checkout/extra"];

beforeEach(() => {
	mockModules.modules = ["developer", "observability"];
	mockHosted.value = true;
});

describe("the routes", () => {
	it("stay Security's, opened to Observability exactly where the free tool needs", () => {
		for (const [path, method] of OPENED_API) {
			expect(moduleForApiPath(path)).toBe("security");
			expect(sharedModulesForApi(path, method)).toEqual(["observability"]);
		}
		for (const path of OPENED_PAGES) {
			expect(moduleForPagePath(path)).toBe("security");
			expect(sharedModulesForPage(path)).toEqual(["observability"]);
		}
		for (const [path, method] of CLOSED_API) expect(sharedModulesForApi(path, method)).toEqual([]);
		for (const path of CLOSED_PAGES) expect(sharedModulesForPage(path)).toEqual([]);
	});

	it("leave Edge enrollment and settings core, and the SDKs' config a runtime route", () => {
		for (const path of ["/api/edge/enroll", "/api/edge/settings", "/api/edge/enrollment-tokens", "/api/edge/instances", "/api/edge/route-mode", "/api/edge/heartbeat"]) {
			expect(moduleForApiPath(path)).toBe("core");
		}
		expect(isRuntimeApiPath("/api/rasp/config")).toBe(true);
		expect(isRuntimeApiPath("/api/guard/events")).toBe(true);
	});
});

describe("on the server, Free (Observability without Security)", () => {
	it("reaches exactly the opened routes, on the narrower view", async () => {
		for (const [path, method] of OPENED_API) {
			expect(await refuseMissingModule(req(path, method), "org-1")).toBeNull();
			expect(await narrowedModuleFor(req(path, method), "org-1")).toBe("security");
		}
	});

	it("is refused the rest of Security with the upsell", async () => {
		for (const [path, method] of CLOSED_API) {
			const refused = await refuseMissingModule(req(path, method), "org-1");
			expect(refused?.status).toBe(402);
			expect(await refused?.json()).toMatchObject({ code: "module_required", module: "security", upgrade: true });
		}
	});

	it("keeps runtime routes open: enforcement, SDK fetches and ingest", async () => {
		for (const [path, method] of [
			["/api/rasp/config", "GET"],
			["/api/guard/events", "POST"],
			["/api/guard/check", "POST"],
			["/api/edge/enroll", "POST"],
			["/api/edge/heartbeat", "POST"],
			["/api/ingest/otlp/v1/traces", "POST"],
		] as const) {
			expect(await refuseMissingModule(req(path, method), "org-1")).toBeNull();
		}
	});
});

describe("paid plans are unchanged", () => {
	it("with Security: the full view, nothing narrowed", async () => {
		mockModules.modules = ["observability", "security"];
		for (const [path, method] of [...OPENED_API, ...CLOSED_API]) {
			expect(await refuseMissingModule(req(path, method), "org-1")).toBeNull();
			expect(await narrowedModuleFor(req(path, method), "org-1")).toBeNull();
		}
	});

	it("a self-hosted licence decides alone: nothing opened without Security", async () => {
		mockHosted.value = false;
		for (const [path, method] of OPENED_API) {
			expect((await refuseMissingModule(req(path, method), "org-1"))?.status).toBe(402);
			expect(await narrowedModuleFor(req(path, method), "org-1")).toBeNull();
		}
	});

	it("an organisation with neither module gets nothing", async () => {
		mockModules.modules = ["finance"];
		for (const [path, method] of OPENED_API) expect((await refuseMissingModule(req(path, method), "org-1"))?.status).toBe(402);
	});

	it("prices and the paid tiers' apps are the same", () => {
		expect([SAAS_TIERS.free.monthlyBase, SAAS_TIERS.team.monthlyBase, SAAS_TIERS.business.monthlyBase]).toEqual([0, 49, 299]);
		expect([SAAS_ALLOWANCES.free.productionApps, SAAS_ALLOWANCES.team.productionApps, SAAS_ALLOWANCES.business.productionApps]).toEqual([1, 3, 10]);
	});
});

describe("in the client (the menu and the page gate)", () => {
	it("unlocks WAF & RASP and Application security on Free and keeps the rest of Security locked", () => {
		const access = moduleAccessOf(snapshot(["developer", "observability"]));
		for (const path of OPENED_PAGES) {
			expect(access.lockedModuleFor(path)).toBeNull();
			expect(access.narrowedModuleFor(path)).toBe("security");
		}
		for (const path of CLOSED_PAGES) expect(access.lockedModuleFor(path)).toBe("security");
		for (const [path, method] of OPENED_API) expect(access.lockedModuleForApi(path, method)).toBeNull();
		for (const [path, method] of CLOSED_API) expect(access.lockedModuleForApi(path, method)).toBe("security");
	});

	it("is the full page with Security, and locked under a self-hosted licence without it", () => {
		const full = moduleAccessOf(snapshot(["observability", "security"]));
		for (const path of OPENED_PAGES) expect(full.narrowedModuleFor(path)).toBeNull();
		const licensed = moduleAccessOf(snapshot(["observability"], "self-hosted"));
		for (const path of OPENED_PAGES) expect(licensed.lockedModuleFor(path)).toBe("security");
	});
});

describe("the plan catalogue", () => {
	it("sells App protection on Free, through Observability", () => {
		const feature = soldFeature("app_protection");
		expect(feature).toMatchObject({ module: "observability", plan: "personal", whenUnknown: "allow" });
		expect(planIncludes("personal", "app_protection", "free")).toBe(true);
		expect(PLANS.personal.modules).toEqual(["developer", "observability"]);
	});

	it("describes the free tools on the Free tier", () => {
		expect(SAAS_TIERS.free.description).toContain("Bot Check");
		expect(SAAS_TIERS.free.description).toContain("WAF & RASP for one app");
	});

	it("caps stored events on every tier with a number, and Free at the Free retention", () => {
		expect(SAAS_ALLOWANCES.free.protectionEventsPerMonth).toBe(100_000);
		expect(SAAS_ALLOWANCES.free.retentionDays).toBe(7);
		expect(PLANS.personal.limits.protectionEventsPerMonth).toBe(100_000);
	});
});

describe("enforcement never reads the cap", () => {
	const root = join(__dirname, "../../../app/api");
	it("the SDKs' signed config, guard checks and Edge's policy do not load it", () => {
		for (const file of ["rasp/config/route.ts", "guard/check/route.ts", "edge/settings/route.ts", "collector/device/policy/route.ts"]) {
			let source = "";
			try {
				source = readFileSync(join(root, file), "utf8");
			} catch {
				continue;
			}
			expect(source).not.toContain("app-protection");
		}
	});
});
