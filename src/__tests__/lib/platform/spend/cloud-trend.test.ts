jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn() }));

import { cloudRangeOf, cloudRangeWindow, summarizeCloudTrend, type CloudTrendDay } from "@/lib/platform/spend/cloud-read";

// SHIELD: the cloud bill over time, independent of the page's time filter.

const iso = (d: Date) => d.toISOString().slice(0, 10);

/** `perDay` for every day from `from` to `to` inclusive. */
function steady(from: string, to: string, perDay: number, aiPerDay = 0): CloudTrendDay[] {
	const out: CloudTrendDay[] = [];
	for (let d = new Date(`${from}T00:00:00Z`); iso(d) <= to; d = new Date(d.getTime() + 86_400_000)) {
		out.push({ day: iso(d), amount: perDay, aiAmount: aiPerDay });
	}
	return out;
}

const now = new Date("2026-09-25T18:00:00Z");

describe("summarizeCloudTrend", () => {
	it("gives 90 complete days ending yesterday, plus today so far, with gaps as zero", () => {
		const t = summarizeCloudTrend([{ day: "2026-09-20", amount: 5, aiAmount: 1 }], now);
		expect(t.asOf).toBe("2026-09-24");
		expect(t.days).toHaveLength(91);
		expect(t.days[0].day).toBe("2026-06-27");
		expect(t.days[90].day).toBe("2026-09-25");
		expect(t.days.find((d) => d.day === "2026-09-20")).toEqual({ day: "2026-09-20", amount: 5, aiAmount: 1 });
		expect(t.days.find((d) => d.day === "2026-09-21")).toEqual({ day: "2026-09-21", amount: 0, aiAmount: 0 });
		expect(t.totalRange).toBe(5);
		expect(t.rangeDays).toBe(90);
	});

	it("totals this month so far and projects it from complete days only", () => {
		// $100 a day through the 24th, and a partial $30 for today.
		const rows = [...steady("2026-09-01", "2026-09-24", 100), { day: "2026-09-25", amount: 30, aiAmount: 0 }];
		const t = summarizeCloudTrend(rows, now);
		expect(t.monthToDate).toEqual({ month: "2026-09", amount: 2430, projected: 3000 });
	});

	it("has no projection on the first of the month, when no day is complete", () => {
		const t = summarizeCloudTrend([{ day: "2026-10-01", amount: 10, aiAmount: 0 }], new Date("2026-10-01T09:00:00Z"));
		expect(t.monthToDate).toEqual({ month: "2026-10", amount: 10, projected: null });
		expect(t.lastMonth.month).toBe("2026-09");
	});

	it("totals the whole of last month, across a 31-day month", () => {
		const t = summarizeCloudTrend(steady("2026-08-01", "2026-08-31", 10), now);
		expect(t.lastMonth).toEqual({ month: "2026-08", amount: 310 });
	});

	it("compares the last 30 complete days with the 30 before and names the direction", () => {
		// 30 days at $150 against 30 at $100: up 50%.
		const up = summarizeCloudTrend([...steady("2026-07-27", "2026-08-25", 100), ...steady("2026-08-26", "2026-09-24", 150)], now);
		expect(up).toMatchObject({ last30: 4500, prior30: 3000, change: 0.5, direction: "up" });

		const down = summarizeCloudTrend([...steady("2026-07-27", "2026-08-25", 100), ...steady("2026-08-26", "2026-09-24", 60)], now);
		expect(down).toMatchObject({ change: -0.4, direction: "down" });

		const flat = summarizeCloudTrend([...steady("2026-07-27", "2026-08-25", 100), ...steady("2026-08-26", "2026-09-24", 103)], now);
		expect(flat.direction).toBe("flat");
	});

	it("does not compare against nothing", () => {
		const t = summarizeCloudTrend(steady("2026-09-01", "2026-09-24", 10), now);
		expect(t.prior30).toBe(0);
		expect(t.change).toBeNull();
		expect(t.direction).toBeNull();
	});

	it("follows the range it is given, and still compares 30 days with 30 and reports last month", () => {
		const rows = steady("2026-01-01", "2026-09-24", 10);
		const month = summarizeCloudTrend(rows, now, "USD", 30);
		expect(month.days).toHaveLength(31);
		expect(month.days[0].day).toBe("2026-08-26");
		expect(month.totalRange).toBe(300);
		expect(month).toMatchObject({ last30: 300, prior30: 300, direction: "flat", lastMonth: { month: "2026-08", amount: 310 } });

		const year = summarizeCloudTrend(rows, now, "USD", 365);
		expect(year.days).toHaveLength(366);
		// Only the days with a bill count: 2026-01-01 to 2026-09-24.
		expect(year.totalRange).toBe(2670);
	});
});

describe("cloud range", () => {
	it("accepts the offered ranges and falls back to 90 days", () => {
		expect([30, 90, 180, 365].map(cloudRangeOf)).toEqual([30, 90, 180, 365]);
		expect(cloudRangeOf("180")).toBe(180);
		expect(cloudRangeOf(7)).toBe(90);
		expect(cloudRangeOf("x' OR 1=1")).toBe(90);
		expect(cloudRangeOf(undefined)).toBe(90);
	});

	it("turns a range into whole UTC days ending today", () => {
		const w = cloudRangeWindow(30, now);
		expect(w.start.toISOString()).toBe("2026-08-26T00:00:00.000Z");
		expect(w.end.toISOString()).toBe("2026-09-25T00:00:00.000Z");
	});
});
