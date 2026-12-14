/**
 * @jest-environment node
 *
 * One-off subscription charges (extra usage bought after a plan's limit ran
 * out): what a valid charge is, that every write is scoped to the caller's
 * tenant so an id from another account changes nothing, and that charges in
 * the window are summed per subscription.
 */
const mockPrisma = {
	subscription: { findFirst: jest.fn() },
	subscriptionCharge: { create: jest.fn(), deleteMany: jest.fn(), groupBy: jest.fn(), findMany: jest.fn() },
	aiPlanUsageReading: { findMany: jest.fn(async () => []) },
};
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockPrisma;
	},
}));
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [] })) }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { addCharge, deleteCharge, parseCharge } from "@/lib/platform/collector/subscriptions";
import { loadSubscriptionCharges, totalCharges } from "@/lib/platform/collector/cost";

const TENANT = "11111111-1111-4111-8111-111111111111";

beforeEach(() => jest.clearAllMocks());

describe("parseCharge", () => {
	it("accepts an amount and a date, defaulting the kind to extra usage", () => {
		const parsed = parseCharge({ amount: "49.999", chargedAt: "2026-10-10", note: "  receipt 42  " });
		expect(parsed).toEqual({
			amount: 50,
			chargedAt: new Date("2026-10-10"),
			kind: "extra_usage",
			note: "receipt 42",
		});
	});

	it.each([[0], [-5], ["abc"], [undefined], [Infinity], [5_000_000]])("refuses amount %p", (amount) => {
		expect(parseCharge({ amount, chargedAt: "2026-10-10" })).toHaveProperty("error");
	});

	it("refuses a missing, malformed or future date", () => {
		expect(parseCharge({ amount: 10 })).toHaveProperty("error");
		expect(parseCharge({ amount: 10, chargedAt: "not a date" })).toHaveProperty("error");
		const future = new Date(Date.now() + 3 * 86400000).toISOString();
		expect(parseCharge({ amount: 10, chargedAt: future })).toHaveProperty("error");
	});

	it("takes the seat holder a charge was for, and refuses anything that is not a user name", () => {
		expect(parseCharge({ amount: 10, chargedAt: "2026-10-10", userName: " ana " })).toMatchObject({ userName: "ana" });
		expect(parseCharge({ amount: 10, chargedAt: "2026-10-10", userName: "" })).not.toHaveProperty("userName");
		expect(parseCharge({ amount: 10, chargedAt: "2026-10-10", userName: "<script>" })).toHaveProperty("error");
		expect(parseCharge({ amount: 10, chargedAt: "2026-10-10", userName: 42 })).toHaveProperty("error");
	});

	it("keeps an unknown kind out of the database", () => {
		expect(parseCharge({ amount: 10, chargedAt: "2026-10-10", kind: "<script>" })).toMatchObject({ kind: "extra_usage" });
		expect(parseCharge({ amount: 10, chargedAt: "2026-10-10", kind: "other" })).toMatchObject({ kind: "other" });
	});
});

describe("addCharge", () => {
	const charge = { amount: 20, chargedAt: new Date("2026-10-10"), kind: "extra_usage" as const, note: "" };

	it("writes nothing for a subscription in another tenant", async () => {
		mockPrisma.subscription.findFirst.mockResolvedValue(null);
		await expect(addCharge(TENANT, "sub_other", charge, "user_a")).resolves.toBeNull();
		expect(mockPrisma.subscription.findFirst).toHaveBeenCalledWith(
			expect.objectContaining({ where: { id: "sub_other", databaseConfigId: TENANT } })
		);
		expect(mockPrisma.subscriptionCharge.create).not.toHaveBeenCalled();
	});

	it("records the charge on the tenant's own subscription", async () => {
		mockPrisma.subscription.findFirst.mockResolvedValue({ id: "sub_a" });
		mockPrisma.subscriptionCharge.create.mockResolvedValue({ id: "ch_1" });
		await expect(addCharge(TENANT, "sub_a", charge, "user_a")).resolves.toEqual({ id: "ch_1" });
		expect(mockPrisma.subscriptionCharge.create).toHaveBeenCalledWith({
			data: { subscriptionId: "sub_a", ...charge, createdByUserId: "user_a" },
		});
	});

	it("refuses an invalid tenant", async () => {
		await expect(addCharge("bad tenant!", "sub_a", charge)).rejects.toThrow();
	});
});

describe("deleteCharge", () => {
	it("deletes only through the tenant's subscriptions", async () => {
		mockPrisma.subscriptionCharge.deleteMany.mockResolvedValue({ count: 0 });
		await expect(deleteCharge(TENANT, "ch_other")).resolves.toBe(false);
		expect(mockPrisma.subscriptionCharge.deleteMany).toHaveBeenCalledWith({
			where: { id: "ch_other", subscription: { databaseConfigId: TENANT } },
		});
	});
});

describe("loadSubscriptionCharges", () => {
	it("sums the tenant's charges inside the window per subscription", async () => {
		const window = { start: new Date("2026-10-01"), end: new Date("2026-10-12") };
		mockPrisma.subscriptionCharge.findMany.mockResolvedValue([
			{ id: "c1", subscriptionId: "sub_a", amount: 50, chargedAt: new Date("2026-10-05"), kind: "extra_usage", note: "" },
			{ id: "c2", subscriptionId: "sub_b", amount: 25.5, chargedAt: new Date("2026-10-06"), kind: "other", note: "" },
			// Read for reconciliation, outside the window: not counted.
			{ id: "c3", subscriptionId: "sub_a", amount: 99, chargedAt: new Date("2026-09-20"), kind: "extra_usage", note: "" },
		]);
		const charges = await loadSubscriptionCharges(TENANT, window, []);
		expect(mockPrisma.subscriptionCharge.findMany).toHaveBeenCalledWith(
			expect.objectContaining({ where: expect.objectContaining({ subscription: { databaseConfigId: TENANT } }) })
		);
		expect(mockPrisma.aiPlanUsageReading.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ databaseConfigId: TENANT }) }));
		expect(charges.get("sub_a")).toBe(50);
		expect(totalCharges(charges)).toBe(75.5);
	});
});
