/**
 * @jest-environment node
 */

// SHIELD: product modules — the server-side gate. Representative routes in
// each module are refused with 402 module_required when the organisation does
// not hold it; core, runtime (enforcement, SDK) and unauthenticated requests
// are left to their own rules; reveal routes fail closed when modules cannot
// be read; one decision per request.

// What entitlements.ts answers for an organisation holding Developer: Developer brings Observability.
const mockModules = { enforced: true, known: true, modules: ["developer", "observability"] as string[], discover: [] as string[] };
const holdsCalls: unknown[][] = [];

jest.mock("@/lib/modules/entitlements", () => ({
	modulesEnforced: () => mockModules.enforced,
	holdsModule: jest.fn(async (organisationId: string, module: string, whenUnknown: string, options?: { discover?: boolean }) => {
		holdsCalls.push([organisationId, module, whenUnknown, options]);
		if (!mockModules.enforced) return true;
		if (!mockModules.known) return whenUnknown === "allow";
		return mockModules.modules.includes(module) || (Boolean(options?.discover) && mockModules.discover.includes(module));
	}),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "owner", permissions: new Set(["*"]) })),
}));
jest.mock("@/lib/licensing/enforcement", () => ({
	...jest.requireActual("@/lib/licensing/enforcement"),
	refuseChangeForAccess: jest.fn(async () => null),
	refuseWhenLicenseReadOnly: jest.fn(async () => null),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));

import { withRouteAccess } from "@/lib/access/route-access";
import { withAudit } from "@/lib/audit/route";
import { MODULE_REQUIRED_CODE } from "@/lib/modules/catalog";
import { refuseMissingModule, refuseWithoutModule, withModuleAccess } from "@/lib/modules/enforcement";
import { currentPrincipal } from "@/lib/rbac/permissions";

const ok = () => jest.fn(async (_request: Request, _context: unknown) => Response.json({ ok: true }));
const req = (path: string, method = "GET") => new Request(`http://x${path}`, { method, ...(method === "GET" ? {} : { body: "{}" }) });

beforeEach(() => {
	Object.assign(mockModules, { enforced: true, known: true, modules: ["developer", "observability"], discover: [] });
	holdsCalls.length = 0;
	jest.clearAllMocks();
});

describe("representative routes, for an organization holding Developer only", () => {
	it.each([
		["/api/budgets", "budgets.read", "finance"],
		["/api/visibility/spend-report", "metrics.read", "finance"],
		["/api/governance/controls", "compliance.read", "compliance"],
		["/api/visibility/summary", "metrics.read", "security"],
		["/api/compliance/guard-events", "compliance.dataprotection.view", "security"],
		["/api/agent-access/agents", "metrics.read", "security"],
	])("refuses %s with 402 module_required (%s, %s)", async (path, key, owner) => {
		const handler = ok();
		const res = await withRouteAccess(key, handler)(req(path), {});
		expect(res.status).toBe(402);
		expect(await res.json()).toMatchObject({ code: MODULE_REQUIRED_CODE, module: owner, upgrade: true });
		expect(handler).not.toHaveBeenCalled();
	});

	it.each([
		["/api/prompt", "prompt.read"],
		["/api/coding-agents/sessions", "metrics.read"],
		["/api/organisation/roles", "organisation.read"],
		// SHIELD: Settings by subscription — data retention is basic on every plan.
		["/api/data-retention", "compliance.read"],
		["/api/compliance/audit", "metrics.read"],
		["/api/governance/inventory", "metrics.read"],
		["/api/alerting/rules", "metrics.read"],
	])("lets %s through (Developer or core)", async (path, key) => {
		const handler = ok();
		expect((await withRouteAccess(key, handler)(req(path), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it("never closes a runtime route: enforcement and SDK fetches keep working", async () => {
		for (const path of ["/api/guard/check", "/api/rule-engine/evaluate", "/api/mcp", "/api/compliance/legal-holds/preserve"]) {
			expect(await refuseMissingModule(req(path, "POST"))).toBeNull();
		}
	});

	it("refuses a change through withAudit, and the route behind withModuleAccess", async () => {
		const handler = ok();
		expect((await withAudit(handler)(req("/api/budgets/b1", "PATCH"), {})).status).toBe(402);
		expect((await withModuleAccess(handler)(req("/api/evaluation/analytics", "POST"), {})).status).toBe(200);
		mockModules.modules = [];
		expect((await withModuleAccess(handler)(req("/api/evaluation/analytics", "POST"), {})).status).toBe(402);
	});

	it("checks the role first: a caller without the permission is told so, not offered a module", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValueOnce({ kind: "user", userId: "u1", organisationId: "org-1", roleKey: "member", permissions: new Set([]) });
		expect((await withRouteAccess("budgets.read", ok())(req("/api/budgets"), {})).status).toBe(403);
	});

	it("decides once per request, however many wrappers ask", async () => {
		const request = req("/api/budgets", "POST");
		await withAudit(withRouteAccess("budgets.manage", ok()))(request, {});
		expect(holdsCalls).toHaveLength(1);
	});
});

describe("legal holds, without Compliance", () => {
	it.each([
		["/api/compliance/legal-holds", "GET"],
		["/api/compliance/legal-holds/hold_1", "GET"],
		["/api/compliance/legal-holds/hold_1/release", "POST"],
		["/api/compliance/legal-holds/hold_1/export", "POST"],
	])("lets %s %s through: existing holds are always viewable, exportable and releasable", async (path, method) => {
		expect(await refuseMissingModule(req(path, method))).toBeNull();
		expect(holdsCalls).toHaveLength(0);
	});

	it.each([
		["/api/compliance/legal-holds", "POST"],
		["/api/compliance/legal-holds/hold_1/preserve", "POST"],
		["/api/compliance/legal-holds/hold_1/release", "GET"],
		["/api/compliance/legal-holds/hold_1/release/extra", "POST"],
	])("still refuses %s %s: placing or preserving needs Compliance", async (path, method) => {
		const res = await refuseMissingModule(req(path, method));
		expect(res?.status).toBe(402);
		expect(await res?.json()).toMatchObject({ module: "compliance" });
	});

	it("releases through withAudit too", async () => {
		const handler = ok();
		expect((await withAudit(handler)(req("/api/compliance/legal-holds/hold_1/release", "POST"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});
});

describe("Rex's read of the model providers", () => {
	it("is core: open without Observability", async () => {
		mockModules.modules = ["security"];
		expect(await refuseMissingModule(req("/api/openground/providers", "GET"))).toBeNull();
		expect(holdsCalls).toHaveLength(0);
	});

	it("but configuring providers stays Observability's", async () => {
		mockModules.modules = ["security"];
		for (const method of ["POST", "PUT", "DELETE"]) {
			const res = await refuseMissingModule(req("/api/openground/providers", method));
			expect(res?.status).toBe(402);
		}
		expect((await refuseMissingModule(req("/api/openground/models", "GET")))?.status).toBe(402);
	});
});

describe("Security's read-only discovery tier", () => {
	beforeEach(() => (mockModules.discover = ["security"]));

	it.each([
		"/api/visibility/summary",
		"/api/visibility/usage",
		"/api/visibility/breakdown",
		"/api/visibility/websites",
		"/api/visibility/roster",
		"/api/visibility/fleet",
		"/api/visibility/ai-accounts",
		"/api/governance/approved-models/usage",
	])("opens the discovery read %s", async (path) => {
		expect(await refuseMissingModule(req(path, "POST"))).toBeNull();
		expect(holdsCalls[0][3]).toEqual({ discover: true });
	});

	it.each([
		["/api/visibility/ai-accounts/reveal", "POST"],
		["/api/visibility/ai-accounts/settings", "PUT"],
		["/api/governance/approved-models", "GET"],
		["/api/governance/approved-models", "PUT"],
		["/api/compliance/enforcement-policy", "PUT"],
		["/api/compliance/guard-events", "POST"],
		["/api/agent-access/agents", "POST"],
		["/api/integrations/siem", "PUT"],
		["/api/rule-engine/detections", "GET"],
		["/api/visibility/summary", "DELETE"],
		["/api/visibility/summary/extra", "POST"],
	])("keeps %s %s locked: enforcement and configuration need Security", async (path, method) => {
		const res = await refuseMissingModule(req(path, method));
		expect(res?.status).toBe(402);
		expect(await res?.json()).toMatchObject({ module: "security" });
	});

	it("opens nothing of another module", async () => {
		expect((await refuseMissingModule(req("/api/visibility/spend-report", "POST")))?.status).toBe(402);
	});

	it("opens nothing for an organization without the discovery tier", async () => {
		mockModules.discover = [];
		expect((await refuseMissingModule(req("/api/visibility/summary", "POST")))?.status).toBe(402);
	});
});

describe("when modules cannot be read", () => {
	beforeEach(() => (mockModules.known = false));

	it("lets screens through (fail open) …", async () => {
		expect((await withRouteAccess("metrics.read", ok())(req("/api/visibility/summary"), {})).status).toBe(200);
	});

	it("… but refuses a route that reveals raw sensitive values (fail closed)", async () => {
		const res = await withRouteAccess("metrics.read", ok())(req("/api/visibility/ai-accounts/reveal", "POST"), {});
		expect(res.status).toBe(402);
		expect(holdsCalls[0][2]).toBe("deny");
	});
});

describe("where modules are not sold", () => {
	it("is inert", async () => {
		mockModules.enforced = false;
		expect(await refuseMissingModule(req("/api/budgets"))).toBeNull();
		expect(holdsCalls).toHaveLength(0);
	});
});

// SHIELD: product modules — Developer split into Developer (endpoints) and
// Observability (the organisation's own apps).
describe("the Developer split", () => {
	it("opens the app side to an organization holding Observability only, and not the endpoint side", async () => {
		mockModules.modules = ["observability"];
		for (const path of ["/api/prompt", "/api/telemetry/request", "/api/evaluation/analytics", "/api/agent-tests", "/api/vault", "/api/context", "/api/memory"]) {
			expect(await refuseMissingModule(req(path, "POST"))).toBeNull();
		}
		for (const path of ["/api/coding-agents/sessions", "/api/ai-code", "/api/fleet-hub", "/api/controller"]) {
			const res = await refuseMissingModule(req(path, "POST"));
			expect(res?.status).toBe(402);
			expect(await res?.json()).toMatchObject({ module: "developer" });
		}
	});

	it("refuses the app side to an organization holding neither", async () => {
		mockModules.modules = ["security"];
		const res = await refuseMissingModule(req("/api/telemetry/exception", "POST"));
		expect(await res?.json()).toMatchObject({ module: "observability" });
	});
});

describe("refuseWithoutModule (a module's part of a core route)", () => {
	it("refuses with module_required when the module is not held, and lets it through when it is", async () => {
		const refused = await refuseWithoutModule("org-1", "compliance");
		expect(refused?.status).toBe(402);
		expect(await refused?.json()).toMatchObject({ code: MODULE_REQUIRED_CODE, module: "compliance" });
		mockModules.modules = ["compliance"];
		expect(await refuseWithoutModule("org-1", "compliance")).toBeNull();
	});

	it("is inert where modules are not sold", async () => {
		mockModules.enforced = false;
		expect(await refuseWithoutModule("org-1", "compliance")).toBeNull();
	});
});
