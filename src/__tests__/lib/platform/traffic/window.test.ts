/**
 * @jest-environment node
 */
import {
	parseTrafficEdgeInput,
	parseTrafficWindow,
	timelineBucketSeconds,
	TRAFFIC_LIMITS,
	windowSql,
} from "@/lib/platform/traffic/window";

const NOW = new Date("2026-09-29T12:00:00.000Z");
const qs = (q: string) => new URLSearchParams(q);

describe("parseTrafficWindow", () => {
	it("defaults to the last hour", () => {
		const r = parseTrafficWindow(qs(""), NOW);
		expect(r.ok && r.value.end).toEqual(NOW);
		expect(r.ok && NOW.getTime() - r.value.start.getTime()).toBe(TRAFFIC_LIMITS.defaultWindowMs);
	});

	it.each([
		["only a start", "start=2026-09-29T10:00:00Z"],
		["only an end", "end=2026-09-29T10:00:00Z"],
		["an unparseable date", "start=yesterday-ish&end=2026-09-29T10:00:00Z"],
		["start after end", "start=2026-09-29T11:00:00Z&end=2026-09-29T10:00:00Z"],
		["start equal to end", "start=2026-09-29T10:00:00Z&end=2026-09-29T10:00:00Z"],
		["a window over 92 days", "start=2026-01-01T00:00:00Z&end=2026-09-29T00:00:00Z"],
	])("refuses %s", (_label, q) => {
		expect(parseTrafficWindow(qs(q), NOW).ok).toBe(false);
	});

	it("accepts a valid window", () => {
		const r = parseTrafficWindow(qs("start=2026-09-29T10:00:00Z&end=2026-09-29T11:00:00Z"), NOW);
		expect(r.ok && r.value.start.toISOString()).toBe("2026-09-29T10:00:00.000Z");
	});
});

describe("parseTrafficEdgeInput", () => {
	it.each([
		["a missing kind", "target=gpt-4o"],
		["an unknown kind", "kind=span&target=x"],
		["a missing target", "kind=model"],
		["a blank target", "kind=model&target=%20%20"],
		["a control character", "kind=tool&target=a%00b"],
		["an overlong target", `kind=host&target=${"a".repeat(513)}`],
	])("refuses %s", (_label, q) => {
		expect(parseTrafficEdgeInput(qs(q), NOW).ok).toBe(false);
	});

	it("keeps a target with quotes intact for escaping later", () => {
		const r = parseTrafficEdgeInput(qs("kind=tool&target=it's"), NOW);
		expect(r.ok && r.value).toMatchObject({ kind: "tool", target: "it's" });
	});
});

describe("timelineBucketSeconds", () => {
	it("picks a readable step that gives at most the requested number of bars", () => {
		const hour = { start: new Date(0), end: new Date(3_600_000) };
		expect(timelineBucketSeconds(hour)).toBe(60);
		const week = { start: new Date(0), end: new Date(7 * 86_400_000) };
		expect(timelineBucketSeconds(week)).toBe(10800);
	});
});

describe("windowSql", () => {
	it("bounds both ends with fixed-format literals", () => {
		expect(windowSql({ start: new Date("2026-09-29T10:00:00Z"), end: new Date("2026-09-29T11:00:00Z") })).toBe(
			"Timestamp >= parseDateTimeBestEffort('2026-09-29T10:00:00.000Z') AND Timestamp <= parseDateTimeBestEffort('2026-09-29T11:00:00.000Z')"
		);
	});
});
