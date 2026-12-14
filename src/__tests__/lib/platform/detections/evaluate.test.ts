/**
 * @jest-environment node
 *
 * SHIELD: how each kind of detection decides, on fixtures: thresholds per
 * group and window, baselines against a group's own history, sequences by
 * the same subject within a time, first sightings, silences — over rows a
 * query returned and over PostgreSQL events evaluated in memory — and how an
 * evaluation reads (which query, which reader) without a database.
 */
import {
	DetectionRangeError,
	absenceMatches,
	baselineMatches,
	baselineScore,
	baselineStats,
	bucketRowsFromEvents,
	evaluateDefinition,
	firstSeenMatches,
	percentile,
	sequenceMatches,
	thresholdMatches,
	type BucketRow,
	type DetectionReader,
	type EventRow,
} from "@/lib/platform/detections/evaluate";
import type { AbsenceDefinition, BaselineDefinition, DetectionDefinition, FirstSeenDefinition, SequenceDefinition, ThresholdDefinition } from "@/lib/platform/detections/types";

const END = new Date("2026-10-01T12:00:00.000Z");
const H = 3600_000;
const at = (hoursAgo: number) => END.getTime() - hoursAgo * H;

const threshold: ThresholdDefinition = {
	kind: "threshold",
	signal: "guard_decisions",
	filters: [],
	aggregate: { fn: "count" },
	groupBy: "person",
	comparator: "gt",
	value: 20,
	windowMinutes: 60,
};

const baseline: BaselineDefinition = {
	kind: "baseline",
	signal: "usage",
	filters: [],
	aggregate: { fn: "sum", measure: "cost_usd" },
	groupBy: "person",
	windowMinutes: 60,
	historyDays: 1,
	seasonality: "none",
	method: "ratio",
	threshold: 3,
	minVolume: 5,
};

const row = (g: string, b: number, v: number): BucketRow => ({ g, b, v, n: v, first_ms: at(b + 1), last_ms: at(b) - 1 });

describe("threshold", () => {
	it("fires per group whose value passes the comparison, worst first", () => {
		const matches = thresholdMatches(threshold, [row("ann", 0, 21), row("bob", 0, 20), row("cy", 0, 40)], { end: END, windowMinutes: 60, evalBuckets: 1 });
		expect(matches.map((x) => [x.groupKey, x.value])).toEqual([
			["cy", 40],
			["ann", 21],
		]);
		expect(matches[0]).toMatchObject({ parts: [{ dimension: "person", value: "cy" }], threshold: 20, windowEnd: END.toISOString(), windowStart: new Date(at(1)).toISOString() });
	});

	it("only evaluates the windows asked for, and ranks 'below' lowest first", () => {
		const below: ThresholdDefinition = { ...threshold, comparator: "lt", value: 5 };
		const matches = thresholdMatches(below, [row("a", 0, 4), row("b", 0, 1), row("c", 1, 0)], { end: END, windowMinutes: 60, evalBuckets: 1 });
		expect(matches.map((x) => x.groupKey)).toEqual(["b", "a"]);
		expect(thresholdMatches(below, [row("c", 1, 0)], { end: END, windowMinutes: 60, evalBuckets: 2 })[0].windowEnd).toBe(new Date(at(1)).toISOString());
	});

	it("has no parts when nothing is grouped", () => {
		expect(thresholdMatches({ ...threshold, groupBy: null }, [row("", 0, 30)], { end: END, windowMinutes: 60, evalBuckets: 1 })[0].parts).toEqual([]);
	});
});

describe("baseline", () => {
	const plan = { end: END, windowMinutes: 60, evalBuckets: 1, historyBuckets: 24, stride: 1 };
	const history = (g: string, values: number[]) => values.map((v, i) => row(g, i + 1, v));

	it("computes mean and spread over every earlier bucket, empty ones as zero", () => {
		expect(baselineStats([2, 4, 4, 4, 5, 5, 7, 9])).toEqual({ mean: 5, stddev: 2, samples: 8, nonZero: 8 });
		expect(baselineScore("zscore", 11, { mean: 5, stddev: 2, samples: 8, nonZero: 8 })).toBe(3);
		expect(baselineScore("ratio", 15, { mean: 5, stddev: 2, samples: 8, nonZero: 8 })).toBe(3);
		// A flat history does not make every rise infinite: the spread has a floor.
		expect(baselineScore("zscore", 6, { mean: 5, stddev: 0, samples: 5, nonZero: 5 })).toBe(2);
	});

	it("fires on a rise to the multiple of the group's own norm", () => {
		const rows = [row("ann", 0, 30), ...history("ann", Array(24).fill(10)), row("bob", 0, 25), ...history("bob", Array(24).fill(10))];
		const matches = baselineMatches(baseline, rows, plan);
		expect(matches.map((x) => x.groupKey)).toEqual(["ann"]);
		expect(matches[0].baseline).toEqual({ mean: 10, stddev: 0, score: 3 });
	});

	it("needs the volume floor and a norm to compare with", () => {
		// Below the floor.
		expect(baselineMatches(baseline, [row("ann", 0, 4), ...history("ann", Array(24).fill(1))], plan)).toEqual([]);
		// Too little history: two earlier buckets with anything in them.
		expect(baselineMatches(baseline, [row("ann", 0, 100), row("ann", 3, 1), row("ann", 7, 1)], plan)).toEqual([]);
		expect(baselineMatches(baseline, [row("ann", 0, 100), row("ann", 3, 1), row("ann", 7, 1), row("ann", 9, 1)], plan)).toHaveLength(1);
	});

	it("compares only with the same window of earlier weeks under seasonality", () => {
		const weekly = { ...plan, historyBuckets: 2 * 168, stride: 168 };
		const rows = [row("ann", 0, 30), row("ann", 168, 10), row("ann", 336, 10), row("ann", 5, 1000)];
		const [match] = baselineMatches({ ...baseline, method: "ratio" }, rows, weekly);
		expect(match.baseline?.mean).toBe(10);
	});

	it("scores by z-score when asked", () => {
		const rows = [row("ann", 0, 20), ...history("ann", [8, 12, 8, 12, 8, 12, 8, 12])];
		expect(baselineMatches({ ...baseline, method: "zscore", threshold: 3 }, rows, { ...plan, historyBuckets: 8 })[0].baseline?.score).toBe(5);
	});
});

describe("sequence", () => {
	const def: SequenceDefinition = { kind: "sequence", subject: "session", first: { signal: "agent_tool_calls", filters: [] }, then: { signal: "agent_tool_calls", filters: [] }, withinMinutes: 10, windowMinutes: 60 };
	const windowStart = new Date(at(1));
	const min = 60_000;

	it("pairs A with the first B by the same subject within the time", () => {
		const first = [
			{ s: "s1", at_ms: at(0.5) },
			{ s: "s2", at_ms: at(0.5) },
			{ s: "s3", at_ms: at(0.5) },
		];
		const then = [
			{ s: "s1", at_ms: at(0.5) + 5 * min },
			{ s: "s2", at_ms: at(0.5) + 11 * min },
			{ s: "s3", at_ms: at(0.5) - min },
		];
		const matches = sequenceMatches(def, first, then, windowStart, END);
		expect(matches.map((x) => x.groupKey)).toEqual(["s1"]);
		expect(matches[0]).toMatchObject({ parts: [{ dimension: "session", value: "s1" }], value: 1, firstAt: new Date(at(0.5)).toISOString(), lastAt: new Date(at(0.5) + 5 * min).toISOString() });
	});

	it("counts each A that a B followed, and only pairs completed in the window", () => {
		const first = [{ s: "s1", at_ms: at(0.9) }, { s: "s1", at_ms: at(0.8) }, { s: "s1", at_ms: at(1.5) }];
		const then = [{ s: "s1", at_ms: at(0.8) + min }, { s: "s1", at_ms: at(1.5) + min }];
		const [match] = sequenceMatches(def, first, then, windowStart, END);
		// Both A's in the window are followed by the same B; the pair completed before the window is not counted.
		expect(match.value).toBe(2);
		expect(sequenceMatches(def, [{ s: "s1", at_ms: at(0.9) }], [{ s: "s1", at_ms: at(0.9) }], windowStart, END)).toHaveLength(1);
	});
});

describe("first seen and absence", () => {
	const fs: FirstSeenDefinition = { kind: "first_seen", signal: "usage", filters: [], field: "model", groupBy: "person", lookbackDays: 30, windowMinutes: 60 };

	it("reports values whose first appearance is in the window, per group", () => {
		const rows = [
			{ g: "ann", val: "gpt-9", first_ms: at(0.5), last_ms: at(0.1), n: 3 },
			{ g: "ann", val: "gpt-5", first_ms: at(100), last_ms: at(0.1), n: 900 },
			{ g: "", val: "gpt-9", first_ms: at(0.5), last_ms: at(0.5), n: 1 },
		];
		const matches = firstSeenMatches(fs, rows, new Date(at(1)), END);
		expect(matches).toHaveLength(1);
		expect(matches[0]).toMatchObject({ groupKey: "ann\u0001gpt-9", parts: [{ dimension: "person", value: "ann" }, { dimension: "model", value: "gpt-9" }], count: 3 });
	});

	it("reports groups whose last report is older than the silence", () => {
		const def: AbsenceDefinition = { kind: "absence", signal: "collector_heartbeats", filters: [], groupBy: "machine", silentMinutes: 60, expectedDays: 1 };
		const rows = [
			{ g: "mac-1", first_ms: at(20), last_ms: at(3), n: 50 },
			{ g: "mac-2", first_ms: at(20), last_ms: at(0.5), n: 50 },
		];
		const matches = absenceMatches(def, rows, END);
		expect(matches.map((x) => x.groupKey)).toEqual(["mac-1"]);
		expect(matches[0].windowStart).toBe(new Date(at(1)).toISOString());
	});
});

describe("in memory", () => {
	it("works out the same buckets from events", () => {
		const events: EventRow[] = [
			{ at: at(0.5), fields: {}, dims: { person: "ann", model: "m1" }, measures: { cost_usd: 2 } },
			{ at: at(0.4), fields: {}, dims: { person: "ann", model: "m2" }, measures: { cost_usd: 3 } },
			{ at: at(1.5), fields: {}, dims: { person: "ann", model: "m1" }, measures: { cost_usd: 1 } },
			{ at: at(0.2), fields: {}, dims: { model: "m1" } },
		];
		const sum = bucketRowsFromEvents({ ...baseline, historyDays: 1 }, events, END, 60, 2);
		expect(sum.find((r) => r.b === 0)).toMatchObject({ g: "ann", v: 5, n: 2 });
		expect(sum.find((r) => r.b === 1)).toMatchObject({ g: "ann", v: 1 });
		const distinct = bucketRowsFromEvents({ ...threshold, aggregate: { fn: "distinct", dimension: "model" } }, events, END, 60, 1);
		expect(distinct).toEqual([expect.objectContaining({ g: "ann", v: 2 })]);
		const rate = bucketRowsFromEvents({ ...threshold, aggregate: { fn: "rate" }, groupBy: null }, events, END, 60, 1);
		expect(rate[0].v).toBeCloseTo(3 / 60);
	});
});

describe("evaluateDefinition", () => {
	function reader(rows: Record<string, unknown>[] = [], events: EventRow[] = []) {
		const r = {
			query: jest.fn(async () => rows),
			events: jest.fn(async () => events),
			prices: jest.fn(async () => [{ model: "gpt-5", input: 1, output: 10, cacheRead: 0, cacheWrite: 0 }]),
		};
		return r as typeof r & DetectionReader;
	}

	it("reads a collector signal with one bucketed query for the tenant", async () => {
		const r = reader([row("ann", 0, 25)]);
		const result = await evaluateDefinition(threshold, "cfg_a", { end: END }, r);
		expect(result.matches).toHaveLength(1);
		expect(r.query).toHaveBeenCalledTimes(1);
		const [sql, signal, tenant] = (r.query.mock.calls[0] as unknown) as [string, { key: string }, string];
		expect(sql).toContain("database_config_id = 'cfg_a'");
		expect(signal.key).toBe("guard_decisions");
		expect(tenant).toBe("cfg_a");
	});

	it("prices the models used before summing cost", async () => {
		const r = reader([]);
		r.query.mockResolvedValueOnce([{ model: "gpt-5" }]).mockResolvedValueOnce([]);
		await evaluateDefinition(baseline, "cfg_a", { end: END }, r);
		expect(r.prices).toHaveBeenCalledWith("cfg_a", ["gpt-5"]);
		expect((r.query.mock.calls[1] as unknown as [string])[0]).toContain("transform(model, ['gpt-5']");
	});

	it("evaluates a PostgreSQL signal in memory, with its filters", async () => {
		const events: EventRow[] = [
			{ at: at(0.5), fields: { kind: "collector.tamper" }, dims: { machine: "mac-1" } },
			{ at: at(0.5), fields: { kind: "budget.exceeded" }, dims: { machine: "mac-2" } },
		];
		const def: ThresholdDefinition = { ...threshold, signal: "alert_events", groupBy: "machine", value: 0, filters: [{ field: "kind", operator: "equals", value: "collector.tamper" }] };
		const r = reader([], events);
		const result = await evaluateDefinition(def, "cfg_a", { end: END }, r);
		expect(result.matches.map((x) => x.groupKey)).toEqual(["mac-1"]);
		expect(r.query).not.toHaveBeenCalled();
	});

	it("runs a sequence across a PostgreSQL and a ClickHouse signal", async () => {
		const def: DetectionDefinition = {
			kind: "sequence",
			subject: "machine",
			first: { signal: "alert_events", filters: [{ field: "kind", operator: "equals", value: "collector.tamper" }] },
			then: { signal: "agent_tool_calls", filters: [] },
			withinMinutes: 60,
			windowMinutes: 120,
		};
		const r = reader([{ s: "mac-1", at_ms: at(0.5) }], [{ at: at(0.9), fields: { kind: "collector.tamper" }, dims: { machine: "mac-1" } }]);
		const result = await evaluateDefinition(def, "cfg_a", { end: END }, r);
		expect(result.matches.map((x) => x.groupKey)).toEqual(["mac-1"]);
	});

	it("reports a signal with no table yet as unavailable, not as a failure", async () => {
		const r = reader();
		r.query.mockRejectedValue(new Error("Code: 60. DB::Exception: Table shield360_guard_events doesn't exist (UNKNOWN_TABLE)"));
		await expect(evaluateDefinition(threshold, "cfg_a", { end: END }, r)).resolves.toEqual({ matches: [], truncated: false, unavailable: ["guard_decisions"] });
		r.query.mockRejectedValue(new Error("Code: 241. Memory limit exceeded"));
		await expect(evaluateDefinition(threshold, "cfg_a", { end: END }, r)).rejects.toThrow("Memory limit");
	});

	it("previews every window in the range, and refuses a range too long for the window", async () => {
		const r = reader([row("ann", 0, 25), row("ann", 23, 30), row("ann", 24, 99)]);
		const result = await evaluateDefinition(threshold, "cfg_a", { end: END, rangeMinutes: 24 * 60 }, r);
		expect(result.matches.map((x) => x.value)).toEqual([30, 25]);
		await expect(evaluateDefinition({ ...threshold, windowMinutes: 5 }, "cfg_a", { end: END, rangeMinutes: 30 * 24 * 60 }, r)).rejects.toBeInstanceOf(DetectionRangeError);
	});

	it("caps what it returns, and says so", async () => {
		const r = reader(Array.from({ length: 250 }, (_, i) => row(`p${i}`, 0, 100 + i)));
		const result = await evaluateDefinition(threshold, "cfg_a", { end: END }, r);
		expect(result.matches).toHaveLength(200);
		expect(result.truncated).toBe(true);
		expect(result.matches[0].value).toBe(349);
	});
});

// SHIELD: security per app — avg and p95 worked out in memory as SQL does.
describe("avg and p95", () => {
	const events: EventRow[] = [1, 2, 3, 4, 100].map((v, i) => ({ at: at(0.5) + i, fields: {}, dims: { app: "checkout-api" }, measures: { duration_ms: v, errors: v > 50 ? 1 : 0 } }));

	it("averages a measure per group: an error rate from a 0/1 measure", () => {
		const [cell] = bucketRowsFromEvents({ ...threshold, groupBy: "app", aggregate: { fn: "avg", measure: "errors" } }, events, END, 60, 1);
		expect(cell).toMatchObject({ g: "checkout-api", v: 0.2, n: 5 });
	});

	it("takes the 95th percentile by linear interpolation", () => {
		const [cell] = bucketRowsFromEvents({ ...threshold, groupBy: "app", aggregate: { fn: "p95", measure: "duration_ms" } }, events, END, 60, 1);
		expect(cell.v).toBeCloseTo(80.8, 5);
		expect(percentile([], 0.95)).toBe(0);
		expect(percentile([7], 0.95)).toBe(7);
	});
});
