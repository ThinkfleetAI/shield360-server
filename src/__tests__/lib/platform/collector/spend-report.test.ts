import { calculateSubscriptionSavings } from "@/lib/platform/collector/spend-math";

describe("calculateSubscriptionSavings", () => {
	it("does not count untracked plan value as subscription savings", () => {
		expect(calculateSubscriptionSavings({ coveredValue: 0, seatCost: 0 })).toBe(0);
	});

	it("compares only tracked seat-covered usage against seat cost", () => {
		expect(calculateSubscriptionSavings({ coveredValue: 42, seatCost: 12 })).toBe(30);
		expect(calculateSubscriptionSavings({ coveredValue: 8, seatCost: 12 })).toBe(-4);
	});
});
