jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorPolicy: {
			findUnique: jest.fn(),
			upsert: jest.fn(),
		},
		// SHIELD: central policy — an environment in no organisation enforces its own row.
		databaseConfig: { findUnique: jest.fn(async () => null) },
	},
}));

import prisma from "@/lib/prisma";
import {
	DEFAULT_COLLECTOR_POLICY,
	getCollectorPolicy,
	parseCollectorPolicy,
	parseEditPolicy,
	updateCollectorPolicy,
} from "@/lib/platform/collector/policy";

// SHIELD: central policy — the fields the enforcement policy adds, all off.
const ENFORCEMENT_OFF = {
	proxyGuard: "off",
	proxyGuardKinds: {},
	approvedModelsMode: "off",
	// SHIELD: custom AI hosts and file uploads — none added, files checked, unreadable files allowed.
	customAiHosts: [],
	fileUploadScan: true,
	fileUploadUninspectable: "off",
	// SHIELD: company AI accounts only — any account allowed.
	personalAiAccounts: "off",
	// SHIELD: custom data kinds — none defined.
	customDataKinds: [],
	agentGuardKinds: Object.fromEntries(
		["api_key", "private_key", "password", "connection_string", "ssn", "payment_card", "token", "cloud_credential", "email", "phone", "iban", "ip_address"].map((k) => [k, "off"])
	),
};

const mockPrisma = prisma as unknown as {
	collectorPolicy: { findUnique: jest.Mock; upsert: jest.Mock };
};

describe("parseCollectorPolicy", () => {
	it("accepts a valid policy", () => {
		expect(
			parseCollectorPolicy({ browsing: "domains", netObserve: true, fingerprintKeys: true })
		).toEqual([
			null,
			{ browsing: "domains", netObserve: true, fingerprintKeys: true, agentGuard: "off", agentGuardFiles: true, guardFailClosed: false, editPolicy: { rules: [], costPatterns: "off" }, contentCapture: "full", injectionMode: "warn", gatewayInjectionMode: "warn", injectionLlmCheck: false, aiGuard: "off", aiGuardKinds: {}, aiTools: {}, aiWarnOverride: true, aiSoftware: true },
		]);
	});

	it("reads the coding-agent guard, defaulting to off with file checks on", () => {
		const [, policy] = parseCollectorPolicy({ browsing: "off", netObserve: false, agentGuard: "block", agentGuardFiles: false });
		expect(policy).toMatchObject({ agentGuard: "block", agentGuardFiles: false });
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false })[1]).toMatchObject({ agentGuard: "off", agentGuardFiles: true });
	});

	it("keeps guardFailClosed only when the guard blocks, and defaults it to off", () => {
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, agentGuard: "block", guardFailClosed: true })[1]?.guardFailClosed).toBe(true);
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, agentGuard: "block" })[1]?.guardFailClosed).toBe(false);
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, agentGuard: "warn", guardFailClosed: true })[1]?.guardFailClosed).toBe(false);
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, guardFailClosed: true })[1]?.guardFailClosed).toBe(false);
	});

	it("reads coding-agent content capture, defaulting to full so nothing changes when unset", () => {
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false })[1]?.contentCapture).toBe("full");
		for (const level of ["minimal", "metadata_only", "full"]) {
			expect(parseCollectorPolicy({ browsing: "off", netObserve: false, contentCapture: level })[1]?.contentCapture).toBe(level);
		}
	});

	it("turns fingerprinting off when observation is off", () => {
		const [, policy] = parseCollectorPolicy({
			browsing: "off",
			netObserve: false,
			fingerprintKeys: true,
		});
		expect(policy?.fingerprintKeys).toBe(false);
	});

	it.each([
		["not an object", "full"],
		["an array", []],
		["an unknown browsing level", { browsing: "everything", netObserve: false }],
		["a string netObserve", { browsing: "off", netObserve: "yes" }],
		["a non-boolean fingerprintKeys", { browsing: "off", netObserve: true, fingerprintKeys: 1 }],
		["an unknown agent guard level", { browsing: "off", netObserve: false, agentGuard: "stop" }],
		["a non-boolean agentGuardFiles", { browsing: "off", netObserve: false, agentGuard: "warn", agentGuardFiles: "yes" }],
		["a string guardFailClosed", { browsing: "off", netObserve: false, agentGuard: "block", guardFailClosed: "true" }],
		["a numeric guardFailClosed", { browsing: "off", netObserve: false, agentGuard: "block", guardFailClosed: 1 }],
		["a null guardFailClosed", { browsing: "off", netObserve: false, agentGuard: "block", guardFailClosed: null }],
		["an unknown content capture level", { browsing: "off", netObserve: false, contentCapture: "everything" }],
	])("rejects %s", (_label, input) => {
		const [err, policy] = parseCollectorPolicy(input);
		expect(err).toEqual(expect.any(String));
		expect(policy).toBeNull();
	});
});

describe("getCollectorPolicy", () => {
	beforeEach(() => jest.clearAllMocks());

	it("returns everything off when no policy has been saved", async () => {
		mockPrisma.collectorPolicy.findUnique.mockResolvedValue(null);
		await expect(getCollectorPolicy("db-1")).resolves.toEqual({ ...DEFAULT_COLLECTOR_POLICY, ...ENFORCEMENT_OFF });
	});

	it("treats a stored level it does not recognize as off", async () => {
		mockPrisma.collectorPolicy.findUnique.mockResolvedValue({
			browsingLevel: "legacy-level",
			netObserve: false,
			fingerprintKeys: true,
			agentGuard: "legacy",
			agentGuardFiles: true,
		});
		await expect(getCollectorPolicy("db-1")).resolves.toEqual({
			browsing: "off",
			netObserve: false,
			fingerprintKeys: false,
			agentGuard: "off",
			agentGuardFiles: true,
			guardFailClosed: false,
			editPolicy: { rules: [], costPatterns: "off" },
			contentCapture: "full",
			injectionMode: "warn",
			gatewayInjectionMode: "warn",
			injectionLlmCheck: false,
			aiGuard: "off",
			aiGuardKinds: {},
			aiTools: {},
			aiWarnOverride: true,
			aiSoftware: true,
			...ENFORCEMENT_OFF,
		});
	});

	it("never reports fail-closed for a stored level other than block", async () => {
		mockPrisma.collectorPolicy.findUnique.mockResolvedValue({ browsingLevel: "off", netObserve: false, fingerprintKeys: false, agentGuard: "warn", agentGuardFiles: true, guardFailClosed: true });
		await expect(getCollectorPolicy("db-1")).resolves.toMatchObject({ agentGuard: "warn", guardFailClosed: false });
		mockPrisma.collectorPolicy.findUnique.mockResolvedValue({ browsingLevel: "off", netObserve: false, fingerprintKeys: false, agentGuard: "block", agentGuardFiles: true, guardFailClosed: true });
		await expect(getCollectorPolicy("db-1")).resolves.toMatchObject({ agentGuard: "block", guardFailClosed: true });
	});

	it("treats a stored content capture it does not recognize as the strictest", async () => {
		mockPrisma.collectorPolicy.findUnique.mockResolvedValue({
			browsingLevel: "off",
			netObserve: false,
			fingerprintKeys: false,
			agentGuard: "off",
			agentGuardFiles: true,
			contentCapture: "legacy",
		});
		await expect(getCollectorPolicy("db-1")).resolves.toMatchObject({ contentCapture: "minimal" });
	});
});

describe("updateCollectorPolicy", () => {
	it("upserts by database config and records who changed it", async () => {
		mockPrisma.collectorPolicy.upsert.mockImplementation(async ({ create }) => create);
		const editPolicy = { rules: [{ paths: ["infra/**"], action: "block" as const, autoAcceptOnly: true, reason: "Reviewed by hand." }], costPatterns: "warn" as const };
		const saved = await updateCollectorPolicy(
			"db-1",
			{ browsing: "full", netObserve: true, fingerprintKeys: false, aiSoftware: false, agentGuard: "block", agentGuardFiles: true, guardFailClosed: true, editPolicy, contentCapture: "metadata_only", injectionMode: "block", gatewayInjectionMode: "warn", injectionLlmCheck: true, aiGuard: "off", aiGuardKinds: {}, aiTools: {}, aiWarnOverride: true },
			"user-1"
		);
		expect(mockPrisma.collectorPolicy.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { databaseConfigId: "db-1" },
				create: expect.objectContaining({ databaseConfigId: "db-1", updatedByUserId: "user-1", guardFailClosed: true, editRules: JSON.stringify(editPolicy.rules), editCostPatterns: "warn", contentCapture: "metadata_only" }),
			})
		);
		expect(saved).toEqual({ browsing: "full", netObserve: true, fingerprintKeys: false, aiSoftware: false, agentGuard: "block", agentGuardFiles: true, guardFailClosed: true, editPolicy, contentCapture: "metadata_only", injectionMode: "block", gatewayInjectionMode: "warn", injectionLlmCheck: true, aiGuard: "off", aiGuardKinds: {}, aiTools: {}, aiWarnOverride: true });
	});
});

describe("parseEditPolicy", () => {
	it("keeps well-formed rules, trims what people type, and defaults the rest", () => {
		expect(parseEditPolicy(undefined)).toEqual([null, { rules: [], costPatterns: "off" }]);
		expect(
			parseEditPolicy({
				costPatterns: "warn",
				rules: [{ paths: [" src/payments/** ", "**/*.tf"], action: "block", autoAcceptOnly: true, reason: " Payments is reviewed by hand. " }],
			})
		).toEqual([null, { costPatterns: "warn", rules: [{ paths: ["src/payments/**", "**/*.tf"], action: "block", autoAcceptOnly: true, reason: "Payments is reviewed by hand." }] }]);
	});

	it("refuses shapes the hooks could not evaluate", () => {
		expect(parseEditPolicy({ costPatterns: "loud" })[0]).toBeTruthy();
		expect(parseEditPolicy({ rules: [{ paths: [], action: "block" }] })[0]).toBeTruthy();
		expect(parseEditPolicy({ rules: [{ paths: ["src/$(rm -rf)"], action: "block" }] })[0]).toBeTruthy();
		expect(parseEditPolicy({ rules: [{ paths: ["src/**"], action: "delete" }] })[0]).toBeTruthy();
		expect(parseEditPolicy({ rules: "no" })[0]).toBeTruthy();
	});

	it("rides along with the whole policy, and a bad rule refuses the save", () => {
		const [err] = parseCollectorPolicy({ browsing: "off", netObserve: false, editPolicy: { rules: [{ paths: ["x"], action: "maybe" }] } });
		expect(err).toBeTruthy();
		const [, ok] = parseCollectorPolicy({ browsing: "off", netObserve: false, editPolicy: { costPatterns: "block", rules: [] } });
		expect(ok?.editPolicy).toEqual({ rules: [], costPatterns: "block" });
	});
});

// SHIELD: prompt-injection settings.
describe("prompt-injection policy", () => {
	it("defaults both modes to warn and the model check to off", () => {
		const [, policy] = parseCollectorPolicy({ browsing: "off", netObserve: false });
		expect(policy).toMatchObject({ injectionMode: "warn", gatewayInjectionMode: "warn", injectionLlmCheck: false });
	});

	it("accepts off, warn and block, and refuses anything else", () => {
		for (const mode of ["off", "warn", "block"]) {
			const [err, policy] = parseCollectorPolicy({ browsing: "off", netObserve: false, injectionMode: mode, gatewayInjectionMode: mode });
			expect(err).toBeNull();
			expect(policy).toMatchObject({ injectionMode: mode, gatewayInjectionMode: mode });
		}
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, injectionMode: "loud" })[0]).toBeTruthy();
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, gatewayInjectionMode: 1 })[0]).toBeTruthy();
		expect(parseCollectorPolicy({ browsing: "off", netObserve: false, injectionLlmCheck: "yes" })[0]).toBeTruthy();
	});

	it("reads an unknown stored mode as block, and a missing one as the default", async () => {
		mockPrisma.collectorPolicy.findUnique.mockResolvedValueOnce({
			browsingLevel: "off",
			netObserve: false,
			fingerprintKeys: false,
			agentGuard: "off",
			agentGuardFiles: true,
			injectionMode: "legacy",
			gatewayInjectionMode: null,
			injectionLlmCheck: null,
		});
		await expect(getCollectorPolicy("db-1")).resolves.toMatchObject({ injectionMode: "block", gatewayInjectionMode: "warn", injectionLlmCheck: false });
	});
});

// SHIELD: the browser extension's AI enforcement settings.
describe("AI enforcement policy", () => {
	const BASE = { browsing: "off", netObserve: false };

	it("starts with nothing enforced and sending anyway allowed", () => {
		const [, policy] = parseCollectorPolicy(BASE);
		expect(policy).toMatchObject({ aiGuard: "off", aiGuardKinds: {}, aiTools: {}, aiWarnOverride: true });
	});

	it("accepts every action, per-kind overrides and per-vendor tools", () => {
		for (const aiGuard of ["off", "warn", "mask", "block"]) {
			const [err, policy] = parseCollectorPolicy({ ...BASE, aiGuard });
			expect(err).toBeNull();
			expect(policy?.aiGuard).toBe(aiGuard);
		}
		const [err, policy] = parseCollectorPolicy({
			...BASE,
			aiGuard: "warn",
			aiGuardKinds: { private_key: "block", email: "off" },
			aiTools: { openai: "allow", deepseek: "block", default: "warn" },
			aiWarnOverride: false,
		});
		expect(err).toBeNull();
		expect(policy).toMatchObject({
			aiGuardKinds: { private_key: "block", email: "off" },
			aiTools: { openai: "allow", deepseek: "block", default: "warn" },
			aiWarnOverride: false,
		});
	});

	it.each([
		["an unknown aiGuard", { aiGuard: "allow" }],
		["aiGuardKinds as bad JSON", { aiGuardKinds: "{nope" }],
		["an unknown kind", { aiGuardKinds: { social_security: "block" } }],
		["a bad kind action", { aiGuardKinds: { ssn: "shred" } }],
		["aiTools as bad JSON", { aiTools: "{" }],
		["a bad vendor id", { aiTools: { "Chat GPT": "block" } }],
		["a bad tool action", { aiTools: { openai: "mask" } }],
		["a non-boolean aiWarnOverride", { aiWarnOverride: "yes" }],
	])("refuses %s", (_label, extra) => {
		const [err, policy] = parseCollectorPolicy({ ...BASE, ...extra });
		expect(err).toEqual(expect.any(String));
		expect(policy).toBeNull();
	});

	it("stores the maps as JSON text and reads them back", async () => {
		mockPrisma.collectorPolicy.upsert.mockImplementation(async ({ create }) => create);
		const [, policy] = parseCollectorPolicy({ ...BASE, aiGuard: "mask", aiGuardKinds: { ssn: "block" }, aiTools: { xai: "block" }, aiWarnOverride: false });
		const saved = await updateCollectorPolicy("db-1", policy!, "user-1");
		const { create } = mockPrisma.collectorPolicy.upsert.mock.calls[mockPrisma.collectorPolicy.upsert.mock.calls.length - 1][0];
		expect(create).toMatchObject({ aiGuard: "mask", aiGuardKinds: '{"ssn":"block"}', aiTools: '{"xai":"block"}', aiWarnOverride: false });
		expect(saved).toMatchObject({ aiGuard: "mask", aiGuardKinds: { ssn: "block" }, aiTools: { xai: "block" }, aiWarnOverride: false });
	});

	it("reads a damaged stored value as the strictest, never looser", async () => {
		mockPrisma.collectorPolicy.findUnique.mockResolvedValueOnce({
			browsingLevel: "off",
			netObserve: false,
			fingerprintKeys: false,
			agentGuard: "off",
			agentGuardFiles: true,
			aiGuard: "legacy",
			aiGuardKinds: '{"ssn":"legacy","unknown_kind":"off"}',
			aiTools: '{"openai":"legacy"}',
			aiWarnOverride: null,
		});
		await expect(getCollectorPolicy("db-1")).resolves.toMatchObject({
			aiGuard: "block",
			aiGuardKinds: { ssn: "block" },
			aiTools: { openai: "block" },
			aiWarnOverride: true,
		});
	});
});
