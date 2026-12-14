/**
 * SHIELD: feature flags — the statistics behind experiment results, against
 * reference values (two-proportion z-test, Welch's t-test, quantiles), and the
 * analysis that refuses to show a result below the minimum sample.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/flags/store", () => ({}));
jest.mock("@/lib/platform/flags/variants", () => ({}));

import { bonferroni, meanInterval, normalCdf, normalQuantile, studentTCdf, studentTQuantile, twoProportionTest, welchTest, wilsonInterval } from "@/lib/platform/flags/stats";
import { analyse } from "@/lib/platform/flags/experiments";

describe("distributions", () => {
	it("matches the normal and t tables", () => {
		expect(normalCdf(0)).toBeCloseTo(0.5, 7);
		expect(normalCdf(1.959964)).toBeCloseTo(0.975, 6);
		expect(normalQuantile(0.975)).toBeCloseTo(1.959964, 5);
		expect(normalQuantile(0.05)).toBeCloseTo(-1.644854, 5);
		expect(studentTQuantile(0.975, 10)).toBeCloseTo(2.228139, 4);
		expect(studentTQuantile(0.975, 1)).toBeCloseTo(12.7062, 3);
		expect(studentTCdf(0, 7)).toBeCloseTo(0.5, 9);
		expect(studentTCdf(2.228139, 10)).toBeCloseTo(0.975, 5);
	});
});

describe("two-proportion z-test", () => {
	it("gives the reference z and p for 100/1000 against 130/1000", () => {
		const t = twoProportionTest({ n: 1000, successes: 100 }, { n: 1000, successes: 130 })!;
		expect(t.difference).toBeCloseTo(0.03, 10);
		expect(t.z).toBeCloseTo(2.10274, 4);
		expect(t.pValue).toBeCloseTo(0.035488, 4);
		expect(t.ci[0]).toBeGreaterThan(0);
	});

	it("is null without data and 1 when nothing differs", () => {
		expect(twoProportionTest({ n: 0, successes: 0 }, { n: 10, successes: 1 })).toBeNull();
		expect(twoProportionTest({ n: 100, successes: 0 }, { n: 100, successes: 0 })!.pValue).toBe(1);
	});

	it("gives a Wilson interval inside [0, 1]", () => {
		const [lo, hi] = wilsonInterval(1, 10)!;
		expect(lo).toBeGreaterThanOrEqual(0);
		expect(hi).toBeLessThanOrEqual(1);
		expect(lo).toBeCloseTo(0.01788, 3);
		expect(hi).toBeCloseTo(0.40415, 3);
	});
});

describe("Welch's t-test", () => {
	it("gives the reference t, df and p", () => {
		const t = welchTest({ n: 50, mean: 10, variance: 4 }, { n: 60, mean: 11, variance: 9 })!;
		expect(t.t).toBeCloseTo(2.085144, 5);
		expect(t.df).toBeCloseTo(103.3267, 3);
		expect(t.pValue).toBeCloseTo(0.03952, 4);
	});

	it("needs two observations per arm", () => {
		expect(welchTest({ n: 1, mean: 1, variance: 0 }, { n: 5, mean: 1, variance: 1 })).toBeNull();
		expect(meanInterval({ n: 1, mean: 1, variance: 0 })).toBeNull();
	});

	it("splits the level across comparisons", () => {
		expect(bonferroni(0.05, 3)).toBeCloseTo(0.016667, 6);
	});
});

describe("experiment analysis", () => {
	const conversion = { kind: "conversion_attribute" as const, attribute: "converted", value: "true", direction: "increase" as const };

	it("shows nothing below the minimum sample", () => {
		const r = analyse(conversion, "a", 100, [
			{ variation: "a", n: 99, successes: 20 },
			{ variation: "b", n: 500, successes: 200 },
		], ["a", "b"]);
		expect(r.sufficient).toBe(false);
		expect(r.arms[1].pValue).toBeNull();
		expect(r.arms[1].significant).toBe(false);
	});

	it("needs five successes and five failures for a rate", () => {
		const r = analyse(conversion, "a", 30, [
			{ variation: "a", n: 1000, successes: 3 },
			{ variation: "b", n: 1000, successes: 40 },
		], ["a", "b"]);
		expect(r.arms[0].sufficient).toBe(false);
		expect(r.arms[1].pValue).toBeNull();
	});

	it("compares each variation with the control, and says which is better", () => {
		const r = analyse(conversion, "a", 100, [
			{ variation: "a", n: 1000, successes: 100 },
			{ variation: "b", n: 1000, successes: 130 },
		], ["a", "b"]);
		expect(r.test).toBe("two_proportion_z");
		expect(r.arms[0].variation).toBe("a");
		expect(r.arms[1].pValue).toBeCloseTo(0.035488, 4);
		expect(r.arms[1].significant).toBe(true);
		expect(r.arms[1].better).toBe(true);
	});

	it("applies Bonferroni with more than two variations", () => {
		const r = analyse(conversion, "a", 100, [
			{ variation: "a", n: 1000, successes: 100 },
			{ variation: "b", n: 1000, successes: 130 },
			{ variation: "c", n: 1000, successes: 100 },
		], ["a", "b", "c"]);
		// p ≈ 0.035 is not below 0.05 / 2.
		expect(r.arms[1].significant).toBe(false);
	});

	it("uses Welch for a mean, where lower cost is better", () => {
		const r = analyse({ kind: "cost", direction: "decrease" }, "a", 30, [
			{ variation: "a", n: 50, mean: 11, variance: 9 },
			{ variation: "b", n: 60, mean: 10, variance: 4 },
		], ["a", "b"]);
		expect(r.test).toBe("welch_t");
		expect(r.arms[1].difference).toBeCloseTo(-1, 10);
		expect(r.arms[1].significant).toBe(true);
		expect(r.arms[1].better).toBe(true);
	});

	it("reports a variation with no spans as insufficient", () => {
		const r = analyse({ kind: "latency", direction: "decrease" }, "a", 30, [{ variation: "a", n: 100, mean: 5, variance: 1 }], ["a", "b"]);
		expect(r.arms[1]).toMatchObject({ variation: "b", n: 0, estimate: null, sufficient: false });
	});
});
