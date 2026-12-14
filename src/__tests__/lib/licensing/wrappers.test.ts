/**
 * @jest-environment node
 */

// SHIELD: licensing — the second choke point. The permission and access
// wrappers refuse changes while read-only, but only for access keys that are
// not reads: POST queries (metrics, reports) keep working. One evaluation per
// request, even when withAudit asked first.

jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => true),
	licenseAllowsChange: jest.fn(async () => ({ allowed: false, reason: "read_only" })),
}));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => ({
		kind: "user",
		userId: "u1",
		organisationId: "org-1",
		roleKey: "owner",
		permissions: new Set(["*"]),
	})),
}));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u1", email: "owner@acme.test" })) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForUser: jest.fn(async () => ({ id: "cfg-1" })) }));
jest.mock("@/lib/organisation", () => ({
	getCurrentOrganisation: jest.fn(async () => ({ id: "org-1" })),
	getCurrentProjectForOrganisation: jest.fn(async () => ({ id: "p1" })),
}));
jest.mock("@/lib/rbac/entitlements", () => ({ entitled: jest.fn(async () => null) }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({})),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/llm/cost", () => ({ getTotalCost: jest.fn(async () => ({ data: [{ total: 12.5 }] })) }));
jest.mock("@/helpers/server/platform", () => ({
	...jest.requireActual("@/helpers/server/platform"),
	validateMetricsRequest: jest.fn(() => ({ success: true })),
}));

import getMessage from "@/constants/messages";
import { withAudit } from "@/lib/audit/route";
import { withRouteAccess } from "@/lib/access/route-access";
import { withConnectorAccess } from "@/lib/access/connector-route";
import { withMemoryAccess } from "@/lib/access/memory-route";
import { withScannerAccess } from "@/lib/access/scanner-route";
import { LICENSE_READ_ONLY_CODE } from "@/lib/licensing/enforcement";
import { licenseAllowsChange, licenseRequired } from "@/lib/licensing/status";
import { withCurrentOrganisationPermission } from "@/lib/rbac/current";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { withEntitledPermission, withPermission } from "@/lib/rbac/route";
import { getTotalCost } from "@/lib/platform/llm/cost";
import { POST as METRICS_TOTAL_COST } from "@/app/api/metrics/llm/cost/total/route";

const allows = licenseAllowsChange as jest.Mock;
const required = licenseRequired as jest.Mock;
const ok = () => jest.fn(async () => Response.json({ ok: true }));
const req = (path: string, method = "POST", headers: Record<string, string> = {}) =>
	new Request(`http://x${path}`, { method, headers: { "content-type": "application/json", ...headers }, body: method === "GET" ? undefined : "{}" });

const saved = process.env.SHIELD360_DEPLOYMENT;
beforeEach(() => {
	jest.clearAllMocks();
	required.mockReturnValue(true);
	allows.mockResolvedValue({ allowed: false, reason: "read_only" });
	process.env.SHIELD360_DEPLOYMENT = "self-hosted";
});
afterAll(() => {
	if (saved === undefined) delete process.env.SHIELD360_DEPLOYMENT;
	else process.env.SHIELD360_DEPLOYMENT = saved;
});

type Wrap = (key: string, handler: jest.Mock) => (request: Request, context?: unknown) => Promise<Response>;
const wrappers: Array<[string, Wrap]> = [
	["withPermission", (key, h) => withPermission(key, h) as any],
	["withEntitledPermission", (key, h) => withEntitledPermission("feature", key, h) as any],
	["withCurrentOrganisationPermission", (key, h) => withCurrentOrganisationPermission(key, h) as any],
	["withRouteAccess", (key, h) => withRouteAccess(key, h) as any],
];

describe.each(wrappers)("%s while read-only", (_name, wrap) => {
	it.each(["organisation.manage", "vault:write", "collector.policy", "alerts.manage"])("refuses a change guarded by %s", async (key) => {
		const handler = ok();
		const res = await wrap(key, handler)(req("/api/some/settings", "PUT"), {});
		expect(res.status).toBe(403);
		expect(await res.json()).toEqual({ err: getMessage().LICENSE_READ_ONLY_REFUSED, code: LICENSE_READ_ONLY_CODE });
		expect(handler).not.toHaveBeenCalled();
	});

	it.each(["metrics.read", "traces.read", "compliance.dataprotection.view", "compliance.dataprotection.export", "compliance.reveal"])(
		"lets a POST guarded by the read key %s through",
		async (key) => {
			const handler = ok();
			expect((await wrap(key, handler)(req("/api/some/query"), {})).status).toBe(200);
			expect(handler).toHaveBeenCalled();
			expect(allows).not.toHaveBeenCalled();
		}
	);

	it("lets GET through whatever the key", async () => {
		const handler = ok();
		expect((await wrap("organisation.manage", handler)(req("/api/some/settings", "GET"), {})).status).toBe(200);
		expect(allows).not.toHaveBeenCalled();
	});

	it("does not block the exempt routes", async () => {
		const handler = ok();
		expect((await wrap("organisation.manage", handler)(req("/api/compliance/legal-holds"), {})).status).toBe(200);
		expect((await wrap("api_key.delete", handler)(req("/api/api-key/k1", "DELETE"), {})).status).toBe(200);
	});

	it("checks permission first: an unauthorized caller learns nothing about the license", async () => {
		(currentPrincipal as jest.Mock).mockResolvedValueOnce(null);
		const res = await wrap("organisation.manage", ok())(req("/api/some/settings", "PUT"), {});
		expect(res.status).toBe(401);
		expect(allows).not.toHaveBeenCalled();
	});

	it("runs the handler while the license allows changes", async () => {
		allows.mockResolvedValue({ allowed: true });
		const handler = ok();
		expect((await wrap("organisation.manage", handler)(req("/api/some/settings", "PUT"), {})).status).toBe(200);
		expect(handler).toHaveBeenCalled();
	});

	it("never asks where no license is required (SaaS)", async () => {
		required.mockReturnValue(false);
		const handler = ok();
		expect((await wrap("organisation.manage", handler)(req("/api/some/settings", "PUT"), {})).status).toBe(200);
		expect(allows).not.toHaveBeenCalled();
	});
});

describe("withAudit and a permission wrapper on the same request", () => {
	it("evaluates the license once", async () => {
		allows.mockResolvedValue({ allowed: true });
		const handler = ok();
		const route = withAudit(withPermission("organisation.manage", handler)) as any;
		expect((await route(req("/api/organisation/o1", "PUT"), { params: { id: "o1" } })).status).toBe(200);
		expect(allows).toHaveBeenCalledTimes(1);
	});

	it("refuses once, at withAudit", async () => {
		const handler = ok();
		const res = await (withAudit(withPermission("organisation.manage", handler)) as any)(req("/api/organisation/o1", "PUT"), { params: { id: "o1" } });
		expect(res.status).toBe(403);
		expect(allows).toHaveBeenCalledTimes(1);
	});
});

describe("the neutral connector, memory and scanner access wrappers", () => {
	it("refuse non-read actions while read-only", async () => {
		for (const route of [withConnectorAccess("create", ok()), withMemoryAccess("delete", ok()), withScannerAccess("install", ok())]) {
			expect((await (route as any)(req("/api/connectors", "POST"), {})).status).toBe(403);
		}
	});

	it("leave reads and connection tests alone", async () => {
		const handler = ok();
		// SHIELD: connector permissions — the wrapper now checks the role, but the
		// licence still never refuses a read or a connection test.
		const connectorRead = withConnectorAccess("read", handler) as unknown as (r: Request, c: unknown) => Promise<Response>;
		const connectorTest = withConnectorAccess("test", handler) as unknown as (r: Request, c: unknown) => Promise<Response>;
		expect((await connectorRead(req("/api/connectors", "GET"), {})).status).toBe(200);
		expect((await connectorTest(req("/api/connectors/telemetry:s1/health", "POST"), {})).status).toBe(200);
		// SHIELD: product modules — a self-hosted deployment sells modules, so
		// memory (Developer) keeps the module gate; the licence never refuses a read.
		const memoryRead = withMemoryAccess("read", handler) as unknown as (r: Request, c: unknown) => Promise<Response>;
		expect((await memoryRead(req("/api/memory", "GET"), {})).status).toBe(200);
	});

	it("add no license check where no license is required", async () => {
		delete process.env.SHIELD360_DEPLOYMENT;
		allows.mockClear();
		const handler = ok();
		// Connectors are core: the wrapper checks the role and nothing else.
		const connectorCreate = withConnectorAccess("create", handler) as unknown as (r: Request, c: unknown) => Promise<Response>;
		expect((await connectorCreate(req("/api/connectors"), {})).status).toBe(200);
		// SHIELD: role views — memory and scanners always go through the module
		// gate, so a change here still answers as the handler does.
		const context = { params: {} };
		for (const [wrapped, path] of [
			[withMemoryAccess("create", handler), "/api/memory"],
			[withScannerAccess("install", handler), "/api/scanners"],
		] as const) {
			const request = req(path);
			const response = await (wrapped as unknown as (r: Request, c: unknown) => Promise<Response>)(request, context);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ ok: true });
			expect(handler).toHaveBeenLastCalledWith(request, context);
		}
		expect(handler).toHaveBeenCalledTimes(3);
		expect(allows).not.toHaveBeenCalled();
	});
});

describe("a representative metrics POST while read-only", () => {
	it("POST /api/metrics/llm/cost/total still answers", async () => {
		const res = await METRICS_TOTAL_COST(
			new Request("http://x/api/metrics/llm/cost/total", {
				method: "POST",
				headers: { "content-type": "application/json", "x-database-config-id": "cfg-1" },
				body: JSON.stringify({ timeLimit: { start: "2026-09-01", end: "2026-09-29" } }),
			})
		);
		expect(res.status).toBe(200);
		expect(await res.json()).toEqual({ data: [{ total: 12.5 }] });
		expect(getTotalCost).toHaveBeenCalled();
		expect(allows).not.toHaveBeenCalled();
	});
});
