import {
	isNewestFirst,
	listKeysSql,
	listOrderBy,
	listRowsSql,
	listSliceStarts,
	nextListCursor,
	orderRowsByKeys,
	parseListCursor,
	type ListKey,
} from "@/lib/platform/request/list-page";

const key = (traceId: string, spanId: string, sec = 1_700_000_000): ListKey => ({
	TraceId: traceId,
	SpanId: spanId,
	ts: "2023-11-14 22:13:20.000000000",
	sec,
});

describe("parseListCursor", () => {
	it("accepts the cursors this module issues", () => {
		expect(parseListCursor({ ts: "2026-10-13 12:00:00.123456789", spanId: "a1b2c3" })).toEqual({
			ts: "2026-10-13 12:00:00.123456789",
			spanId: "a1b2c3",
		});
		expect(parseListCursor({ ts: "2026-10-13 12:00:00", spanId: "x" })).not.toBe("invalid");
	});

	it("treats a missing cursor as none", () => {
		expect(parseListCursor(undefined)).toBeNull();
		expect(parseListCursor(null)).toBeNull();
		expect(parseListCursor("")).toBeNull();
	});

	it("rejects anything that could reach SQL unescaped", () => {
		expect(parseListCursor({ ts: "2026-10-13 12:00:00' OR 1=1 --", spanId: "a" })).toBe("invalid");
		expect(parseListCursor({ ts: "2026-10-13 12:00:00", spanId: "a' OR '1'='1" })).toBe("invalid");
		expect(parseListCursor({ ts: 1, spanId: "a" })).toBe("invalid");
		expect(parseListCursor("2026-10-13")).toBe("invalid");
		expect(parseListCursor([])).toBe("invalid");
	});
});

describe("order", () => {
	it("breaks newest-first ties by SpanId and leaves other orders alone", () => {
		expect(isNewestFirst("ORDER BY Timestamp DESC")).toBe(true);
		expect(isNewestFirst("ORDER BY Timestamp ASC")).toBe(false);
		expect(listOrderBy("ORDER BY Timestamp DESC")).toBe("ORDER BY Timestamp DESC, SpanId DESC");
		expect(listOrderBy("ORDER BY toFloat64OrZero(x) DESC")).toBe("ORDER BY toFloat64OrZero(x) DESC");
	});
});

describe("listSliceStarts", () => {
	const end = Date.parse("2026-10-13T00:00:00Z") / 1000;

	it("tries 1, 3 and 7 days back from the end before the whole window", () => {
		expect(
			listSliceStarts({ start: "2026-09-13T00:00:00Z", end: "2026-10-13T00:00:00Z" })
		).toEqual([end - 86_400, end - 3 * 86_400, end - 7 * 86_400, null]);
	});

	it("skips slices no smaller than the window", () => {
		expect(
			listSliceStarts({ start: "2026-10-12T00:00:00Z", end: "2026-10-13T00:00:00Z" })
		).toEqual([null]);
		expect(
			listSliceStarts({ start: "2026-10-09T00:00:00Z", end: "2026-10-13T00:00:00Z" })
		).toEqual([end - 86_400, end - 3 * 86_400, null]);
	});

	it("reads the whole window when the window cannot be read", () => {
		expect(listSliceStarts(undefined)).toEqual([null]);
		expect(listSliceStarts({ start: "nonsense", end: "2026-10-13T00:00:00Z" })).toEqual([null]);
	});
});

describe("listKeysSql", () => {
	it("selects only the key columns, with the filter, slice, order and page", () => {
		const sql = listKeysSql({
			table: "otel_traces",
			where: "Timestamp >= parseDateTimeBestEffort('x')",
			orderBy: "ORDER BY Timestamp DESC, SpanId DESC",
			oneRowPerTrace: true,
			limit: 25,
			offset: 75,
			sliceStart: 1_700_000_000,
		});
		expect(sql).toMatch(/^SELECT TraceId, SpanId, toString\(Timestamp\) AS ts, toUnixTimestamp\(Timestamp\) AS sec\s+FROM otel_traces/);
		expect(sql).not.toContain("*");
		expect(sql).toContain("WHERE (Timestamp >= parseDateTimeBestEffort('x')) AND Timestamp >= toDateTime(1700000000)");
		expect(sql).toMatch(/ORDER BY Timestamp DESC, SpanId DESC\s+LIMIT 1 BY TraceId\s+LIMIT 25\s+OFFSET 75/);
	});
});

describe("listRowsSql", () => {
	it("reads the page's rows by key within the seconds the page spans", () => {
		const sql = listRowsSql({
			table: "otel_traces",
			where: "env",
			keys: [key("t1", "s1", 100), key("t2", "s2", 90), key("t1", "s1", 100)],
		});
		expect(sql).toContain("Timestamp >= toDateTime(90)");
		expect(sql).toContain("Timestamp < toDateTime(101)");
		expect(sql).toContain("(TraceId, SpanId) IN (('t1', 's1'), ('t2', 's2'))");
		expect(sql).toContain("AND (env)");
	});

	it("escapes key values", () => {
		const sql = listRowsSql({ table: "t", keys: [key("a'b", "c\\d")] });
		expect(sql).toContain("('a\\'b', 'c\\\\d')");
	});
});

describe("orderRowsByKeys", () => {
	it("returns rows in key order, keeps a key listed twice, and drops unknown keys", () => {
		const keys = [key("t2", "s2"), key("t1", "s1"), key("t2", "s2"), key("t9", "s9")];
		const rows = [
			{ TraceId: "t1", SpanId: "s1", v: 1 },
			{ TraceId: "t2", SpanId: "s2", v: 2 },
			{ TraceId: "t2", SpanId: "s2", v: 3 },
			{ TraceId: "t3", SpanId: "s3", v: 4 },
		];
		expect(orderRowsByKeys(keys, rows).map((r) => r.v)).toEqual([2, 1, 3]);
	});
});

describe("nextListCursor", () => {
	it("names the last row of a full page, and nothing for the last page", () => {
		const keys = [key("t1", "s1"), key("t2", "s2")];
		expect(nextListCursor(keys, 2)).toEqual({ ts: keys[1].ts, spanId: "s2" });
		expect(nextListCursor(keys, 3)).toBeNull();
		expect(nextListCursor([], 3)).toBeNull();
	});
});
