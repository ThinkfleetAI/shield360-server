// SHIELD: data retention lowers content capture; these tests set what it allows.
const mockRetention = { contentCapture: "full" as "full" | "metadata_only" };
jest.mock("@/lib/platform/retention/store", () => ({
	contentPolicyFor: jest.fn(async (tenantId: string) => ({ tenantId, organisationId: null, settings: {}, contentCapture: mockRetention.contentCapture })),
}));
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	default: {
		collectorPolicy: { findUnique: jest.fn() },
		// SHIELD: central policy — an environment in no organisation enforces its own row.
		databaseConfig: { findUnique: jest.fn(async () => null) },
		collectionOverride: {
			findMany: jest.fn(),
			findUnique: jest.fn(),
			upsert: jest.fn(),
			deleteMany: jest.fn(),
		},
	},
}));

import prisma from "@/lib/prisma";
import {
	collectionLookup,
	collectionLookupCached,
	effectivePolicyFor,
	namedUsers,
	overrideOf,
	resetCollectionLookupCache,
	savePersonOverride,
} from "@/lib/platform/collector/overrides";

const db = prisma as unknown as {
	collectorPolicy: { findUnique: jest.Mock };
	collectionOverride: { findMany: jest.Mock; findUnique: jest.Mock; upsert: jest.Mock; deleteMany: jest.Mock };
};

const orgRow = (over: Record<string, unknown> = {}) => ({
	browsingLevel: "full",
	netObserve: true,
	fingerprintKeys: true,
	agentGuard: "off",
	agentGuardFiles: true,
	contentCapture: "full",
	...over,
});
const overrideRow = (personName: string, over: Record<string, unknown>) => ({
	personKey: personName.toLowerCase(),
	personName,
	browsingLevel: null,
	networkLevel: null,
	contentCapture: null,
	updatedAt: new Date("2026-09-27T00:00:00Z"),
	...over,
});

beforeEach(() => {
	jest.clearAllMocks();
	resetCollectionLookupCache();
	mockRetention.contentCapture = "full";
});

describe("data retention", () => {
	it("lowers the content capture machines are told to full content only when data retention stores content", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow({ contentCapture: "full" }));
		db.collectionOverride.findMany.mockResolvedValue([]);
		mockRetention.contentCapture = "metadata_only";
		expect((await effectivePolicyFor("db-1", [])).policy.contentCapture).toBe("metadata_only");
		expect((await collectionLookup("db-1")).org.contentCapture).toBe("metadata_only");
		mockRetention.contentCapture = "full";
		expect((await effectivePolicyFor("db-1", [])).policy.contentCapture).toBe("full");
	});

	it("never raises the collection policy's own lower level", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow({ contentCapture: "minimal" }));
		db.collectionOverride.findMany.mockResolvedValue([]);
		mockRetention.contentCapture = "full";
		expect((await effectivePolicyFor("db-1", [])).policy.contentCapture).toBe("minimal");
	});
});

describe("overrideOf", () => {
	it("reads null as following the organization", () => {
		expect(overrideOf({ browsingLevel: null, networkLevel: null, contentCapture: null })).toEqual({});
	});

	it("reads a damaged value as the lowest level, never a higher one", () => {
		expect(overrideOf({ browsingLevel: "everything", networkLevel: "?", contentCapture: "raw" })).toEqual({
			browsing: "off",
			network: "off",
			contentCapture: "minimal",
		});
	});
});

describe("effectivePolicyFor", () => {
	it("gives the organization's policy to a machine that names nobody", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow({ browsingLevel: "domains" }));
		const out = await effectivePolicyFor("db-1", []);
		expect(out.policy).toMatchObject({ browsing: "domains", netObserve: true, fingerprintKeys: true, contentCapture: "full" });
		expect(out.people).toEqual({});
		expect(db.collectionOverride.findMany).not.toHaveBeenCalled();
	});

	it("gives each person their own levels and the machine the strictest of them", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow());
		db.collectionOverride.findMany.mockResolvedValue([
			overrideRow("alice", { browsingLevel: "off" }),
			overrideRow("bob", { networkLevel: "connections", contentCapture: "metadata_only" }),
		]);
		const out = await effectivePolicyFor("db-1", ["Alice", "bob", "carol"]);
		expect(db.collectionOverride.findMany).toHaveBeenCalledWith({
			where: { databaseConfigId: "db-1", personKey: { in: ["alice", "bob", "carol"] } },
		});
		expect(out.people).toEqual({
			Alice: { browsing: "off", network: "fingerprints", contentCapture: "full", aiSoftware: "on" },
			bob: { browsing: "full", network: "connections", contentCapture: "metadata_only", aiSoftware: "on" },
			carol: { browsing: "full", network: "fingerprints", contentCapture: "full", aiSoftware: "on" },
		});
		expect(out.policy).toMatchObject({ browsing: "off", netObserve: true, fingerprintKeys: false, contentCapture: "metadata_only" });
	});

	it("clamps a stored override to an organization that has since been lowered", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow({ browsingLevel: "off", netObserve: false, fingerprintKeys: false, contentCapture: "minimal" }));
		db.collectionOverride.findMany.mockResolvedValue([
			overrideRow("alice", { browsingLevel: "full", networkLevel: "fingerprints", contentCapture: "full" }),
		]);
		const out = await effectivePolicyFor("db-1", ["alice"]);
		expect(out.people.alice).toEqual({ browsing: "off", network: "off", contentCapture: "minimal", aiSoftware: "on" });
		expect(out.policy).toMatchObject({ browsing: "off", netObserve: false, fingerprintKeys: false, contentCapture: "minimal" });
	});
});

describe("collectionLookup", () => {
	it("resolves each record's people against the tenant's overrides", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow());
		db.collectionOverride.findMany.mockResolvedValue([overrideRow("alice", { browsingLevel: "domains" })]);
		const lookup = await collectionLookup("db-1");
		expect(lookup.narrowed).toBe(true);
		expect(lookup.forPeople(["ALICE"]).browsing).toBe("domains");
		expect(lookup.forPeople(["bob"]).browsing).toBe("full");
		expect(lookup.forPeople([]).browsing).toBe("full");
	});

	it("is cached briefly per tenant and forgotten when an override changes", async () => {
		db.collectorPolicy.findUnique.mockResolvedValue(orgRow());
		db.collectionOverride.findMany.mockResolvedValue([]);
		await collectionLookupCached("db-1", 1_000);
		await collectionLookupCached("db-1", 2_000);
		expect(db.collectionOverride.findMany).toHaveBeenCalledTimes(1);

		db.collectionOverride.upsert.mockResolvedValue(overrideRow("alice", { browsingLevel: "off" }));
		await savePersonOverride("db-1", "alice", { browsing: "off" }, "admin");
		await collectionLookupCached("db-1", 3_000);
		expect(db.collectionOverride.findMany).toHaveBeenCalledTimes(2);
	});
});

describe("savePersonOverride", () => {
	it("stores the lower-cased key, the name as shown, and who set it", async () => {
		db.collectionOverride.upsert.mockImplementation(async ({ create }) => ({ ...create, updatedAt: new Date() }));
		const saved = await savePersonOverride("db-1", " Alice ", { browsing: "domains" }, "admin-1");
		expect(db.collectionOverride.upsert).toHaveBeenCalledWith(
			expect.objectContaining({
				where: { databaseConfigId_personKey: { databaseConfigId: "db-1", personKey: "alice" } },
				create: expect.objectContaining({ personName: "Alice", browsingLevel: "domains", networkLevel: null, contentCapture: null, updatedByUserId: "admin-1" }),
			})
		);
		expect(saved?.override).toEqual({ browsing: "domains" });
	});

	it("removes the row when every dimension follows the organization", async () => {
		await expect(savePersonOverride("db-1", "alice", {}, "admin-1")).resolves.toBeNull();
		expect(db.collectionOverride.deleteMany).toHaveBeenCalledWith({ where: { databaseConfigId: "db-1", personKey: "alice" } });
		expect(db.collectionOverride.upsert).not.toHaveBeenCalled();
	});
});

describe("namedUsers", () => {
	it("reads, trims, deduplicates and bounds the people a collector names", () => {
		expect(namedUsers("https://x/api/collector/device/policy?users=alice,%20bob,,alice")).toEqual(["alice", "bob"]);
		expect(namedUsers("https://x/api/collector/device/policy")).toEqual([]);
		expect(namedUsers("not a url")).toEqual([]);
		const many = Array.from({ length: 100 }, (_, i) => `u${i}`).join(",");
		expect(namedUsers(`https://x/p?users=${many}`)).toHaveLength(64);
		expect(namedUsers(`https://x/p?users=${"a".repeat(300)}`)).toEqual([]);
	});
});
