/**
 * @jest-environment node
 *
 * SHIELD: model testing — the pure calculators: reading a CSV, the unfair
 * discrimination test (selection rates, adverse impact ratio against the most
 * favoured group with the four-fifths flag, standardized mean difference) and
 * the population stability index, checked against hand-worked values.
 */
import { column, parseCsv } from "@/lib/platform/governance/model-testing/csv";
import { analyseGroups, discriminationRecord, standardizedMeanDifference, summariseDecisions, type GroupAggregate } from "@/lib/platform/governance/model-testing/discrimination";
import { binCounts, binSamples, driftLevel, numbers, psi, psiFromSamples, quantileEdges, toProportions } from "@/lib/platform/governance/model-testing/drift";

describe("parseCsv", () => {
	it("reads quoted fields, doubled quotes, embedded commas and line breaks, CRLF and a BOM", () => {
		const table = parseCsv('﻿group,outcome,note\r\nA,1,"x, y"\r\n"B",0,"say ""hi""\nthere"\r\n\r\nC,1,\n');
		expect(table.headers).toEqual(["group", "outcome", "note"]);
		expect(table.rows).toEqual([
			["A", "1", "x, y"],
			["B", "0", 'say "hi"\nthere'],
			["C", "1", ""],
		]);
		expect(column(table, "group")).toEqual(["A", "B", "C"]);
		expect(column(table, "missing")).toEqual([]);
	});

	it("stops at the row limit", () => {
		const text = ["h", ...Array.from({ length: 10 }, (_, i) => String(i))].join("\n");
		expect(parseCsv(text, 3).rows).toHaveLength(3);
	});
});

const g = (group: string, n: number, favourable: number, extra: Partial<GroupAggregate> = {}): GroupAggregate => ({ group, n, favourable, scored: 0, meanScore: null, sdScore: null, ...extra });

describe("unfair discrimination test", () => {
	it("computes selection rates and adverse impact ratios against the most favored group, flagging below four-fifths", () => {
		// A: 60/100 = 0.6 (most favoured); B: 45/100 = 0.45 → 0.75 (flagged); C: 50/100 = 0.5 → 0.8333.
		const result = analyseGroups([g("A", 100, 60), g("B", 100, 45), g("C", 100, 50)]);
		expect(result.reference).toBe("A");
		const by = Object.fromEntries(result.groups.map((r) => [r.group, r]));
		expect(by.A.rate).toBe(0.6);
		expect(by.A.air).toBe(1);
		expect(by.B.air).toBe(0.75);
		expect(by.B.flagged).toBe(true);
		expect(by.C.air).toBeCloseTo(0.8333, 4);
		expect(by.C.flagged).toBe(false);
		expect(result.flagged).toEqual(["B"]);
	});

	it("does not flag exactly four-fifths, and marks small samples", () => {
		const result = analyseGroups([g("A", 50, 25), g("B", 20, 8)]);
		expect(result.groups.find((r) => r.group === "B")!.air).toBe(0.8);
		expect(result.flagged).toEqual([]);
		expect(result.groups.find((r) => r.group === "B")!.smallSample).toBe(true);
		expect(result.groups.find((r) => r.group === "A")!.smallSample).toBe(false);
	});

	it("has no reference and no flags when nobody had a favorable outcome", () => {
		const result = analyseGroups([g("A", 10, 0), g("B", 10, 0)]);
		expect(result.reference).toBeNull();
		expect(result.groups.every((r) => r.air === null && !r.flagged)).toBe(true);
	});

	it("breaks a tie on rate by the larger group, then by name", () => {
		expect(analyseGroups([g("B", 10, 5), g("A", 20, 10)]).reference).toBe("A");
		expect(analyseGroups([g("B", 10, 5), g("A", 10, 5)]).reference).toBe("A");
	});

	it("computes the standardized mean difference with the pooled standard deviation", () => {
		// Means 0.7 and 0.6, sd 0.1 both, n 50 both: pooled sd 0.1, SMD (0.6 − 0.7) / 0.1 = −1.
		const ref = g("A", 50, 30, { scored: 50, meanScore: 0.7, sdScore: 0.1 });
		const other = g("B", 50, 20, { scored: 50, meanScore: 0.6, sdScore: 0.1 });
		expect(standardizedMeanDifference(other, ref)).toBe(-1);
		const result = analyseGroups([ref, other]);
		expect(result.groups.find((r) => r.group === "B")!.smd).toBe(-1);
		expect(result.groups.find((r) => r.group === "A")!.smd).toBe(0);
		// Unequal sizes and spreads: pooled variance ((9 × 4) + (19 × 1)) / 28.
		const pooled = Math.sqrt((9 * 4 + 19 * 1) / 28);
		expect(standardizedMeanDifference(g("C", 10, 1, { scored: 10, meanScore: 5, sdScore: 2 }), g("D", 20, 1, { scored: 20, meanScore: 4, sdScore: 1 }))).toBeCloseTo(1 / pooled, 4);
		expect(standardizedMeanDifference(g("E", 10, 1), ref)).toBeNull();
		expect(standardizedMeanDifference(g("F", 10, 1, { scored: 1, meanScore: 5, sdScore: null }), ref)).toBeNull();
	});

	it("summarizes a decisions file into per-group counts and score statistics, skipping blank rows", () => {
		const table = parseCsv(["region,decision,score", "north,approved,0.9", "north,declined,0.5", "south,Approved,0.7", "south,declined,x", ",approved,0.1", "south,,0.3", "south,declined,0.4"].join("\n"));
		const summary = summariseDecisions(table, { groupColumn: "region", outcomeColumn: "decision", scoreColumn: "score" });
		expect(summary.rows).toBe(7);
		expect(summary.skipped).toBe(2);
		const by = Object.fromEntries(summary.groups.map((x) => [x.group, x]));
		expect(by.north).toEqual({ group: "north", n: 2, favourable: 1, scored: 2, meanScore: 0.7, sdScore: expect.closeTo(Math.sqrt(0.08), 6) });
		expect(by.south.n).toBe(3);
		expect(by.south.favourable).toBe(1);
		expect(by.south.scored).toBe(2);
		expect(by.south.meanScore).toBeCloseTo(0.55, 6);
		// Nothing of a row is kept: only these fields.
		expect(Object.keys(by.north).sort()).toEqual(["favourable", "group", "meanScore", "n", "scored", "sdScore"]);
	});

	it("uses the favorable values named, case-insensitively", () => {
		const table = parseCsv(["g,o", "a,PAID", "a,denied", "b,paid"].join("\n"));
		const summary = summariseDecisions(table, { groupColumn: "g", outcomeColumn: "o", favourableValues: ["Paid"] });
		expect(summary.groups.find((x) => x.group === "a")!.favourable).toBe(1);
		expect(summary.scoreColumn).toBeNull();
		expect(discriminationRecord(summary).result.reference).toBe("b");
	});
});

describe("population stability index", () => {
	it("matches a hand-worked value", () => {
		// expected [0.25, 0.25, 0.5], actual [0.2, 0.3, 0.5]:
		// (0.2−0.25)ln(0.8) + (0.3−0.25)ln(1.2) + 0 = 0.011157 + 0.009116 = 0.020273
		const result = psi([25, 25, 50], [20, 30, 50], ["low", "mid", "high"])!;
		expect(result.value).toBeCloseTo(0.0203, 4);
		expect(result.bins.map((b) => b.label)).toEqual(["low", "mid", "high"]);
		expect(result.bins[0].expected).toBe(0.25);
		expect(result.bins[2].contribution).toBe(0);
	});

	it("is zero for identical distributions and accepts proportions or counts alike", () => {
		expect(psi([1, 2, 3], [10, 20, 30])!.value).toBe(0);
		expect(psi([0.2, 0.8], [20, 80])!.value).toBe(0);
	});

	it("keeps an empty bin finite", () => {
		const result = psi([50, 50, 0], [40, 40, 20])!;
		expect(Number.isFinite(result.value)).toBe(true);
		expect(result.value).toBeGreaterThan(0.25);
	});

	it("refuses mismatched, too short, negative or empty distributions", () => {
		expect(psi([1, 2], [1, 2, 3])).toBeNull();
		expect(psi([1], [1])).toBeNull();
		expect(psi([1, -1], [1, 1])).toBeNull();
		expect(psi([0, 0], [1, 1])).toBeNull();
		expect(toProportions([])).toBeNull();
	});

	it("levels against the thresholds: below watch stable, from watch watch, from act act", () => {
		expect(driftLevel(0.05)).toBe("stable");
		expect(driftLevel(0.1)).toBe("watch");
		expect(driftLevel(0.249)).toBe("watch");
		expect(driftLevel(0.25)).toBe("act");
		expect(driftLevel(0.15, 0.2, 0.3)).toBe("stable");
	});

	it("bins two columns on the baseline's deciles", () => {
		const baseline = Array.from({ length: 100 }, (_, i) => i);
		const edges = quantileEdges(baseline, 10);
		expect(edges).toEqual([10, 20, 30, 40, 50, 60, 70, 80, 90]);
		expect(binCounts(baseline, edges)).toEqual(new Array(10).fill(10));
		const same = psiFromSamples(baseline, baseline)!;
		expect(same.value).toBe(0);
		const shifted = psiFromSamples(baseline, baseline.map((v) => v + 30))!;
		expect(shifted.value).toBeGreaterThan(0.25);
		const { labels } = binSamples(baseline, baseline);
		expect(labels[0]).toBe("< 10");
		expect(labels[labels.length - 1]).toBe("≥ 90");
	});

	it("gives a column with one value no index, and reads numbers from text", () => {
		expect(psiFromSamples([1, 1, 1], [1, 2])).toBeNull();
		expect(numbers(["1", " 2.5", "", "x", "-3"])).toEqual([1, 2.5, -3]);
	});
});
