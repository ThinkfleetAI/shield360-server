/**
 * @jest-environment jsdom
 *
 * SHIELD: drill-down (E3) — a volume bar narrows the explorer to the window
 * its label names: a day, an hour this year, or a month.
 */
import { bucketWindow } from "@/components/(playground)/observability/signal-summary";

describe("a volume bar's window", () => {
	const now = new Date(2026, 10, 20, 12);
	it("reads a day, an hour and a month", () => {
		const day = bucketWindow("2026/11/19", "day", now)!;
		expect(day.start).toEqual(new Date(2026, 10, 19));
		expect(day.end.getTime()).toBe(new Date(2026, 10, 20).getTime() - 1);
		const hour = bucketWindow("11/19 10:00", "hour", now)!;
		expect(hour.start).toEqual(new Date(2026, 10, 19, 10));
		expect(hour.end.getTime() - hour.start.getTime()).toBe(3_600_000 - 1);
		const month = bucketWindow("2026/10", "month", now)!;
		expect(month.start).toEqual(new Date(2026, 9, 1));
	});

	it("puts a December hour seen in January in last year, and refuses what it cannot read", () => {
		expect(bucketWindow("12/31 23:00", "hour", new Date(2027, 0, 1, 1))!.start.getFullYear()).toBe(2026);
		expect(bucketWindow("nonsense", "day", now)).toBeNull();
	});
});
