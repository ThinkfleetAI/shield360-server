// SHIELD: log triage — the score on fixtures: over-representation, the floor,
// smoothing for a value never seen in the baseline, and stable ties.
import { formatShare, scoreTriage, triageLogOdds, TRIAGE_MIN_TARGET_COUNT, type TriageCount } from "@/lib/platform/triage/score";

const count = (key: string, value: string, target: number, baseline: number, scope: TriageCount["scope"] = "attribute"): TriageCount => ({ scope, key, value, target, baseline });

describe("scoreTriage", () => {
	const totals = { target: 100, baseline: 1000 };

	it("lists over-represented values best first, with both shares", () => {
		const rows = scoreTriage(
			[count("http.route", "/pay", 62, 40), count("http.route", "/home", 10, 300), count("region", "eu", 30, 200)],
			totals
		);
		expect(rows.map((r) => r.value)).toEqual(["/pay", "eu"]);
		expect(rows[0]).toEqual(expect.objectContaining({ targetCount: 62, baselineCount: 40, targetShare: 0.62, baselineShare: 0.04 }));
		expect(rows[0].score).toBeGreaterThan(rows[1].score);
	});

	it("leaves out values that are not over-represented", () => {
		expect(scoreTriage([count("k", "same", 10, 100), count("k", "less", 5, 900)], totals)).toEqual([]);
	});

	it("leaves out values below the minimum count, however lopsided", () => {
		const below = TRIAGE_MIN_TARGET_COUNT - 1;
		expect(scoreTriage([count("k", "rare", below, 0)], totals)).toEqual([]);
		expect(scoreTriage([count("k", "rare", TRIAGE_MIN_TARGET_COUNT, 0)], totals)).toHaveLength(1);
		expect(scoreTriage([count("k", "rare", 2, 0)], totals, { minTargetCount: 2 })).toHaveLength(1);
	});

	it("gives a value never seen in the baseline a finite score (smoothing)", () => {
		const [row] = scoreTriage([count("k", "new", 20, 0)], totals);
		expect(Number.isFinite(row.score)).toBe(true);
		// ln(((20+.5)/(80+.5)) / ((0+.5)/(1000+.5)))
		expect(row.score).toBeCloseTo(Math.log((20.5 / 80.5) / (0.5 / 1000.5)), 10);
		expect(triageLogOdds(20, 100, 0, 1000, 0.5)).toBeCloseTo(row.score, 10);
		// Without smoothing it would be infinite.
		expect(triageLogOdds(20, 100, 0, 1000, 0)).toBe(Infinity);
	});

	it("scores by how much the odds rise: zero when as common as in the baseline, ~0.69 per doubling", () => {
		expect(triageLogOdds(10, 100, 100, 1000, 0)).toBeCloseTo(0, 10);
		const once = triageLogOdds(20, 100, 111, 1000, 0);
		expect(once).toBeCloseTo(Math.log((20 / 80) / (111 / 889)), 10);
		expect(triageLogOdds(40, 100, 50, 1000)).toBeGreaterThan(triageLogOdds(20, 100, 50, 1000));
	});

	it("breaks ties by target count, then field, then value", () => {
		const rows = scoreTriage(
			[count("b", "x", 10, 10), count("a", "y", 10, 10), count("a", "x", 10, 10), count("a", "x", 10, 10, "resource")],
			totals
		);
		expect(rows.map((r) => `${r.scope}:${r.key}=${r.value}`)).toEqual(["attribute:a=x", "attribute:a=y", "attribute:b=x", "resource:a=x"]);
	});

	it("caps counts at the totals and answers nothing for empty sets", () => {
		const [row] = scoreTriage([count("k", "v", 500, 2000)], totals);
		expect(row).toBeUndefined();
		expect(scoreTriage([count("k", "v", 50, 1)], { target: 0, baseline: 10 })).toEqual([]);
		expect(scoreTriage([count("k", "v", 50, 1)], { target: 10, baseline: 0 })).toEqual([]);
	});

	it("keeps to the limit", () => {
		const many = Array.from({ length: 40 }, (_, i) => count("k", `v${i}`, 10 + i, 1));
		expect(scoreTriage(many, totals, { limit: 7 })).toHaveLength(7);
	});
});

it("formats shares for the row text", () => {
	expect(formatShare(0.62)).toBe("62%");
	expect(formatShare(0.004)).toBe("0.4%");
	expect(formatShare(0)).toBe("0%");
	expect(formatShare(1.5)).toBe("100%");
});
