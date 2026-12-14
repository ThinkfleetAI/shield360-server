/**
 * @jest-environment node
 *
 * Budget periods are calendar months and quarters in the organisation's zone:
 * where they start and end, which period an instant belongs to near midnight
 * in different zones, daylight-saving days, and the days left.
 */
import { addDays, historyDays, isWeekend, localDay, periodAt, remainingDays, startOfDay, zonedMidnight } from "@/lib/budgets/period";

const at = (iso: string) => new Date(iso);

describe("periodAt", () => {
	it("a UTC month runs from midnight on the 1st to midnight on the next 1st", () => {
		const p = periodAt("monthly", at("2026-09-28T12:00:00Z"), "UTC");
		expect(p.key).toBe("2026-09");
		expect(p.start.toISOString()).toBe("2026-09-01T00:00:00.000Z");
		expect(p.end.toISOString()).toBe("2026-10-01T00:00:00.000Z");
		expect(p.days).toHaveLength(30);
		expect(p.days[0]).toBe("2026-09-01");
		expect(p.days.at(-1)).toBe("2026-09-30");
	});

	it("follows the organization's zone: 22:00 on 30 September in New York is still September", () => {
		const instant = at("2026-10-01T02:00:00Z");
		expect(periodAt("monthly", instant, "UTC").key).toBe("2026-10");
		const ny = periodAt("monthly", instant, "America/New_York");
		expect(ny.key).toBe("2026-09");
		expect(ny.start.toISOString()).toBe("2026-09-01T04:00:00.000Z");
		expect(ny.end.toISOString()).toBe("2026-10-01T04:00:00.000Z");
	});

	it("and 01:00 on 1 October in Tokyo is already October", () => {
		const tokyo = periodAt("monthly", at("2026-09-30T16:00:00Z"), "Asia/Tokyo");
		expect(tokyo.key).toBe("2026-10");
		expect(tokyo.start.toISOString()).toBe("2026-09-30T15:00:00.000Z");
		expect(tokyo.end.toISOString()).toBe("2026-10-31T15:00:00.000Z");
	});

	it("quarters are calendar quarters, crossing the year end", () => {
		const q3 = periodAt("quarterly", at("2026-08-15T00:00:00Z"), "America/New_York");
		expect(q3.key).toBe("2026-Q3");
		expect(q3.start.toISOString()).toBe("2026-07-01T04:00:00.000Z");
		expect(q3.end.toISOString()).toBe("2026-10-01T04:00:00.000Z");
		expect(q3.days).toHaveLength(92);

		const q4 = periodAt("quarterly", at("2026-12-31T23:30:00Z"), "UTC");
		expect(q4.key).toBe("2026-Q4");
		expect(q4.end.toISOString()).toBe("2027-01-01T00:00:00.000Z");

		const q1 = periodAt("quarterly", at("2027-01-01T00:30:00Z"), "Europe/Berlin");
		expect(q1.key).toBe("2027-Q1");
		expect(q1.start.toISOString()).toBe("2026-12-31T23:00:00.000Z");
	});

	it("a month holding a daylight-saving change is a whole number of local days, one hour short", () => {
		const march = periodAt("monthly", at("2027-03-15T12:00:00Z"), "Europe/London");
		expect(march.start.toISOString()).toBe("2027-03-01T00:00:00.000Z");
		// Clocks go forward on 28 March 2027: April starts at 00:00 BST, 23:00 UTC.
		expect(march.end.toISOString()).toBe("2027-03-31T23:00:00.000Z");
		expect(march.days).toHaveLength(31);
		expect(march.end.getTime() - march.start.getTime()).toBe(31 * 86_400_000 - 3_600_000);
	});

	it("February in a leap year", () => {
		expect(periodAt("monthly", at("2028-02-10T00:00:00Z"), "UTC").days).toHaveLength(29);
	});
});

describe("days", () => {
	it("zonedMidnight and localDay agree with each other across zones", () => {
		for (const zone of ["UTC", "America/Los_Angeles", "Asia/Kolkata", "Australia/Sydney", "Pacific/Chatham"]) {
			const midnight = zonedMidnight(2026, 11, 1, zone);
			expect([zone, localDay(midnight, zone)]).toEqual([zone, "2026-11-01"]);
			expect([zone, localDay(new Date(midnight.getTime() - 1), zone)]).toEqual([zone, "2026-10-31"]);
		}
	});

	it("weekends are Saturday and Sunday, whatever the zone", () => {
		expect(isWeekend("2026-09-26")).toBe(true);
		expect(isWeekend("2026-09-27")).toBe(true);
		expect(isWeekend("2026-09-28")).toBe(false);
	});

	it("history is the complete days before today in the zone", () => {
		const days = historyDays(at("2026-09-16T03:00:00Z"), "America/New_York", 3);
		// 23:00 on the 15th in New York: today is the 15th.
		expect(days).toEqual(["2026-09-12", "2026-09-13", "2026-09-14"]);
		expect(addDays("2026-12-31", 1)).toBe("2027-01-01");
	});
});

describe("remainingDays", () => {
	it("counts the rest of today as a fraction and every later day whole", () => {
		const period = periodAt("monthly", at("2026-09-28T18:00:00Z"), "UTC");
		const left = remainingDays(period, at("2026-09-28T18:00:00Z"), "UTC");
		expect(left.map((d) => d.day)).toEqual(["2026-09-28", "2026-09-29", "2026-09-30"]);
		expect(left[0].weight).toBeCloseTo(0.25, 6);
		expect(left.slice(1).every((d) => d.weight === 1)).toBe(true);
	});

	it("uses the zone's day, including a 25-hour day", () => {
		// 1 November 2026 in New York is 25 hours long; at 12:30 UTC (07:30 EST) 16.5 of them are left.
		const now = at("2026-11-01T12:30:00Z");
		const period = periodAt("monthly", now, "America/New_York");
		const left = remainingDays(period, now, "America/New_York");
		expect(left[0].day).toBe("2026-11-01");
		expect(left[0].weight).toBeCloseTo(16.5 / 25, 6);
		expect(startOfDay("2026-11-02", "America/New_York").toISOString()).toBe("2026-11-02T05:00:00.000Z");
	});

	it("has nothing left once the period is over", () => {
		const period = periodAt("monthly", at("2026-09-10T00:00:00Z"), "UTC");
		expect(remainingDays(period, at("2026-10-01T00:00:00Z"), "UTC")).toEqual([]);
	});
});
