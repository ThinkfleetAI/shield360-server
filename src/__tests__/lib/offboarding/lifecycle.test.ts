/**
 * @jest-environment node
 */
const mockOrganisation = { findUnique: jest.fn(), update: jest.fn(), updateMany: jest.fn() };
const mockDatabaseConfig = { findUnique: jest.fn() };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return { organisation: mockOrganisation, databaseConfig: mockDatabaseConfig };
	},
}));

import {
	closeOrganisation,
	deletionDateFor,
	isDatabaseConfigReadOnly,
	reopenOrganisation,
	resetReadOnlyCache,
} from "@/lib/offboarding/lifecycle";

const NOW = new Date("2026-09-27T12:00:00Z");
const ACTIVE = { terminatedAt: null, terminationReason: null, deletionScheduledFor: null, deletionBlockedReason: null, deletionCheckedAt: null };

beforeEach(() => {
	jest.clearAllMocks();
	resetReadOnlyCache();
	mockOrganisation.updateMany.mockResolvedValue({ count: 1 });
});

describe("closeOrganisation", () => {
	it("makes the data due 30 days after closing", async () => {
		mockOrganisation.findUnique.mockResolvedValue(ACTIVE);
		await closeOrganisation({ organisationId: "org1", reason: "owner_closed", actorUserId: "u1", now: NOW });
		expect(mockOrganisation.updateMany).toHaveBeenCalledWith({
			where: { id: "org1", terminatedAt: null },
			data: expect.objectContaining({
				terminatedAt: NOW,
				terminationReason: "owner_closed",
				terminatedByUserId: "u1",
				deletionScheduledFor: new Date("2026-10-27T12:00:00Z"),
			}),
		});
		expect(deletionDateFor(NOW)).toEqual(new Date("2026-10-27T12:00:00Z"));
	});

	it("is idempotent: closing again never moves the date", async () => {
		const closing = { ...ACTIVE, terminatedAt: NOW, deletionScheduledFor: deletionDateFor(NOW), terminationReason: "subscription_ended" };
		mockOrganisation.findUnique.mockResolvedValue(closing);
		const result = await closeOrganisation({ organisationId: "org1", reason: "subscription_ended", now: new Date("2026-10-01T00:00:00Z") });
		expect(result.changed).toBe(false);
		expect(mockOrganisation.updateMany).not.toHaveBeenCalled();
		expect(mockOrganisation.update).not.toHaveBeenCalled();
	});

	it("immediate makes the data due now", async () => {
		mockOrganisation.findUnique.mockResolvedValue(ACTIVE);
		await closeOrganisation({ organisationId: "org1", reason: "owner_closed", immediate: true, now: NOW });
		expect(mockOrganisation.updateMany.mock.calls[0][0].data.deletionScheduledFor).toEqual(NOW);
	});

	it("does nothing for an organization that does not exist", async () => {
		mockOrganisation.findUnique.mockResolvedValue(null);
		expect(await closeOrganisation({ organisationId: "nope", reason: "owner_closed" })).toEqual({ changed: false, lifecycle: null });
	});
});

describe("reopenOrganisation (cancelling a closure)", () => {
	it("clears every closure field", async () => {
		expect(await reopenOrganisation("org1")).toBe(true);
		expect(mockOrganisation.updateMany).toHaveBeenCalledWith({
			where: { id: "org1", terminatedAt: { not: null } },
			data: {
				terminatedAt: null,
				terminationReason: null,
				terminatedByUserId: null,
				deletionScheduledFor: null,
				deletionBlockedReason: null,
				deletionCheckedAt: null,
			},
		});
	});

	it("can be limited to closures of one kind", async () => {
		mockOrganisation.updateMany.mockResolvedValue({ count: 0 });
		expect(await reopenOrganisation("org1", "subscription_ended")).toBe(false);
		expect(mockOrganisation.updateMany.mock.calls[0][0].where).toEqual({
			id: "org1",
			terminatedAt: { not: null },
			terminationReason: "subscription_ended",
		});
	});
});

describe("isDatabaseConfigReadOnly", () => {
	it("follows the config to its organization", async () => {
		mockDatabaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org1" } });
		mockOrganisation.findUnique.mockResolvedValue({ terminatedAt: NOW });
		expect(await isDatabaseConfigReadOnly("cfg1")).toBe(true);
		mockDatabaseConfig.findUnique.mockResolvedValue({ project: { organisationId: "org2" } });
		mockOrganisation.findUnique.mockResolvedValue({ terminatedAt: null });
		expect(await isDatabaseConfigReadOnly("cfg2")).toBe(false);
		expect(await isDatabaseConfigReadOnly(undefined)).toBe(false);
	});
});
