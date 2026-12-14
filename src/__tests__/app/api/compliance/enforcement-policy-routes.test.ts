/**
 * @jest-environment node
 */
// SHIELD: central policy — the enforcement policy routes as deployed
// (permission checks and the audit wrapper included), the device policy and
// hosted proxy reading the effective policy, and an older client changing
// enforcement through /api/collector/policy. Only the signed-in principal,
// the session, storage, the audit store and the licence are replaced.

const { createEnforcementDb } = require("../../../fixtures/enforcement-db");
let mockDb = createEnforcementDb();
// SHIELD: collector protection — no rules, decoys off.
jest.mock("@/lib/platform/collector/protection-store", () => ({ getProtection: jest.fn(async () => ({ rules: [], canary: { enabled: false, presets: [], envPaths: [] }, updatedAt: null })) }));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));
let principal: unknown = null;
jest.mock("@/lib/rbac/permissions", () => ({
	...jest.requireActual("@/lib/rbac/permissions"),
	currentPrincipal: jest.fn(async () => principal),
}));
jest.mock("@/lib/audit/record", () => ({
	...jest.requireActual("@/lib/audit/record"),
	resolveActor: jest.fn(async () => ({ userId: "u1", organisationId: "org-1" })),
	writeAuditEvent: jest.fn(async () => undefined),
}));
jest.mock("@/lib/offboarding/read-only", () => ({ refuseWhenReadOnly: jest.fn(async () => null) }));
let mockReadOnly = false;
jest.mock("@/lib/licensing/status", () => ({
	licenseRequired: jest.fn(() => mockReadOnly),
	licenseAllowsChange: jest.fn(async () => (mockReadOnly ? { allowed: false, reason: "read_only" } : { allowed: true })),
}));
jest.mock("@/lib/platform/collector/session", () => ({ requireCollectorSession: jest.fn() }));
jest.mock("@/lib/platform/collector/enrollment", () => ({
	...jest.requireActual("@/lib/platform/collector/enrollment"),
	authenticateCollector: jest.fn(),
}));
jest.mock("@/lib/platform/collector/policy", () => ({
	...jest.requireActual("@/lib/platform/collector/policy"),
	getGuardFingerprintKey: jest.fn(async () => "fingerprint-key"),
}));
jest.mock("@/lib/platform/sequence-policies/store", () => ({ devicePolicyPayload: jest.fn(async () => undefined) }));
jest.mock("@/lib/budgets/data-policy-service", () => ({ dataPolicySettingsFor: jest.fn(async () => null), resetDataPolicyCache: jest.fn() }));

import { GET as ORG_GET, PUT as ORG_PUT } from "@/app/api/compliance/enforcement-policy/route";
import { DELETE as ENV_DELETE, GET as ENV_GET, PUT as ENV_PUT } from "@/app/api/compliance/enforcement-policy/environment/route";
import { PUT as LEGACY_PUT } from "@/app/api/collector/policy/route";
import { GET as DEVICE_POLICY } from "@/app/api/collector/device/policy/route";
import { writeAuditEvent } from "@/lib/audit/record";
import { requireCollectorSession } from "@/lib/platform/collector/session";
import { authenticateCollector, COLLECTOR_TOKEN_HEADER } from "@/lib/platform/collector/enrollment";
import { hostedProxyPolicy } from "@/lib/platform/collector/hosted-proxy";
import { collectorPolicyFromRow, levelsOf } from "@/lib/platform/collector/policy-model";
import { AI_WEB_HOSTS } from "@/lib/platform/collector/ai-guard";
import { devicePolicyVersion } from "@/lib/platform/collector/device-policy";
import { DEFAULT_ENFORCEMENT_SETTINGS } from "@/lib/platform/collector/enforcement-settings";
import { LICENSE_READ_ONLY_CODE } from "@/lib/licensing/enforcement";

const STRICT_ROW = {
	browsingLevel: "domains",
	netObserve: true,
	fingerprintKeys: false,
	agentGuard: "block",
	agentGuardFiles: false,
	guardFailClosed: true,
	editRules: JSON.stringify([{ paths: ["infra/**"], action: "block", autoAcceptOnly: false, reason: "infra" }]),
	editCostPatterns: "warn",
	contentCapture: "metadata_only",
	injectionMode: "block",
	gatewayInjectionMode: "warn",
	injectionLlmCheck: false,
	aiGuard: "warn",
	aiGuardKinds: JSON.stringify({ private_key: "block", email: "mask" }),
	aiTools: JSON.stringify({ deepseek: "block", default: "warn" }),
	aiWarnOverride: false,
};

const member = (permissions: string[], organisationId = "org-1") => ({
	kind: "user",
	userId: "u1",
	organisationId,
	roleKey: "custom",
	permissions: new Set(permissions),
});
const ADMIN = ["policies.read", "policies.manage", "collector.read", "collector.policy"];

const req = (path: string, method: string, body?: unknown, raw?: string) =>
	new Request(`http://localhost${path}`, {
		method,
		headers: { "content-type": "application/json" },
		body: method === "GET" || method === "DELETE" ? undefined : raw ?? JSON.stringify(body),
	});
const ORG_PATH = "/api/compliance/enforcement-policy";
const ENV_PATH = "/api/compliance/enforcement-policy/environment";
const audited = () => (writeAuditEvent as jest.Mock).mock.calls.map(([record]) => record);

beforeEach(() => {
	jest.clearAllMocks();
	mockDb = createEnforcementDb();
	mockReadOnly = false;
	mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1), projectName: "Web" });
	mockDb.addConfig({ id: "stage", environment: "staging", createdAt: new Date(2), projectName: "Web" });
	mockDb.addConfig({ id: "other-org", organisationId: "org-2", createdAt: new Date(3) });
	mockDb.addCollectorPolicy({ databaseConfigId: "prod", ...STRICT_ROW });
	mockDb.addCollectorPolicy({ databaseConfigId: "stage", ...STRICT_ROW });
	principal = member(ADMIN);
	(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "stage" }]);
});

describe("GET the organization policy", () => {
	it("makes it from the environments' rows and says who may change it", async () => {
		const res = await ORG_GET(req(ORG_PATH, "GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.settings["sensitive.all.default"]).toBe("warn");
		expect(body.settings["sensitive.coding_agents.default"]).toBe("block");
		expect(body.canEdit).toBe(true);
		expect(body.environments.map((e: { databaseConfigId: string }) => e.databaseConfigId)).toEqual(["prod", "stage"]);
	});

	it("lets a viewer read it but not change it", async () => {
		principal = member(["policies.read"]);
		const res = await ORG_GET(req(ORG_PATH, "GET"));
		expect(res.status).toBe(200);
		expect((await res.json()).canEdit).toBe(false);
	});

	it("refuses someone without View agent policies", async () => {
		principal = member(["collector.read"]);
		expect((await ORG_GET(req(ORG_PATH, "GET"))).status).toBe(403);
	});
});

describe("PUT the organization policy", () => {
	const next = { ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.default": "block", "sensitive.coding_agents.default": "warn" };

	it.each([
		["only Manage agent policies", ["policies.read", "policies.manage"]],
		["only Change what is collected", ["policies.read", "collector.policy"]],
	])("needs both permissions: refuses %s", async (_label, permissions) => {
		principal = member(permissions);
		const res = await ORG_PUT(req(ORG_PATH, "PUT", { settings: next }));
		expect(res.status).toBe(403);
		expect(mockDb.enforcementPolicy.update).not.toHaveBeenCalled();
	});

	it.each([
		["malformed JSON", undefined, "{nope"],
		["no settings", {}, undefined],
		["an unknown key", { settings: { ...next, nope: 1 } }, undefined],
		["mask for coding agents", { settings: { ...next, "sensitive.coding_agents.ssn": "mask" } }, undefined],
		["a missing required key", { settings: { "sensitive.all.default": "warn" } }, undefined],
		["a bad vendor", { settings: { ...next, "aiTools.Not A Slug": "block" } }, undefined],
	])("returns 400 for %s and saves nothing", async (_label, body, raw) => {
		const res = await ORG_PUT(req(ORG_PATH, "PUT", body, raw));
		expect(res.status).toBe(400);
		expect(mockDb.enforcementPolicy.update).not.toHaveBeenCalled();
	});

	it("saves it, reaches every environment and records what changed, before and after", async () => {
		const res = await ORG_PUT(req(ORG_PATH, "PUT", { settings: next }));
		expect(res.status).toBe(200);
		expect(mockDb.state.collectorPolicy.get("prod")).toMatchObject({ aiGuard: "block", agentGuard: "warn" });
		const record = audited().find((r) => r.action === "compliance.enforcement_policy.update");
		expect(record).toBeTruthy();
		expect(record.targetId).toBe("org-1");
		expect(record.metadata.changes["sensitive.all.default"]).toEqual({ before: "warn", after: "block" });
		expect(record.metadata.changes["sensitive.coding_agents.default"]).toEqual({ before: "block", after: "warn" });
	});

	it("is refused while a self-hosted license is read-only", async () => {
		mockReadOnly = true;
		const res = await ORG_PUT(req(ORG_PATH, "PUT", { settings: next }));
		expect(res.status).toBe(403);
		expect((await res.json()).code).toBe(LICENSE_READ_ONLY_CODE);
		expect(mockDb.enforcementPolicy.update).not.toHaveBeenCalled();
	});
});

describe("the current environment's overrides", () => {
	it("GET shows the organization's settings, the overrides and what applies", async () => {
		const res = await ENV_GET(req(ENV_PATH, "GET"));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body).toMatchObject({ databaseConfigId: "stage", environment: "staging", project: { name: "Web" }, overrides: {} });
		expect(body.view.aiGuard).toBe("warn");
	});

	it("refuses an environment of another organization", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "other-org" }]);
		expect((await ENV_GET(req(ENV_PATH, "GET"))).status).toBe(403);
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { injectionMode: "off" } }))).status).toBe(403);
		expect(mockDb.enforcementPolicyOverride.upsert).not.toHaveBeenCalled();
	});

	it("PUT validates, saves only this environment and audits the change", async () => {
		expect((await ENV_PUT(req(ENV_PATH, "PUT", undefined, "{bad"))).status).toBe(400);
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { "sensitive.coding_agents.default": "mask" } }))).status).toBe(400);
		const res = await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { "sensitive.proxy.default": "block" } }));
		expect(res.status).toBe(200);
		const body = await res.json();
		expect(body.view.proxyGuard).toBe("block");
		expect(body.view.aiGuard).toBe("warn");
		expect(mockDb.state.overrides.has("prod")).toBe(false);
		const record = audited().find((r) => r.action === "compliance.enforcement_policy.override.update");
		expect(record.metadata).toMatchObject({ organisationId: "org-1", tenantId: "stage", changes: { "sensitive.proxy.default": { before: null, after: "block" } } });
	});

	it("DELETE removes every override", async () => {
		await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { injectionMode: "off" } }));
		const res = await ENV_DELETE(req(ENV_PATH, "DELETE"));
		expect(res.status).toBe(200);
		expect((await res.json()).overrides).toEqual({});
		expect(mockDb.state.overrides.has("stage")).toBe(false);
		expect(audited().some((r) => r.action === "compliance.enforcement_policy.override.delete")).toBe(true);
	});

	it("PUT and DELETE need both permissions", async () => {
		principal = member(["policies.read", "policies.manage"]);
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: {} }))).status).toBe(403);
		expect((await ENV_DELETE(req(ENV_PATH, "DELETE"))).status).toBe(403);
	});
});

describe("the device policy keeps its shape", () => {
	const device = async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ databaseConfigId: "prod" });
		const res = await DEVICE_POLICY(new Request("http://localhost/api/collector/device/policy", { headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
		return res.json();
	};

	it("answers a migrated environment with every field it had, unchanged, plus the new ones", async () => {
		const body = await device();
		// What the route answered before the enforcement policy existed.
		const legacy = collectorPolicyFromRow(STRICT_ROW as never);
		const { version, guardFingerprintKey, proxyGuard, proxyGuardKinds, agentGuardKinds, approvedModelsMode, dataRetention, aiAccountEmails, customAiHosts, fileUploadScan, fileUploadUninspectable, personalAiAccounts, companyAccounts, guardManaged, guardMaxAgeHours, customDataKinds, collectorRules, ...rest } = body;
		// SHIELD: collector protection — no collector rules.
		expect(collectorRules).toEqual([]);
		// SHIELD: Shield Protect — a fail-closed guard is managed enforcement with a 72-hour freshness window.
		expect(guardManaged).toBe(true);
		expect(guardMaxAgeHours).toBe(72);
		// SHIELD: company AI accounts only — off, so no company accounts are sent.
		expect(personalAiAccounts).toBe("off");
		expect(companyAccounts).toBeUndefined();
		// SHIELD: custom AI hosts and file uploads — none added; files checked; unreadable files allowed.
		expect(customAiHosts).toEqual([]);
		// SHIELD: custom data kinds — none defined.
		expect(customDataKinds).toEqual([]);
		expect(fileUploadScan).toBe(true);
		expect(fileUploadUninspectable).toBe("off");
		expect(rest).toEqual({ ...legacy, people: {}, aiHosts: AI_WEB_HOSTS });
		// SHIELD: AI account identity — the new field; off while the setting cannot be read.
		expect(aiAccountEmails).toBe(false);
		// SHIELD: data retention — the new field; nothing stored by default.
		// SHIELD: activity provenance — storeActions rides with it (off here: the
		// setting is unreadable in this test, so the strictest applies).
		expect(dataRetention).toEqual({ storeContent: false, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: false, maskPii: true, keepKinds: [] });
		// Nothing enforced the approved list before: a migrated environment does not start now.
		expect(approvedModelsMode).toBe("off");
		expect(guardFingerprintKey).toBe("fingerprint-key");
		expect(proxyGuard).toBe("warn");
		expect(proxyGuardKinds).toEqual({ private_key: "block", email: "mask" });
		expect(agentGuardKinds).toMatchObject({ api_key: "block", ssn: "block", email: "off", ip_address: "off" });
		// The version is still the hash of the view without the key.
		const { guardFingerprintKey: _k, version: _v, ...view } = body;
		void _k;
		void _v;
		expect(version).toBe(devicePolicyVersion(view));
		expect(levelsOf(legacy)).toEqual({ browsing: "domains", network: "connections", contentCapture: "metadata_only", aiSoftware: "on" });
	});

	it("follows an organization change and an environment override", async () => {
		await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.default": "block" } }));
		const first = await device();
		expect(first.aiGuard).toBe("block");
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "prod" }]);
		await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { "sensitive.browser.default": "mask" } }));
		const second = await device();
		expect(second.aiGuard).toBe("mask");
		expect(second.proxyGuard).toBe("block");
		expect(second.version).not.toBe(first.version);
	});
});

describe("the hosted proxy", () => {
	it("is handed the AI proxy channel of the effective policy", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "prod" }]);
		await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { "sensitive.proxy.default": "block", "sensitive.proxy.email": "off" } }));
		const policy = await hostedProxyPolicy("prod");
		expect(policy.aiGuard).toBe("block");
		expect(policy.aiGuardKinds).toEqual({ private_key: "block", email: "off" });
		expect(policy.aiTools).toEqual({ deepseek: "block", default: "warn" });
		expect(policy.guardFailClosed).toBe(true);
	});

	// SHIELD: custom data kinds — the hosted proxy gets each kind with its proxy action.
	it("hands the hosted proxy the organization's own kinds with the proxy's action", async () => {
		(requireCollectorSession as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "prod" }]);
		const employee = { id: "employee_id", name: "Employee ID", match: { type: "masks", masks: ["EMP-######"] } };
		await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { customDataKinds: [employee], "sensitive.proxy.custom_employee_id": "mask" } }));
		const policy = await hostedProxyPolicy("prod");
		expect(policy.customDataKinds).toEqual([{ ...employee, actions: { proxy: "mask" } }]);
		// The built-in actions are unchanged by it.
		expect(policy.aiGuardKinds).not.toHaveProperty("custom_employee_id");
	});

	it("keeps the version it had for a migrated environment", async () => {
		const policy = await hostedProxyPolicy("prod");
		const legacy = collectorPolicyFromRow(STRICT_ROW as never);
		expect(policy.version).toBe(
			devicePolicyVersion({ aiGuard: legacy.aiGuard, aiGuardKinds: legacy.aiGuardKinds, aiTools: legacy.aiTools, guardFailClosed: legacy.guardFailClosed, scope: "hosted-proxy" })
		);
	});
});

describe("an older client changing enforcement on /api/collector/policy", () => {
	const legacyBody = { browsing: "domains", netObserve: true, aiGuard: "block" };

	it("changes this environment's override, not the organization's policy", async () => {
		const res = await LEGACY_PUT(req("/api/collector/policy", "PUT", legacyBody));
		expect(res.status).toBe(200);
		expect((await res.json()).aiGuard).toBe("block");
		expect(mockDb.state.overrides.get("stage")).toBeTruthy();
		const stage = JSON.parse(mockDb.state.overrides.get("stage").overrides);
		expect(stage["sensitive.browser.default"]).toBe("block");
		expect(stage["sensitive.proxy.default"]).toBe("block");
		const org = await (await ORG_GET(req(ORG_PATH, "GET"))).json();
		expect(org.settings["sensitive.all.default"]).toBe("warn");
	});

	it("needs Manage agent policies for an enforcement change", async () => {
		principal = member(["collector.read", "collector.policy"]);
		const res = await LEGACY_PUT(req("/api/collector/policy", "PUT", legacyBody));
		expect(res.status).toBe(403);
		expect(mockDb.state.overrides.has("stage")).toBe(false);
	});

	it("saves collection levels alone with only Change what is collected", async () => {
		principal = member(["collector.read", "collector.policy"]);
		const res = await LEGACY_PUT(req("/api/collector/policy", "PUT", { browsing: "full", netObserve: false }));
		expect(res.status).toBe(200);
		expect(mockDb.state.collectorPolicy.get("stage")).toMatchObject({ browsingLevel: "full", aiGuard: "warn", agentGuard: "block" });
		expect(mockDb.state.overrides.has("stage")).toBe(false);
	});
});

// SHIELD: custom AI hosts and file uploads — the organisation's own AI sites
// and upload settings: validated and audited like every setting, optional for
// API clients that predate them, and handed to browsers as extra AI sites.
describe("custom AI hosts and file uploads", () => {
	const base = { ...DEFAULT_ENFORCEMENT_SETTINGS };
	const device = async (databaseConfigId = "stage") => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ databaseConfigId });
		const res = await DEVICE_POLICY(new Request("http://localhost/api/collector/device/policy", { headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
		return res.json();
	};

	it("accepts a complete policy without the new keys, as API clients written before them send it", async () => {
		expect((await ORG_PUT(req(ORG_PATH, "PUT", { settings: base }))).status).toBe(200);
	});

	it.each([
		["a scheme", "https://ai.corp.example.com", "without http"],
		["a path", "ai.corp.example.com/chat", "without a path"],
		["a port", "ai.corp.example.com:8443", "without a port"],
		["a wildcard in the middle", "ai.*.example.com", "wildcard"],
		["a public suffix", "*.com", "full host name"],
		["a two-level public suffix", "*.co.uk", "anyone can register"],
		["shared hosting", "*.github.io", "anyone can register"],
		["a built-in AI tool", "chat.openai.com", "already in the list"],
		["a domain covering a built-in tool", "*.google.com", "already in the list"],
	])("refuses %s with 400 and says why", async (_label, host, phrase) => {
		const res = await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, customAiHosts: [{ host, action: "allow" }] } }));
		expect(res.status).toBe(400);
		const body = await res.json();
		expect(body.key).toBe("customAiHosts");
		expect(body.err).toContain(phrase);
		expect(mockDb.enforcementPolicy.update).not.toHaveBeenCalled();
	});

	it.each([
		["not a list", "ai.corp.example.com"],
		["an unknown action", [{ host: "ai.corp.example.com", action: "allow-ish" }]],
		["an extra field", [{ host: "ai.corp.example.com", action: "allow", script: "x" }]],
		["the same host twice", [{ host: "ai.corp.example.com", action: "allow" }, { host: "*.ai.corp.example.com", action: "block" }]],
		["too many hosts", Array.from({ length: 51 }, (_, i) => ({ host: `ai${i}.corp.example.com`, action: "allow" }))],
		["a bad upload level", undefined],
	])("refuses %s", async (label, customAiHosts) => {
		const settings = label === "a bad upload level" ? { ...base, fileUploadUninspectable: "mask" } : { ...base, customAiHosts };
		expect((await ORG_PUT(req(ORG_PATH, "PUT", { settings }))).status).toBe(400);
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: settings }))).status).toBe(400);
	});

	it("needs both permissions to change them", async () => {
		principal = member(["policies.read", "policies.manage"]);
		const res = await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, customAiHosts: [{ host: "ai.corp.example.com", action: "allow" }] } }));
		expect(res.status).toBe(403);
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { fileUploadUninspectable: "block" } }))).status).toBe(403);
	});

	it("saves them normalized, audits before and after, and hands browsers the sites with their actions", async () => {
		const customAiHosts = [
			{ host: " AI.Corp.Example.com. ", action: "allow" },
			{ host: "*.labs.example.org", action: "warn" },
			{ host: "chat.unlisted-ai.example", action: "block" },
		];
		const res = await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, "aiTools.default": "block", customAiHosts, fileUploadUninspectable: "warn" } }));
		expect(res.status).toBe(200);
		const saved = (await res.json()).settings;
		expect(saved.customAiHosts).toEqual([
			{ host: "ai.corp.example.com", action: "allow" },
			{ host: "*.labs.example.org", action: "warn" },
			{ host: "chat.unlisted-ai.example", action: "block" },
		]);
		const record = audited().find((r) => r.action === "compliance.enforcement_policy.update");
		expect(record.metadata.changes.customAiHosts).toEqual({ before: null, after: saved.customAiHosts });
		expect(record.metadata.changes.fileUploadUninspectable).toEqual({ before: null, after: "warn" });

		const policy = await device();
		// Prompt protection on every site that is not blocked.
		expect(policy.customAiHosts).toEqual(["ai.corp.example.com", "labs.example.org"]);
		expect(policy.fileUploadScan).toBe(true);
		expect(policy.fileUploadUninspectable).toBe("warn");
		// One vendor per site, with its own action, beside the built-in sites.
		const vendorOf = (host: string) => Object.keys(policy.aiHosts).find((v) => policy.aiHosts[v].includes(host))!;
		for (const [host, action] of [["ai.corp.example.com", "allow"], ["labs.example.org", "warn"], ["chat.unlisted-ai.example", "block"]]) {
			const vendor = vendorOf(host);
			expect(vendor).toMatch(/^custom-[0-9a-f]{8}$/);
			expect(policy.aiTools[vendor]).toBe(action);
		}
		for (const [vendor, hosts] of Object.entries(AI_WEB_HOSTS)) expect(policy.aiHosts[vendor]).toEqual(hosts);
		// An allowed internal portal stays open under a block-everything-else default.
		expect(policy.aiTools.default).toBe("block");
	});

	it("an environment may replace the list for itself only", async () => {
		await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, customAiHosts: [{ host: "ai.corp.example.com", action: "allow" }] } }));
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { customAiHosts: [{ host: "staging-ai.corp.example.com", action: "warn" }] } }))).status).toBe(200);
		expect((await device("stage")).customAiHosts).toEqual(["staging-ai.corp.example.com"]);
		expect((await device("prod")).customAiHosts).toEqual(["ai.corp.example.com"]);
	});
});

// SHIELD: company AI accounts only — the setting, and what the device policy
// hands clients to classify an account by.
describe("company AI accounts only", () => {
	const base = { ...DEFAULT_ENFORCEMENT_SETTINGS };
	const ORG_UUID = "5b1f0c2e-7a4d-4e8b-9c1a-3d2e4f5a6b70";
	const WS_UUID = "0d8a5f7e-2b1c-4d3e-8f9a-1b2c3d4e5f60";
	const device = async () => {
		(authenticateCollector as jest.Mock).mockResolvedValue({ databaseConfigId: "prod" });
		const res = await DEVICE_POLICY(new Request("http://localhost/api/collector/device/policy", { headers: { [COLLECTOR_TOKEN_HEADER]: "t" } }));
		return res.json();
	};
	const withAccountSettings = (row: Record<string, unknown>) => {
		mockDb.aiAccountSettings = {
			findUnique: jest.fn(async () => ({ captureEmails: true, storePersonalEmails: false, anthropicOrgIds: [], chatgptWorkspaceIds: [], cursorTeamIds: [], emailDomains: [], ...row })),
		};
	};

	it("refuses mask, which an account cannot be", async () => {
		expect((await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, personalAiAccounts: "mask" } }))).status).toBe(400);
		expect((await ENV_PUT(req(ENV_PATH, "PUT", { overrides: { personalAiAccounts: "mask" } }))).status).toBe(400);
	});

	it("hands clients the approved identifiers and plans when it warns, without tenant restriction IDs", async () => {
		withAccountSettings({ anthropicOrgIds: [ORG_UUID], chatgptWorkspaceIds: ["ws-legacy", WS_UUID], emailDomains: ["acme.example"] });
		expect((await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, personalAiAccounts: "warn" } }))).status).toBe(200);
		const policy = await device();
		expect(policy.personalAiAccounts).toBe("warn");
		expect(policy.companyAccounts).toMatchObject({ anthropicOrgIds: [ORG_UUID], chatgptWorkspaceIds: ["ws-legacy", WS_UUID], emailDomains: ["acme.example"] });
		expect(policy.companyAccounts.personalPlans.codex).toContain("plus");
		expect(policy.companyAccounts.orgPlans["claude-code"]).toContain("claude_team");
		expect(policy.companyAccounts.tenantRestriction).toBeUndefined();
	});

	it("adds the UUIDs vendors' headers accept when it blocks", async () => {
		withAccountSettings({ anthropicOrgIds: [ORG_UUID], chatgptWorkspaceIds: ["ws-legacy", WS_UUID.toUpperCase()] });
		expect((await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, personalAiAccounts: "block" } }))).status).toBe(200);
		const policy = await device();
		expect(policy.personalAiAccounts).toBe("block");
		expect(policy.companyAccounts.tenantRestriction).toEqual({ anthropicOrgIds: [ORG_UUID], chatgptWorkspaceIds: [WS_UUID] });
	});

	it("leaves the identifiers out when it is off, and when the settings cannot be read", async () => {
		withAccountSettings({ anthropicOrgIds: [ORG_UUID] });
		expect((await device()).companyAccounts).toBeUndefined();
		mockDb.aiAccountSettings = { findUnique: jest.fn(async () => Promise.reject(new Error("down"))) };
		await ORG_PUT(req(ORG_PATH, "PUT", { settings: { ...base, personalAiAccounts: "block" } }));
		const policy = await device();
		expect(policy.personalAiAccounts).toBe("block");
		expect(policy.companyAccounts).toBeUndefined();
	});
});
