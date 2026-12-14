/**
 * @jest-environment node
 *
 * SHIELD: data retention — what contentPolicyFor answers: the organisation's
 * setting made stricter by the environment's override, the defaults with no
 * row or no organisation, and the strictest when it cannot be read.
 */
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		databaseConfig: { findUnique: jest.fn() },
		dataRetentionPolicy: { findUnique: jest.fn(), upsert: jest.fn() },
		dataRetentionOverride: { findUnique: jest.fn(), upsert: jest.fn(), deleteMany: jest.fn() },
		provenanceSetting: { findUnique: jest.fn() },
	},
}));

import prisma from "@/lib/prisma";
import { DEFAULT_DATA_RETENTION } from "@/lib/platform/retention/model";
import { contentPolicyFor, resetContentPolicyCache, saveEnvironmentRetentionOverride } from "@/lib/platform/retention/store";

const db = prisma as unknown as {
	databaseConfig: { findUnique: jest.Mock };
	dataRetentionPolicy: { findUnique: jest.Mock; upsert: jest.Mock };
	dataRetentionOverride: { findUnique: jest.Mock; upsert: jest.Mock; deleteMany: jest.Mock };
	provenanceSetting: { findUnique: jest.Mock };
};

const inOrg = () => db.databaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org-1" } });

beforeEach(() => {
	jest.clearAllMocks();
	resetContentPolicyCache();
	db.dataRetentionOverride.findUnique.mockResolvedValue(null);
	db.provenanceSetting.findUnique.mockResolvedValue(null);
	delete process.env.PROVENANCE_ENABLED;
});

describe("contentPolicyFor", () => {
	it("stores nothing for an organization that has no row", async () => {
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue(null);
		const policy = await contentPolicyFor("cfg-1");
		expect(policy).toMatchObject({ tenantId: "cfg-1", organisationId: "org-1", settings: DEFAULT_DATA_RETENTION, contentCapture: "metadata_only" });
	});

	it("stores nothing for an environment in no organization", async () => {
		db.databaseConfig.findUnique.mockResolvedValue({ project: null });
		expect((await contentPolicyFor("cfg-1")).settings).toEqual(DEFAULT_DATA_RETENTION);
		expect(db.dataRetentionPolicy.findUnique).not.toHaveBeenCalled();
	});

	it("is the organization's setting with the environment's override making it stricter", async () => {
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue({ storeContent: true, storeToolContent: true, storeSensitiveValues: false, storeFreeText: false, maskPii: false });
		db.dataRetentionOverride.findUnique.mockResolvedValue({ storeContent: null, storeToolContent: false, storeSensitiveValues: true, storeFreeText: null, maskPii: true });
		const policy = await contentPolicyFor("cfg-1");
		// The override cannot turn on what the organisation has off.
		// SHIELD: activity provenance — a row from before storeActions existed keeps the default (on).
		expect(policy.settings).toEqual({ storeContent: true, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, storeActions: true, maskPii: true, keepKinds: [] });
		expect(policy.contentCapture).toBe("full");
	});

	it("answers the strictest when the setting cannot be read, and asks again next time", async () => {
		db.databaseConfig.findUnique.mockRejectedValueOnce(new Error("db down"));
		const failed = await contentPolicyFor("cfg-1");
		// The strictest stores no tokenized actions either.
		expect(failed).toMatchObject({ settings: { ...DEFAULT_DATA_RETENTION, storeActions: false }, fallback: true });
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue({ storeContent: true, storeToolContent: false, storeSensitiveValues: false, storeFreeText: false, maskPii: true });
		expect((await contentPolicyFor("cfg-1")).settings.storeContent).toBe(true);
	});

	it("is kept briefly, and a save forgets it", async () => {
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue(null);
		await contentPolicyFor("cfg-1", 1000);
		await contentPolicyFor("cfg-1", 2000);
		expect(db.databaseConfig.findUnique).toHaveBeenCalledTimes(1);
		await saveEnvironmentRetentionOverride("cfg-1", {}, "user-1");
		await contentPolicyFor("cfg-1", 3000);
		expect(db.databaseConfig.findUnique).toHaveBeenCalledTimes(2);
	});
});

describe("saveEnvironmentRetentionOverride", () => {
	it("removes the row when nothing is overridden, and stores null for keys that follow", async () => {
		await saveEnvironmentRetentionOverride("cfg-1", {}, "user-1");
		expect(db.dataRetentionOverride.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "cfg-1" } });
		db.dataRetentionOverride.upsert.mockResolvedValue({ storeContent: false, storeToolContent: null, storeSensitiveValues: null, storeFreeText: null, maskPii: null });
		expect(await saveEnvironmentRetentionOverride("cfg-1", { storeContent: false }, "user-1")).toEqual({ storeContent: false });
		expect(db.dataRetentionOverride.upsert.mock.calls[0][0].update).toMatchObject({ storeContent: false, storeToolContent: null, maskPii: null, updatedByUserId: "user-1" });
	});
});

// SHIELD: activity provenance — whether the organisation records it, read with the policy ingest caches.
describe("contentPolicyFor: activity provenance", () => {
	it("records for an organization created since the setting arrived (no row)", async () => {
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue(null);
		expect((await contentPolicyFor("cfg-1")).recordProvenance).toBe(true);
		expect(db.provenanceSetting.findUnique).toHaveBeenCalledWith({ where: { organisationId: "org-1" }, select: { enabled: true } });
	});

	it("keeps an older organization as the deployment had it until an administrator chooses", async () => {
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue(null);
		db.provenanceSetting.findUnique.mockResolvedValue({ enabled: null });
		expect((await contentPolicyFor("cfg-1")).recordProvenance).toBe(false);
		resetContentPolicyCache();
		process.env.PROVENANCE_ENABLED = "true";
		expect((await contentPolicyFor("cfg-1")).recordProvenance).toBe(true);
		resetContentPolicyCache();
		db.provenanceSetting.findUnique.mockResolvedValue({ enabled: false });
		expect((await contentPolicyFor("cfg-1")).recordProvenance).toBe(false);
	});

	it("records nothing when the setting cannot be read, for an environment in no organization, or with the kill switch set", async () => {
		inOrg();
		db.dataRetentionPolicy.findUnique.mockResolvedValue(null);
		db.provenanceSetting.findUnique.mockRejectedValueOnce(new Error("db down"));
		const policy = await contentPolicyFor("cfg-1");
		expect(policy.recordProvenance).toBe(false);
		// The rest of the policy is still read.
		expect(policy.fallback).toBeUndefined();
		resetContentPolicyCache();
		db.databaseConfig.findUnique.mockResolvedValue({ project: null });
		expect((await contentPolicyFor("cfg-1")).recordProvenance).toBeFalsy();
		resetContentPolicyCache();
		inOrg();
		process.env.PROVENANCE_ENABLED = "false";
		expect((await contentPolicyFor("cfg-1")).recordProvenance).toBe(false);
	});
});
