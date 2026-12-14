/**
 * @jest-environment node
 */
// SHIELD: AI software inventory — the collection setting: on by default,
// stored, narrowed per person, and handed to machines.
const mockRetention = { contentCapture: "full" as const };
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async () => ({ organisationId: null, settings: {}, contentCapture: mockRetention.contentCapture })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorPolicy: { findUnique: jest.fn(), upsert: jest.fn() },
		databaseConfig: { findUnique: jest.fn(async () => null) },
		collectionOverride: { findMany: jest.fn(), findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { allowedLevels, resolveCollection, validateOverride } from "@/lib/platform/collector/collection-levels";
import { effectivePolicyFor, overrideOf, resetCollectionLookupCache, savePersonOverride } from "@/lib/platform/collector/overrides";
import { collectorPolicyFromRow, DEFAULT_COLLECTOR_POLICY, levelsOf, parseCollectorPolicy, withLevels } from "@/lib/platform/collector/policy-model";
import { updateCollectorPolicy } from "@/lib/platform/collector/policy";

const db = prisma as unknown as {
	collectorPolicy: { findUnique: jest.Mock; upsert: jest.Mock };
	collectionOverride: { findMany: jest.Mock; findUnique: jest.Mock; upsert: jest.Mock; deleteMany: jest.Mock };
};

const orgRow = (over: Record<string, unknown> = {}) => ({
	browsingLevel: "off",
	netObserve: false,
	fingerprintKeys: false,
	agentGuard: "off",
	agentGuardFiles: true,
	contentCapture: "full",
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	resetCollectionLookupCache();
});

describe("the aiSoftware setting", () => {
	it("is on by default, and for a stored policy that predates it", () => {
		expect(DEFAULT_COLLECTOR_POLICY.aiSoftware).toBe(true);
		expect(collectorPolicyFromRow(orgRow()).aiSoftware).toBe(true);
		expect(collectorPolicyFromRow(orgRow({ aiSoftware: false })).aiSoftware).toBe(false);
		expect(levelsOf({ browsing: "off", netObserve: false, fingerprintKeys: false, contentCapture: "full" }).aiSoftware).toBe("on");
	});

	it("parses as a boolean, refusing anything else", () => {
		const base = { browsing: "off", netObserve: false };
		expect(parseCollectorPolicy({ ...base, aiSoftware: false })[1]?.aiSoftware).toBe(false);
		expect(parseCollectorPolicy(base)[1]?.aiSoftware).toBe(true);
		const [err, policy] = parseCollectorPolicy({ ...base, aiSoftware: "yes" });
		expect(policy).toBeNull();
		expect(err).toMatch(/aiSoftware/);
	});

	it("is stored and read back", async () => {
		db.collectorPolicy.upsert.mockImplementation(async ({ create }) => create);
		const saved = await updateCollectorPolicy("db-1", { ...DEFAULT_COLLECTOR_POLICY, aiSoftware: false }, "u1");
		expect(db.collectorPolicy.upsert.mock.calls[0][0].create.aiSoftware).toBe(false);
		expect(saved.aiSoftware).toBe(false);
	});

	it("can be narrowed for one person, never raised above the organization", () => {
		const org = levelsOf({ ...DEFAULT_COLLECTOR_POLICY, aiSoftware: false });
		expect(allowedLevels("aiSoftware", org.aiSoftware)).toEqual(["off"]);
		expect(validateOverride({ aiSoftware: "on" }, org)).toEqual({ ok: false, reason: "raises", dimension: "aiSoftware" });
		expect(validateOverride({ aiSoftware: "maybe" }, levelsOf(DEFAULT_COLLECTOR_POLICY))).toEqual({ ok: false, reason: "shape", dimension: "aiSoftware" });
		expect(resolveCollection(levelsOf(DEFAULT_COLLECTOR_POLICY), [{ aiSoftware: "off" }]).aiSoftware).toBe("off");
		expect(withLevels(DEFAULT_COLLECTOR_POLICY, { ...levelsOf(DEFAULT_COLLECTOR_POLICY), aiSoftware: "off" }).aiSoftware).toBe(false);
		// A damaged stored value narrows, never widens.
		expect(overrideOf({ browsingLevel: null, networkLevel: null, contentCapture: null, aiSoftwareLevel: "garbage" })).toEqual({ aiSoftware: "off" });
	});

	it("stores a person's narrowing, and removes the row when nothing is narrowed", async () => {
		db.collectionOverride.upsert.mockImplementation(async ({ create }) => ({ ...create, updatedAt: new Date() }));
		await savePersonOverride("db-1", "ana", { aiSoftware: "off" }, "u1");
		expect(db.collectionOverride.upsert.mock.calls[0][0].create).toMatchObject({ personKey: "ana", aiSoftwareLevel: "off" });
		await savePersonOverride("db-1", "ana", {}, "u1");
		expect(db.collectionOverride.deleteMany).toHaveBeenCalled();
	});

	it("hands each person their level and the machine the strictest", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow());
		db.collectionOverride.findMany.mockResolvedValue([
			{ personKey: "ana", personName: "ana", browsingLevel: null, networkLevel: null, contentCapture: null, aiSoftwareLevel: "off" },
		]);
		const out = await effectivePolicyFor("db-1", ["ana", "bo"]);
		expect(out.people.ana.aiSoftware).toBe("off");
		expect(out.people.bo.aiSoftware).toBe("on");
		expect(out.policy.aiSoftware).toBe(false);
	});
});
