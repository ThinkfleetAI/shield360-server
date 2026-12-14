/** @jest-environment node */
// SHIELD: unified explore — log lines and spans merged newest first, each
// source continued from its own keyset cursor, and a cursor that this server
// did not issue refused.
import {
	compareExploreRows,
	decodeExploreCursor,
	encodeExploreCursor,
	exploreTimeKey,
	mergeExploreBuckets,
	mergeExplorePage,
	spanRowCursor,
	EXPLORE_MAX_OFFSET,
	type ExploreCursor,
} from "@/lib/platform/explore/merge";
import { encodeLogCursor } from "@/lib/platform/logs/stream";

const START: ExploreCursor = { logs: {}, spans: {} };
const cursorAt = (second: number, row = 0) => encodeLogCursor({ ts: `2026-11-24 10:00:${String(second).padStart(2, "0")}.000000000`, part: "all_1_1_0", row });
const log = (second: number, id = `l${second}`, withCursor = true) => ({
	rowId: id,
	Timestamp: `2026-11-24 10:00:${String(second).padStart(2, "0")}.000000000`,
	Body: `line ${second}`,
	...(withCursor ? { streamCursor: cursorAt(second) } : {}),
});
const span = (second: number, id = `s${second}`) => ({ SpanId: id, TraceId: "t1", Timestamp: `2026-11-24 10:00:${String(second).padStart(2, "0")}.500000000`, SpanName: "GET /", Duration: "1000000" });

describe("exploreTimeKey", () => {
	it("makes ClickHouse and ISO times sort as text, in UTC", () => {
		expect(exploreTimeKey("2026-11-24 10:00:01.5")).toBe("2026-11-24 10:00:01.500000000");
		expect(exploreTimeKey("2026-11-24T10:00:01Z")).toBe("2026-11-24 10:00:01.000000000");
		expect(exploreTimeKey("2026-11-24T12:00:01.250+02:00")).toBe("2026-11-24 10:00:01.250000000");
		expect(exploreTimeKey(new Date("2026-11-24T10:00:01.000Z"))).toBe("2026-11-24 10:00:01.000000000");
		for (const bad of ["", "now()", "2026-11-24' OR 1=1", null, undefined, {}]) expect(exploreTimeKey(bad)).toBe("");
	});

	it("keeps nanoseconds, so lines in one millisecond keep their order", () => {
		expect(exploreTimeKey("2026-11-24 10:00:01.000000002") > exploreTimeKey("2026-11-24 10:00:01.000000001")).toBe(true);
	});
});

describe("the explore cursor", () => {
	it("round-trips each source's place", () => {
		const cursor: ExploreCursor = { logs: { cursor: cursorAt(3) }, spans: { cursor: { ts: "2026-11-24 10:00:02.500000000", spanId: "s2" } } };
		expect(decodeExploreCursor(encodeExploreCursor(cursor))).toEqual(cursor);
		const offsets: ExploreCursor = { logs: { offset: 50 }, spans: { done: true } };
		expect(decodeExploreCursor(encodeExploreCursor(offsets))).toEqual(offsets);
		expect(decodeExploreCursor(undefined)).toEqual(START);
	});

	it.each([
		["not a string", 42],
		["not base64url", "a b+c"],
		["not JSON", Buffer.from("{nope").toString("base64url")],
		["a forged log position", Buffer.from(JSON.stringify({ l: "abc", s: null })).toString("base64url")],
		["a span position with SQL in it", Buffer.from(JSON.stringify({ l: null, s: ["2026-11-24 10:00:00' OR 1=1 --", "s1"] })).toString("base64url")],
		["a negative offset", Buffer.from(JSON.stringify({ l: { o: -5 }, s: null })).toString("base64url")],
		["an offset past the limit", Buffer.from(JSON.stringify({ l: { o: EXPLORE_MAX_OFFSET + 1 }, s: null })).toString("base64url")],
		["too long", "a".repeat(5000)],
	])("refuses %s", (_name, raw) => {
		expect(decodeExploreCursor(raw)).toBe("invalid");
	});

	it("names a span row's place by its exact Timestamp and SpanId", () => {
		expect(spanRowCursor(span(2))).toEqual({ ts: "2026-11-24 10:00:02.500000000", spanId: "s2" });
		expect(spanRowCursor({ SpanId: "s1", Timestamp: "2026-11-24T10:00:02.250Z" })).toEqual({ ts: "2026-11-24 10:00:02.250000000", spanId: "s1" });
		expect(spanRowCursor({ SpanId: "bad id!", Timestamp: "2026-11-24 10:00:02" })).toBeNull();
	});
});

describe("mergeExplorePage", () => {
	it("interleaves by time, newest first, and keeps only the page", () => {
		const { rows, next } = mergeExplorePage({ logs: [log(9), log(7), log(5)], spans: [span(8), span(6), span(4)], limit: 3, from: START });
		expect(rows.map((r) => `${r.kind}:${r.id}`)).toEqual(["log:l9", "span:s8", "log:l7"]);
		// Each source continues after the last of its rows that was kept.
		expect(next).toEqual({ logs: { cursor: cursorAt(7) }, spans: { cursor: { ts: "2026-11-24 10:00:08.500000000", spanId: "s8" } } });
	});

	it("keeps a source where it was when none of its rows made the page", () => {
		const from: ExploreCursor = { logs: { cursor: cursorAt(20) }, spans: {} };
		const { rows, next } = mergeExplorePage({ logs: [log(9), log(8)], spans: [span(15), span(14)], limit: 2, from });
		expect(rows.map((r) => r.id)).toEqual(["s15", "s14"]);
		expect(next?.logs).toEqual(from.logs);
	});

	it("ends a source once it returned less than a page and all of it was kept, and the list once both have", () => {
		const one = mergeExplorePage({ logs: [log(9)], spans: [span(8), span(7), span(6)], limit: 3, from: START });
		expect(one.next?.logs).toEqual({ done: true });
		expect(one.next?.spans).toEqual({ cursor: { ts: "2026-11-24 10:00:07.500000000", spanId: "s7" } });
		expect(mergeExplorePage({ logs: [log(2)], spans: [], limit: 3, from: START }).next).toBeNull();
	});

	it("continues a source whose rows carry no cursor by offset, bounded", () => {
		const { next } = mergeExplorePage({ logs: [log(9, "a", false), log(8, "b", false)], spans: [], limit: 2, from: { logs: { offset: 10 }, spans: { done: true } } });
		expect(next).toEqual({ logs: { offset: 12 }, spans: { done: true } });
		const capped = mergeExplorePage({ logs: [log(9, "a", false), log(8, "b", false)], spans: [], limit: 2, from: { logs: { offset: EXPLORE_MAX_OFFSET }, spans: { done: true } } });
		expect(capped.next).toBeNull();
	});

	it("leaves a source not read this time (it failed) where it was", () => {
		const from: ExploreCursor = { logs: { cursor: cursorAt(30) }, spans: {} };
		const { rows, next } = mergeExplorePage({ logs: null, spans: [span(8)], limit: 5, from });
		expect(rows.map((r) => r.kind)).toEqual(["span"]);
		expect(next).toEqual({ logs: from.logs, spans: { done: true } });
	});

	it("puts a span before the lines written at the same instant", () => {
		const at = "2026-11-24 10:00:01.000000000";
		const rows = [
			{ kind: "log" as const, id: "l", time: at, record: {} },
			{ kind: "span" as const, id: "s", time: at, record: {} },
		].sort(compareExploreRows);
		expect(rows.map((r) => r.kind)).toEqual(["span", "log"]);
	});

	it("drops a row with no time it can be placed by, and never loops on a page of them", () => {
		const { rows, next } = mergeExplorePage({ logs: [{ rowId: "x", Timestamp: "garbage" }], spans: [], limit: 1, from: { logs: {}, spans: { done: true } } });
		expect(rows).toEqual([]);
		expect(next).toBeNull();
	});
});

describe("mergeExploreBuckets", () => {
	it("adds the two series bucket by bucket, oldest first", () => {
		expect(
			mergeExploreBuckets(
				[{ label: "2026-11-24 10:05:00", count: 3 }, { label: "2026-11-24 10:00:00", count: 1 }],
				[{ label: "2026-11-24T10:00:00Z", count: 4 }]
			)
		).toEqual([
			{ label: "2026-11-24 10:00:00", at: Date.parse("2026-11-24T10:00:00Z"), logs: 1, spans: 4 },
			{ label: "2026-11-24 10:05:00", at: Date.parse("2026-11-24T10:05:00Z"), logs: 3, spans: 0 },
		]);
	});
});
