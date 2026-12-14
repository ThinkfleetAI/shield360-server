/**
 * @jest-environment node
 *
 * SHIELD: compliance per app — the apps API and one app's compliance view:
 * a caller needs the compliance read permission; the app is looked up in the
 * caller's own environment's inventory, whatever the query names; a malformed
 * key is 400 and one the inventory does not list is 404; the control status
 * is read with the app's scope; and a section that fails is named while the
 * rest is still returned.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn(), connectorDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: jest.fn() }));
jest.mock("@/lib/platform/governance/controls/sources", () => ({ readControlEvidence: jest.fn(), windowOf: jest.requireActual("@/lib/platform/governance/controls/sources").windowOf }));
jest.mock("@/lib/platform/governance/app-compliance/queries", () => ({
	appViolationCounts: jest.fn(async () => ({ prompt_injection: { total: 2, blocked: 1, masked: 0, warned: 1, sentAnyway: 0, notEnforceable: 0, allowed: 0 } })),
	appEvaluationRuns: jest.fn(async () => [{ evaluation: "toxicity", runs: 3, flagged: 0 }]),
	appEvaluationCoverage: jest.fn(async () => ({ spans: 10, evaluated: 3 })),
	appModelCalls: jest.fn(async () => [
		{ model: "gpt-4o", provider: "openai", calls: 8 },
		{ model: "llama-3", provider: "groq", calls: 2 },
	]),
}));
jest.mock("@/lib/platform/governance/approved-models-policy", () => ({
	...jest.requireActual("@/lib/platform/governance/approved-models-policy"),
	getApprovedModelsPolicy: jest.fn(async () => ({ enabled: true, providers: ["openai"], models: [] })),
}));
jest.mock("@/lib/platform/governance/eu-ai-act/records", () => ({
	...jest.requireActual("@/lib/platform/governance/eu-ai-act/records"),
	readProfile: jest.fn(async () => ({ configured: true, roles: ["provider"], publicBody: false, outsideEu: false, gpaiSystemicRisk: false, updatedAt: null })),
	readSystemRows: jest.fn(async () => [{ assetKey: "otel:abc", assetName: "Checkout", riskClass: "high_risk", systemRole: "provider", annexIiiArea: "employment", annexI: false, creditOrInsurance: false, rationale: "", transparency: {}, euDatabaseId: "", docRefs: {}, reviewedAt: null, updatedAt: new Date() }]),
}));
jest.mock("@/lib/platform/governance/impact/records", () => ({
	...jest.requireActual("@/lib/platform/governance/impact/records"),
	listAssessmentRows: jest.fn(async () => []),
}));
jest.mock("@/lib/platform/governance/risk/records", () => ({
	...jest.requireActual("@/lib/platform/governance/risk/records"),
	listRiskRows: jest.fn(async () => []),
}));
jest.mock("@/lib/platform/governance/findings/records", () => ({ listFindings: jest.fn(async () => []) }));
jest.mock("@/lib/platform/retention/store", () => ({
	readContentPolicy: jest.fn(async () => {
		throw new Error("down");
	}),
	configuredLogRetention: jest.fn(async () => ({ explicit: false, hours: 720 })),
}));
jest.mock("@/lib/platform/otlp/retention", () => ({ rawRetentionMs: jest.fn(async () => ({ traces: 30 * 86_400_000, logs: null, metrics: null })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import * as List from "@/app/api/governance/apps/route";
import * as View from "@/app/api/governance/apps/compliance/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { getInventory } from "@/lib/platform/governance/inventory";
import { readControlEvidence } from "@/lib/platform/governance/controls/sources";
import { appViolationCounts } from "@/lib/platform/governance/app-compliance/queries";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import { goodEvidence } from "../../../../../test-support/controls-evidence";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const as = (permissions: string[] | null) =>
	mocked(currentPrincipal).mockResolvedValue(permissions ? { kind: "user", userId: "user_a", organisationId: "org_a", roleKey: "custom", permissions: new Set(permissions) } : null);
const get = (path: string) => new Request(`http://localhost${path}`, { method: "GET" });

const app = (key: string, service: string, patch: Record<string, unknown> = {}) => ({
	key,
	type: "application",
	name: service,
	vendor: "openai",
	active: true,
	firstSeen: null,
	lastSeen: "2026-10-28T00:00:00.000Z",
	usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 5, calls: 0 },
	people: [],
	machines: [],
	reportedUsers: 0,
	evidence: [{ source: "traces", name: service, count: 5, unit: "requests", first: null, last: null }],
	approval: "approved",
	approvalReason: "inside",
	outside: [],
	status: "approved",
	decisionExpired: false,
	record: { owner: "Ana", riskRating: "high" },
	findings: {},
	related: [],
	...patch,
});

const INVENTORY: Record<string, unknown[]> = {
	cfg_a: [app("otel:abc", "checkout-api"), { ...app("tool:cursor", "cursor"), type: "tool" }],
	cfg_b: [app("otel:bbb", "other-tenant-app")],
};

beforeEach(() => {
	jest.clearAllMocks();
	as(role("compliance"));
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(getInventory).mockImplementation(async (tenantId: string) => ({ generatedAt: "2026-10-29T00:00:00.000Z", lookbackDays: 90, assets: INVENTORY[tenantId] ?? [], unavailable: [] }));
	mocked(readControlEvidence).mockImplementation(async (_t: string, _p: string, now: Date, _w: unknown, scope: unknown) => ({ evidence: { ...goodEvidence(), now, ...(scope ? { scope } : {}) }, unavailable: [] }));
});

describe("GET /api/governance/apps", () => {
	it("lists the caller's own environment's apps, never a tool", async () => {
		const response = await List.GET(get("/api/governance/apps?databaseConfigId=cfg_b"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(getInventory).toHaveBeenCalledWith("cfg_a", expect.any(Date));
		expect(data.apps.map((a: { key: string }) => a.key)).toEqual(["otel:abc"]);
	});

	it("refuses a caller who is not signed in, and one without the compliance read permission", async () => {
		as(null);
		expect((await List.GET(get("/api/governance/apps"))).status).toBe(401);
		as([]);
		expect((await List.GET(get("/api/governance/apps"))).status).toBe(403);
	});
});

describe("GET /api/governance/apps/compliance", () => {
	it("refuses a malformed key and an unknown framework or period before any read", async () => {
		for (const q of ["", "asset=tool:cursor", "asset=otel:", "asset=otel:abc&period=1y", "asset=otel:abc&framework=nope"]) {
			expect((await View.GET(get(`/api/governance/apps/compliance?${q}`))).status).toBe(400);
		}
		expect(getInventory).not.toHaveBeenCalled();
	});

	it("is 404 for an app another environment has, whatever the query names", async () => {
		const response = await View.GET(get("/api/governance/apps/compliance?asset=otel:bbb&databaseConfigId=cfg_b"));
		expect(response.status).toBe(404);
		expect(getInventory).toHaveBeenCalledWith("cfg_a", expect.any(Date));
		expect(readControlEvidence).not.toHaveBeenCalled();
	});

	it("returns the app's view, with control status read for the app's scope", async () => {
		const response = await View.GET(get("/api/governance/apps/compliance?asset=otel:abc&framework=eu_ai_act&period=7d"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(readControlEvidence).toHaveBeenCalledWith("cfg_a", "7d", expect.any(Date), undefined, { kind: "app", assetKey: "otel:abc", serviceName: "checkout-api", name: "checkout-api" });
		expect(appViolationCounts).toHaveBeenCalledWith("cfg_a", expect.any(Object), "checkout-api");
		expect(data.app).toEqual(expect.objectContaining({ key: "otel:abc", serviceName: "checkout-api", owner: "Ana", riskRating: "high" }));
		expect(data.controls.framework.id).toBe("eu_ai_act");
		expect(data.controls.scope).toEqual(expect.objectContaining({ assetKey: "otel:abc" }));
		expect(data.controls.framework.controls.flatMap((c: { checks: { scope?: string }[] }) => c.checks).every((c: { scope?: string }) => !!c.scope)).toBe(true);
		expect(data.models).toEqual(expect.objectContaining({ policyEnabled: true, calls: 10, outsideCalls: 2 }));
		expect(data.evaluations).toEqual(expect.objectContaining({ spans: 10, evaluated: 3, runs: 3 }));
		expect(data.guard).toEqual(expect.objectContaining({ total: 2, through: 1 }));
		expect(data.euAiAct).toEqual(expect.objectContaining({ classified: true, riskClass: "high_risk" }));
		expect(data.euAiAct.obligations.map((o: { id: string }) => o.id)).toEqual(expect.arrayContaining(["Art.9", "Art.4"]));
		expect(data.findings).toEqual({ risks: [], findings: [] });
		// The content policy could not be read: retention is named, the rest is returned.
		expect(data.unavailable).toEqual(["retention"]);
		expect(data.retention).toBeNull();
	});
});
