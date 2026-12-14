/**
 * @jest-environment node
 */
// SHIELD: central policy — the stored enforcement policy, made from each
// organisation's collector_policy rows the first time it is read, and the one
// function every reader uses (device policy, hosted proxy, version hash).

const { createEnforcementDb } = require("../../../fixtures/enforcement-db");
let mockDb = createEnforcementDb();
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockDb;
	},
}));

import {
	effectiveEnforcementPolicy,
	ensureOrganisationPolicy,
	saveEnvironmentOverrides,
	saveOrganisationPolicy,
	syncLegacyColumns,
} from "@/lib/platform/collector/enforcement-store";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";
import { DEFAULT_ENFORCEMENT_SETTINGS, enforcementFingerprint, legacyToSettings } from "@/lib/platform/collector/enforcement-settings";
import { collectorPolicyFromRow } from "@/lib/platform/collector/policy-model";

const STRICT = {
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
const OFF = { browsingLevel: "off", netObserve: false, fingerprintKeys: false, agentGuard: "off", agentGuardFiles: true };

/** The enforcement fields a client read before, from the legacy row. */
const legacyFields = (row: Record<string, unknown>) => {
	const p = collectorPolicyFromRow(row as never);
	return {
		agentGuard: p.agentGuard,
		agentGuardFiles: p.agentGuardFiles,
		guardFailClosed: p.guardFailClosed,
		editPolicy: p.editPolicy,
		injectionMode: p.injectionMode,
		gatewayInjectionMode: p.gatewayInjectionMode,
		injectionLlmCheck: p.injectionLlmCheck,
		aiGuard: p.aiGuard,
		aiGuardKinds: p.aiGuardKinds,
		aiTools: p.aiTools,
		aiWarnOverride: p.aiWarnOverride,
	};
};

beforeEach(() => {
	mockDb = createEnforcementDb();
});

describe("making the organization's policy from its environments", () => {
	it("environments that agree: the organization takes their settings, with no overrides, and nothing they enforce changes", async () => {
		mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1) });
		mockDb.addConfig({ id: "stage", environment: "staging", createdAt: new Date(2) });
		mockDb.addCollectorPolicy({ databaseConfigId: "prod", ...STRICT });
		mockDb.addCollectorPolicy({ databaseConfigId: "stage", ...STRICT });
		const before = { prod: await legacyFields(STRICT), stage: await legacyFields(STRICT) };

		const record = await ensureOrganisationPolicy("org-1");
		expect(record.settings).toEqual(legacyToSettings(collectorPolicyFromRow(STRICT as never)));
		expect(mockDb.state.overrides.size).toBe(0);
		for (const id of ["prod", "stage"] as const) {
			const policy = await getCollectorPolicy(id);
			expect(policy).toMatchObject(before[id]);
			// Collection levels stay each environment's own.
			expect(policy.browsing).toBe("domains");
			expect(policy.contentCapture).toBe("metadata_only");
		}
	});

	it("environments that differ: the most common settings win and the others get overrides that keep what they enforced", async () => {
		mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1) });
		mockDb.addConfig({ id: "stage", environment: "staging", createdAt: new Date(2) });
		mockDb.addConfig({ id: "dev", environment: "dev", createdAt: new Date(3) });
		mockDb.addCollectorPolicy({ databaseConfigId: "prod", ...STRICT });
		mockDb.addCollectorPolicy({ databaseConfigId: "stage", ...OFF });
		// "dev" has no row: it enforced the defaults, like "stage".
		const settingsBefore: Record<string, string> = {};
		for (const [id, row] of [["prod", STRICT], ["stage", OFF], ["dev", OFF]] as const) {
			settingsBefore[id] = enforcementFingerprint(legacyToSettings(collectorPolicyFromRow(row as never)));
		}

		const record = await ensureOrganisationPolicy("org-1");
		expect(record.settings).toEqual(DEFAULT_ENFORCEMENT_SETTINGS);
		expect(Array.from(mockDb.state.overrides.keys())).toEqual(["prod"]);
		for (const id of ["prod", "stage", "dev"]) {
			const { settings } = await effectiveEnforcementPolicy(id);
			expect(enforcementFingerprint(settings)).toBe(settingsBefore[id]);
		}
		const prod = await getCollectorPolicy("prod");
		expect(prod).toMatchObject({ agentGuard: "block", aiGuard: "warn", guardFailClosed: true, aiWarnOverride: false, injectionMode: "block" });
		expect(prod.aiGuardKinds).toMatchObject({ private_key: "block", email: "mask" });
	});

	it("is made once: a second read uses the stored policy", async () => {
		mockDb.addConfig({ id: "prod" });
		await ensureOrganisationPolicy("org-1");
		await ensureOrganisationPolicy("org-1");
		expect(mockDb.enforcementPolicy.create).toHaveBeenCalledTimes(1);
	});

	it("two requests making it at once both end with the one saved first", async () => {
		mockDb.addConfig({ id: "prod" });
		mockDb.addCollectorPolicy({ databaseConfigId: "prod", ...STRICT });
		// Another request saves it between this one's read and insert.
		mockDb.enforcementPolicy.create.mockImplementationOnce(({ data }: { data: { organisationId: string; settings: string } }) => {
			mockDb.state.enforcementPolicy.set(data.organisationId, { id: "winner", organisationId: data.organisationId, settings: JSON.stringify({ ...DEFAULT_ENFORCEMENT_SETTINGS, injectionMode: "off" }), updatedByUserId: null, createdAt: new Date(), updatedAt: new Date() });
			return Promise.reject(Object.assign(new Error("unique"), { code: "P2002" }));
		});
		const record = await ensureOrganisationPolicy("org-1");
		expect(record.settings.injectionMode).toBe("off");
	});

	it("an environment in no organization keeps enforcing its own row", async () => {
		mockDb.addConfig({ id: "loose", organisationId: null });
		mockDb.addCollectorPolicy({ databaseConfigId: "loose", ...STRICT });
		const { organisationId, view } = await effectiveEnforcementPolicy("loose");
		expect(organisationId).toBeNull();
		expect(view).toMatchObject(legacyFields(STRICT));
		expect(mockDb.enforcementPolicy.create).not.toHaveBeenCalled();
	});
});

describe("saving", () => {
	beforeEach(() => {
		mockDb.addConfig({ id: "prod", environment: "production", createdAt: new Date(1) });
		mockDb.addConfig({ id: "stage", environment: "staging", createdAt: new Date(2) });
	});

	it("an organization change reaches every environment that does not override it, and mirrors into collector_policy", async () => {
		await saveEnvironmentOverrides("org-1", "stage", { "sensitive.all.default": "warn" }, "u1");
		await saveOrganisationPolicy("org-1", { ...DEFAULT_ENFORCEMENT_SETTINGS, "sensitive.all.default": "block", "sensitive.coding_agents.default": "block" }, "u1");
		expect((await getCollectorPolicy("prod")).aiGuard).toBe("block");
		expect((await getCollectorPolicy("stage")).aiGuard).toBe("warn");
		expect((await getCollectorPolicy("stage")).agentGuard).toBe("block");
		expect(mockDb.state.collectorPolicy.get("prod")).toMatchObject({ aiGuard: "block", agentGuard: "block" });
		expect(mockDb.state.collectorPolicy.get("stage")).toMatchObject({ aiGuard: "warn", agentGuard: "block" });
	});

	it("saving no overrides removes the row, and the environment follows the organization again", async () => {
		await saveEnvironmentOverrides("org-1", "stage", { injectionMode: "off" }, "u1");
		expect((await getCollectorPolicy("stage")).injectionMode).toBe("off");
		await saveEnvironmentOverrides("org-1", "stage", {}, "u1");
		expect(mockDb.state.overrides.has("stage")).toBe(false);
		expect((await getCollectorPolicy("stage")).injectionMode).toBe("warn");
		expect(mockDb.state.collectorPolicy.get("stage")).toMatchObject({ injectionMode: "warn" });
	});

	it("does not rewrite collector_policy rows that already mirror the policy", async () => {
		await syncLegacyColumns("org-1");
		const writes = mockDb.collectorPolicy.upsert.mock.calls.length;
		await syncLegacyColumns("org-1");
		expect(mockDb.collectorPolicy.upsert.mock.calls.length).toBe(writes);
	});
});
