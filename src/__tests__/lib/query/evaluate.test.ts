import { bucketQuantile, evalExpr, type EvalContext, type Series } from "@/lib/query/evaluate";
import { parsePromQl } from "@/lib/query/promql/parse";

/** Evaluate an expression whose selectors are given series (as formulas are). */
function run(src: string, vars: Record<string, Series[]>, steps = 1) {
	const ctx: EvalContext = {
		times: Array.from({ length: steps }, (_, k) => k * 60_000),
		stepMs: 60_000,
		read: (node) => ({ t: "vector", series: vars[node.metric] ?? [] }),
		pushed: new Map(),
		maxSeries: 100,
	};
	return evalExpr(parsePromQl(src), ctx);
}

describe("bucketQuantile — as Prometheus' histogram_quantile", () => {
	it("interpolates within the bucket the rank falls in", () => {
		expect(bucketQuantile(0.5, [{ le: 1, count: 10 }, { le: 2, count: 20 }, { le: Infinity, count: 20 }])).toBe(1);
		expect(bucketQuantile(0.75, [{ le: 1, count: 10 }, { le: 2, count: 20 }, { le: Infinity, count: 20 }])).toBe(1.5);
	});
	it("returns the highest finite bound when the rank is in +Inf, NaN without +Inf, ±Inf outside [0, 1]", () => {
		expect(bucketQuantile(0.99, [{ le: 1, count: 1 }, { le: Infinity, count: 10 }])).toBe(1);
		expect(bucketQuantile(0.5, [{ le: 1, count: 1 }])).toBeNaN();
		expect(bucketQuantile(-1, [{ le: Infinity, count: 1 }])).toBe(-Infinity);
		expect(bucketQuantile(2, [{ le: Infinity, count: 1 }])).toBe(Infinity);
	});
	it("repairs counts that decrease", () => {
		expect(bucketQuantile(0.5, [{ le: 1, count: 10 }, { le: 2, count: 8 }, { le: Infinity, count: 20 }])).toBe(1);
	});
});

describe("vector matching", () => {
	const a: Series[] = [
		{ labels: { app: "x", route: "/a" }, values: [10] },
		{ labels: { app: "y", route: "/b" }, values: [6] },
	];
	const b: Series[] = [
		{ labels: { app: "x" }, values: [2] },
		{ labels: { app: "y" }, values: [3] },
	];
	it("matches one-to-one on(…) and keeps only those labels", () => {
		expect(run("a / on(app) b", { a, b })).toEqual({ t: "vector", series: [{ labels: { app: "x" }, values: [5] }, { labels: { app: "y" }, values: [2] }] });
	});
	it("matches ignoring(…)", () => {
		expect(run("a - ignoring(route) b", { a, b })).toEqual({ t: "vector", series: [{ labels: { app: "x" }, values: [8] }, { labels: { app: "y" }, values: [3] }] });
	});
	it("drops series with no partner, and refuses many-to-many", () => {
		expect(run("a + b", { a, b })).toEqual({ t: "vector", series: [] });
		expect(() => run("a + on() b", { a, b })).toThrow(/several series/);
	});
	it("aggregates by and without", () => {
		expect(run("sum by (app) (a)", { a })).toMatchObject({ series: [{ labels: { app: "x" }, values: [10] }, { labels: { app: "y" }, values: [6] }] });
		expect(run("max without (route) (a)", { a })).toMatchObject({ series: [{ labels: { app: "x" } }, { labels: { app: "y" } }] });
		expect(run("count(a)", { a })).toMatchObject({ series: [{ labels: {}, values: [2] }] });
		expect(run("avg(a)", { a })).toMatchObject({ series: [{ labels: {}, values: [8] }] });
	});
	it("scalar arithmetic and functions", () => {
		expect(run("2 ^ 3 + 1", {})).toEqual({ t: "scalar", values: [9] });
		expect(run("clamp(a, 7, 9)", { a })).toMatchObject({ series: [{ values: [9] }, { values: [7] }] });
		expect(run("round(a / 4)", { a })).toMatchObject({ series: [{ values: [3] }, { values: [2] }] });
		expect(run("-a", { a })).toMatchObject({ series: [{ values: [-10] }, { values: [-6] }] });
	});
});
