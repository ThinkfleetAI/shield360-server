/**
 * @jest-environment node
 *
 * The NAIC AI system register API: who may read and change it; that every
 * read and write is the caller's own database config (and the methodology
 * their own organisation), whatever the request says; that malformed input
 * is refused with 400; that a key, parent or vendor from another environment
 * is not accepted; and that changes reach the audit log without free text.
 */

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(),
}));
jest.mock("@/lib/rbac/route", () => ({ withDbConfigAccess: (handler: unknown) => handler }));
jest.mock("@/lib/platform/collector/tenant-request", () => ({ resolveCollectorTenant: jest.fn() }));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ actorType: "user", actorId: "user_a", organisationId: "org_a" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/platform/governance/inventory", () => ({ getInventory: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

// The register's storage, in memory: profiles by config and key, methodology by organisation.
const mockStore = {
	profiles: new Map<string, Record<string, unknown>>(),
	methodology: new Map<string, Record<string, unknown>>(),
	records: [] as string[],
};
jest.mock("@/lib/platform/governance/ai-systems/store", () => {
	const actual = jest.requireActual("@/lib/platform/governance/ai-systems/store");
	const id = (cfg: string, key: string) => `${cfg}|${key}`;
	const rowOf = (cfg: string, key: string) => mockStore.profiles.get(id(cfg, key));
	const toRow = (patch: Record<string, unknown>) => {
		const { implementationDate, tiering, ...rest } = patch;
		return { ...rest, ...(implementationDate !== undefined ? { implementationDate: implementationDate ? new Date(`${implementationDate}T00:00:00Z`) : null } : {}), ...(tiering !== undefined ? { tiering } : {}) };
	};
	return {
		...actual,
		loadProfile: jest.fn(async (cfg: string, key: string) => (rowOf(cfg, key) ? actual.toProfile(rowOf(cfg, key)) : null)),
		loadProfiles: jest.fn(async (cfg: string) => {
			const out = new Map();
			for (const [k, row] of Array.from(mockStore.profiles.entries())) if (k.startsWith(`${cfg}|`)) out.set(row.assetKey, actual.toProfile(row));
			return out;
		}),
		registerSystem: jest.fn(async (cfg: string, key: string, patch: Record<string, unknown>, userId: string) => {
			if (rowOf(cfg, key)) return null;
			mockStore.records.push(id(cfg, key));
			const row = { assetKey: key, registered: true, ...toRow(patch), createdByUserId: userId, updatedByUserId: userId, updatedAt: new Date() };
			mockStore.profiles.set(id(cfg, key), row);
			const after = actual.toProfile(row);
			return { before: null, after, changed: actual.changedFields(null, after) };
		}),
		saveProfile: jest.fn(async (cfg: string, key: string, patch: Record<string, unknown>, defaults: { kind: string }, userId: string) => {
			const prev = rowOf(cfg, key);
			const before = prev ? actual.toProfile(prev) : null;
			const merged = { ...(prev ?? { assetKey: key, kind: defaults.kind }), ...toRow(patch), ...(patch.tiering ? { tiering: { ...(before?.tiering ?? {}), ...(patch.tiering as object) } } : {}), updatedByUserId: userId, updatedAt: new Date() };
			mockStore.profiles.set(id(cfg, key), merged);
			const after = actual.toProfile(merged);
			return { before, after, changed: actual.changedFields(before, after) };
		}),
		saveOverride: jest.fn(async (cfg: string, key: string, o: { risk: string | null; reason: string }, defaults: { kind: string }, userId: string) => {
			const prev = rowOf(cfg, key);
			const before = prev ? actual.toProfile(prev) : null;
			const merged = { ...(prev ?? { assetKey: key, kind: defaults.kind }), riskOverride: o.risk, riskOverrideReason: o.reason, riskOverrideByUserId: o.risk ? userId : null, riskOverrideAt: o.risk ? new Date() : null };
			mockStore.profiles.set(id(cfg, key), merged);
			const after = actual.toProfile(merged);
			return { before, after, changed: actual.changedFields(before, after) };
		}),
		methodologyForConfig: jest.fn(async (cfg: string) => actual.toMethodology(mockStore.methodology.get(cfg === "cfg_a" ? "org_a" : "org_b") ?? null)),
		organisationOfConfig: jest.fn(async (cfg: string) => (cfg === "cfg_a" ? "org_a" : cfg === "cfg_b" ? "org_b" : null)),
		getMethodology: jest.fn(async (org: string) => actual.toMethodology(mockStore.methodology.get(org) ?? null)),
		saveMethodology: jest.fn(async (org: string, patch: Record<string, unknown>, userId: string) => {
			const before = actual.toMethodology(mockStore.methodology.get(org) ?? null);
			const row = { ...(mockStore.methodology.get(org) ?? {}), ...patch, ...(patch.materialitySetOn ? { materialitySetOn: new Date(`${patch.materialitySetOn}T00:00:00Z`) } : {}), updatedByUserId: userId, updatedAt: new Date() };
			mockStore.methodology.set(org, row);
			return { before, after: actual.toMethodology(row) };
		}),
	};
});

import * as List from "@/app/api/governance/ai-systems/route";
import * as Profile from "@/app/api/governance/ai-systems/profile/route";
import * as Override from "@/app/api/governance/ai-systems/override/route";
import * as Methodology from "@/app/api/governance/ai-systems/methodology/route";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { resolveCollectorTenant } from "@/lib/platform/collector/tenant-request";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { writeAuditEvent } from "@/lib/audit/record";
import { getInventory } from "@/lib/platform/governance/inventory";
import { registerSystem, saveProfile } from "@/lib/platform/governance/ai-systems/store";
import { SYSTEM_ROLES } from "@/lib/rbac/catalog";
import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";

const mocked = <T>(fn: T) => fn as unknown as jest.Mock;
const role = (key: string) => SYSTEM_ROLES.find((r) => r.key === key)!.permissions;
const asPermissions = (permissions: string[] | null, organisationId = "org_a") =>
	mocked(currentPrincipal).mockResolvedValue(
		permissions ? { kind: "user", userId: "user_a", organisationId, roleKey: "custom", permissions: new Set(permissions), organisationPermissions: new Set(permissions) } : null
	);

const asset = (key: string, type: InventoryAsset["type"], patch: Partial<InventoryAsset> = {}): InventoryAsset => ({
	key,
	type,
	name: key.split(":")[1],
	vendor: "",
	active: true,
	firstSeen: null,
	lastSeen: null,
	usage: { responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 },
	people: [],
	machines: [],
	reportedUsers: 0,
	evidence: [],
	approval: "not_covered",
	approvalReason: "nothing_to_check",
	outside: [],
	status: "not_covered",
	decisionExpired: false,
	record: null,
	findings: {},
	related: [],
	...patch,
});

const REGISTERS: Record<string, InventoryAsset[]> = {
	cfg_a: [asset("otel:claims-triage", "application"), asset("model:gpt-5", "model"), asset("vendor:verisk", "vendor")],
	cfg_b: [asset("otel:secret-b-app", "application"), asset("vendor:other-b", "vendor")],
};
const report = (tenantId: string) => ({ assets: REGISTERS[tenantId] ?? [] }) as unknown as InventoryReport;

const url = (path: string) => `http://localhost${path}`;
const get = (path: string) => new Request(url(path), { method: "GET" });
const send = (method: string, path: string, body: string) => new Request(url(path), { method, headers: { "Content-Type": "application/json" }, body });
const events = () => mocked(writeAuditEvent).mock.calls.map(([event]) => event);
const specific = (prefix: string) => events().filter((e) => String(e.action).startsWith(prefix));

const scoringBody = {
	kind: "model",
	name: "Auto pricing GLM v3",
	description: "Rates personal auto",
	productionStatus: "production",
	operationAreas: ["ratemaking", "premium_quotes_discounts"],
	modelTypes: ["glm"],
	decisionRole: "automate",
	directConsumerImpact: true,
	materialFinancialImpact: true,
	vendorKey: "vendor:verisk",
};

beforeEach(() => {
	jest.clearAllMocks();
	mockStore.profiles.clear();
	mockStore.methodology.clear();
	mockStore.records = [];
	asPermissions(["*"]);
	mocked(resolveCollectorTenant).mockResolvedValue([null, "cfg_a"]);
	mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_a", databaseConfigId: "cfg_a" }]);
	mocked(getInventory).mockImplementation(async (tenantId: string) => report(tenantId));
});

describe("POST /api/governance/ai-systems (register by hand)", () => {
	it("answers 401 to a caller who is not signed in and 403 to a role that may not maintain the inventory", async () => {
		asPermissions(null);
		expect((await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify(scoringBody)))).status).toBe(401);
		for (const key of ["viewer", "member", "analyst"]) {
			asPermissions(role(key));
			expect((await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify(scoringBody)))).status).toBe(403);
		}
		expect(registerSystem).not.toHaveBeenCalled();
	});

	it("answers 400 for malformed JSON and for values it does not know", async () => {
		const post = (body: string) => List.POST(send("POST", "/api/governance/ai-systems", body));
		expect((await post("{not json")).status).toBe(400);
		for (const bad of [
			{ ...scoringBody, kind: "widget" },
			{ ...scoringBody, name: "  " },
			{ ...scoringBody, name: "!!!" },
			{ ...scoringBody, operationAreas: ["astrology"] },
			{ ...scoringBody, modelTypes: "glm" },
			{ ...scoringBody, decisionRole: "decide" },
			{ ...scoringBody, directConsumerImpact: "yes" },
			{ ...scoringBody, implementationDate: "2026-13-01" },
			{ ...scoringBody, vendorKey: "tool:cursor" },
			{ ...scoringBody, tiering: { autonomy: "total" } },
			{ ...scoringBody, tiering: { financialExposure: -5 } },
			{ ...scoringBody, residualRisk: "low" },
		]) {
			expect((await post(JSON.stringify(bad))).status).toBe(400);
		}
		expect(registerSystem).not.toHaveBeenCalled();
	});

	it("registers in the caller's own config, whatever the body names, and audits choices without the text", async () => {
		asPermissions(role("compliance"));
		const response = await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify({ ...scoringBody, databaseConfigId: "cfg_b" })));
		expect(response.status).toBe(201);
		const { data } = await response.json();
		expect(data.key).toBe("model:auto-pricing-glm-v3");
		expect(data.profile).toEqual(expect.objectContaining({ registered: true, kind: "model", modelTypes: ["glm"], operationAreas: ["premium_quotes_discounts", "ratemaking"] }));
		expect(data.profile.inherent.tier).toBe("high");
		expect(registerSystem).toHaveBeenCalledWith("cfg_a", "model:auto-pricing-glm-v3", expect.anything(), "user_a");
		const [event] = specific("ai_system.register");
		expect(event).toEqual(expect.objectContaining({ category: "change", targetId: "model:auto-pricing-glm-v3", metadata: expect.objectContaining({ tenantId: "cfg_a", kind: "model", inherentRisk: "high" }) }));
		expect(JSON.stringify(event)).not.toContain("Rates personal auto");
		// withAudit records the change as well.
		expect(events().some((e) => e.action === "governance.ai-systems.create")).toBe(true);
	});

	it("refuses a second registration of the same name with 409", async () => {
		expect((await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify(scoringBody)))).status).toBe(201);
		const again = await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify({ ...scoringBody, name: "auto pricing glm v3" })));
		expect(again.status).toBe(409);
	});

	it("refuses a vendor or parent system from another environment", async () => {
		const response = await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify({ ...scoringBody, vendorKey: "vendor:other-b" })));
		expect(response.status).toBe(400);
		const parent = await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify({ ...scoringBody, parentKey: "otel:secret-b-app" })));
		expect(parent.status).toBe(400);
		const own = await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify({ ...scoringBody, parentKey: "otel:claims-triage" })));
		expect(own.status).toBe(201);
	});
});

describe("GET /api/governance/ai-systems", () => {
	it("needs inventory.read, lists only the caller's register, and filters by tier", async () => {
		asPermissions(["metrics.read"]);
		expect((await List.GET(get("/api/governance/ai-systems"))).status).toBe(403);
		asPermissions(["*"]);
		await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify(scoringBody)));
		mocked(requireCollectorSession).mockResolvedValue([null, { userId: "user_b", databaseConfigId: "cfg_b" }]);
		await List.POST(send("POST", "/api/governance/ai-systems", JSON.stringify({ kind: "system", name: "B chatbot", decisionRole: "support", directConsumerImpact: false, materialFinancialImpact: false })));

		asPermissions(role("viewer"));
		const { data } = await (await List.GET(get("/api/governance/ai-systems?databaseConfigId=cfg_b"))).json();
		expect(data.systems.map((s: { assetKey: string }) => s.assetKey)).toEqual(["model:auto-pricing-glm-v3"]);
		const high = await (await List.GET(get("/api/governance/ai-systems?tier=high"))).json();
		expect(high.data.systems).toHaveLength(1);
		const low = await (await List.GET(get("/api/governance/ai-systems?tier=low"))).json();
		expect(low.data.systems).toHaveLength(0);
		expect((await List.GET(get("/api/governance/ai-systems?tier=extreme"))).status).toBe(400);
	});
});

describe("GET and PUT /api/governance/ai-systems/profile", () => {
	it("reads a discovered asset's empty profile, and 404s another environment's key", async () => {
		asPermissions(role("viewer"));
		const response = await Profile.GET(get("/api/governance/ai-systems/profile?key=otel%3Aclaims-triage"));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.recorded).toBe(false);
		expect(data.canManage).toBe(false);
		expect(data.profile.inherent.tier).toBeNull();
		expect(data.options.vendors.map((v: { key: string }) => v.key)).toEqual(["vendor:verisk"]);
		expect((await Profile.GET(get("/api/governance/ai-systems/profile?key=otel%3Asecret-b-app"))).status).toBe(404);
		expect((await Profile.GET(get("/api/governance/ai-systems/profile?key=nonsense"))).status).toBe(400);
	});

	it("refuses a role without inventory.manage, malformed JSON and an unknown key", async () => {
		const put = (body: string) => Profile.PUT(send("PUT", "/api/governance/ai-systems/profile", body));
		asPermissions(role("viewer"));
		expect((await put(JSON.stringify({ key: "otel:claims-triage", decisionRole: "augment" }))).status).toBe(403);
		asPermissions(role("compliance"));
		expect((await put("{oops")).status).toBe(400);
		expect((await put(JSON.stringify({ key: "otel:claims-triage" }))).status).toBe(400);
		expect((await put(JSON.stringify({ key: "otel:claims-triage", productionStatus: "live" }))).status).toBe(400);
		expect((await put(JSON.stringify({ key: "otel:secret-b-app", decisionRole: "augment" }))).status).toBe(404);
		expect(saveProfile).not.toHaveBeenCalled();
	});

	it("records the NAIC fields for a discovered asset and audits the tiers, not the text", async () => {
		asPermissions(role("compliance"));
		const body = {
			key: "otel:claims-triage",
			operationAreas: ["claims"],
			modelTypes: ["generative", "agentic"],
			agenticActions: "Assigns adjusters",
			decisionRole: "augment",
			directConsumerImpact: true,
			consumerImpactDetail: "Routes claims to fast track",
			materialFinancialImpact: false,
			tiering: { autonomy: "bounded", volume: "high", dataSensitivity: "consumer" },
			databaseConfigId: "cfg_b",
		};
		const response = await Profile.PUT(send("PUT", "/api/governance/ai-systems/profile", JSON.stringify(body)));
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(saveProfile).toHaveBeenCalledWith("cfg_a", "otel:claims-triage", expect.anything(), { kind: "system" }, "user_a");
		expect(data.profile.inherent.tier).toBe("high");
		const [event] = specific("ai_system.profile.update");
		expect(event.metadata).toEqual(expect.objectContaining({ inherentRisk: "high", previousInherentRisk: null }));
		expect(JSON.stringify(event)).not.toMatch(/Assigns adjusters|fast track/);
	});

	it("refuses a residual risk without its rationale", async () => {
		const response = await Profile.PUT(send("PUT", "/api/governance/ai-systems/profile", JSON.stringify({ key: "otel:claims-triage", residualRisk: "low" })));
		expect(response.status).toBe(400);
		const ok = await Profile.PUT(send("PUT", "/api/governance/ai-systems/profile", JSON.stringify({ key: "otel:claims-triage", residualRisk: "low", residualRationale: "Human review of every denial" })));
		expect(ok.status).toBe(200);
	});
});

describe("PUT /api/governance/ai-systems/override", () => {
	const put = (body: unknown) => Override.PUT(send("PUT", "/api/governance/ai-systems/override", typeof body === "string" ? body : JSON.stringify(body)));

	it("needs inventory.manage, a reason, a known tier and a key in this environment", async () => {
		asPermissions(role("analyst"));
		expect((await put({ key: "otel:claims-triage", risk: "high", reason: "Board decision" })).status).toBe(403);
		asPermissions(role("compliance"));
		expect((await put("{")).status).toBe(400);
		expect((await put({ key: "otel:claims-triage", risk: "high" })).status).toBe(400);
		expect((await put({ key: "otel:claims-triage", risk: "severe", reason: "x" })).status).toBe(400);
		expect((await put({ key: "otel:secret-b-app", risk: "high", reason: "x" })).status).toBe(404);
	});

	it("sets and clears the tier, audited with the computed tier beside it and without the reason", async () => {
		asPermissions(role("compliance"));
		const set = await put({ key: "otel:claims-triage", risk: "high", reason: "Regulator asked us to treat it as high" });
		expect(set.status).toBe(200);
		const { data } = await set.json();
		expect(data.profile.effectiveRisk).toBe("high");
		expect(data.profile.riskOverrideByUserId).toBe("user_a");
		const cleared = await (await put({ key: "otel:claims-triage", risk: null })).json();
		expect(cleared.data.profile.riskOverride).toBeNull();
		const audited = specific("ai_system.risk_override");
		expect(audited.map((e) => e.action)).toEqual(["ai_system.risk_override.set", "ai_system.risk_override.clear"]);
		expect(audited[0].metadata).toEqual(expect.objectContaining({ riskOverride: "high", previousRiskOverride: null, inherentRisk: null, reasonGiven: true }));
		expect(JSON.stringify(audited)).not.toContain("Regulator asked");
	});
});

describe("GET and PUT /api/governance/ai-systems/methodology", () => {
	const put = (body: unknown) => Methodology.PUT(send("PUT", "/api/governance/ai-systems/methodology", typeof body === "string" ? body : JSON.stringify(body)));

	it("is the caller's organization's, and refuses a caller placed in another organization", async () => {
		mockStore.methodology.set("org_b", { materialityAmount: 999, materialityCurrency: "EUR" });
		const { data } = await (await Methodology.GET(get("/api/governance/ai-systems/methodology"))).json();
		expect(data.methodology.materialityAmount).toBeNull();
		asPermissions(["*"], "org_b");
		expect((await Methodology.GET(get("/api/governance/ai-systems/methodology"))).status).toBe(403);
	});

	it("validates and saves the threshold, and audits the amount but not the text", async () => {
		expect((await put("{")).status).toBe(400);
		expect((await put({ materialityAmount: -1 })).status).toBe(400);
		expect((await put({ materialityCurrency: "dollars" })).status).toBe(400);
		expect((await put({ materialitySetOn: "yesterday" })).status).toBe(400);
		expect((await put({})).status).toBe(400);
		asPermissions(role("viewer"));
		expect((await put({ materialityAmount: 5_000_000 })).status).toBe(403);
		asPermissions(role("compliance"));
		const response = await put({ materialityAmount: "5,000,000", materialityCurrency: "usd", materialityBasis: "1% of surplus", materialitySetBy: "Audit committee", materialitySetOn: "2026-09-30", riskCriteria: "Consumer impact first" });
		expect(response.status).toBe(200);
		const { data } = await response.json();
		expect(data.methodology).toEqual(expect.objectContaining({ materialityAmount: 5_000_000, materialityCurrency: "USD", materialitySetOn: "2026-09-30" }));
		const [event] = specific("ai_system.methodology.update");
		expect(event).toEqual(expect.objectContaining({ targetType: "organisation", targetId: "org_a", metadata: expect.objectContaining({ materialityAmount: 5_000_000, previousMaterialityAmount: null }) }));
		expect(JSON.stringify(event)).not.toMatch(/surplus|Audit committee|Consumer impact first/);
	});

	it("uses the threshold to decide financial materiality in the tier", async () => {
		await put({ materialityAmount: 1_000_000 });
		const body = { key: "otel:claims-triage", decisionRole: "support", directConsumerImpact: false, materialFinancialImpact: false, tiering: { financialExposure: 2_000_000 } };
		const { data } = await (await Profile.PUT(send("PUT", "/api/governance/ai-systems/profile", JSON.stringify(body)))).json();
		expect(data.profile.inherent.material).toEqual({ value: true, basis: "threshold" });
	});
});
