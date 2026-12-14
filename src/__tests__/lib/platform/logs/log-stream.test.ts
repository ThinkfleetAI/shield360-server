/**
 * @jest-environment node
 *
 * SHIELD: log stream — every log read orders ties the same way (Timestamp,
 * then the row's part and offset), a cursor encodes one line's position and
 * only a well-formed one decodes, the list continues from a cursor with bound
 * values and no OFFSET or count, and the surrounding lines page from a line
 * inside the anchor's window.
 */
jest.mock("@/lib/platform/common", () => ({
	OTEL_LOGS_TABLE_NAME: "otel_logs",
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	OTEL_METRICS_GAUGE_TABLE_NAME: "otel_metrics_gauge",
	OTEL_METRICS_SUM_TABLE_NAME: "otel_metrics_sum",
	OTEL_METRICS_HISTOGRAM_TABLE_NAME: "otel_metrics_histogram",
	OTEL_METRICS_SUMMARY_TABLE_NAME: "otel_metrics_summary",
	OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME: "otel_metrics_exponential_histogram",
	dataCollector: jest.fn(),
}));
jest.mock("@/helpers/server/platform", () => ({
	dateTruncGroupingLogic: jest.fn(() => "hour"),
	getFilterWhereCondition: jest.fn(() => "trace_filter = 1"),
}));

import { dataCollector } from "@/lib/platform/common";
import { getLogs } from "@/lib/platform/observability";
import { buildLogContextPageQuery, buildLogContextQueries, toLogContext } from "@/lib/platform/logs/context";
import { readLogContext } from "@/lib/platform/logs/context-read";
import { buildDetailEventsQuery, buildDetailLogsQuery } from "@/lib/infrastructure/kube-sql";
import { metricParamsToShield360Query, toMetricParams } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { denormalizeLogToClickHouseRow, normalizeLogRow } from "@/lib/platform/connectors/datasource/clickhouse/normalize";
import { decodeLogCursor, encodeLogCursor, isLogStreamDirection, logCursorWhere, logOrderBy, logRowCursor, withStreamCursor } from "@/lib/platform/logs/stream";

const collector = dataCollector as jest.Mock;
const timeLimit = { type: "CUSTOM", start: "2026-10-28T00:00:00.000Z", end: "2026-10-29T00:00:00.000Z" };
const position = { ts: "2026-10-28 12:00:00.123000000", part: "20261028_7_7_0", row: 41 };

beforeEach(() => {
	jest.clearAllMocks();
	collector.mockResolvedValue({ data: [], err: null });
});

describe("the order every log read uses", () => {
	it("breaks Timestamp ties by part and offset, the same way in both directions", () => {
		expect(logOrderBy("desc")).toBe("ORDER BY Timestamp DESC, _part DESC, _part_offset DESC");
		expect(logOrderBy("asc")).toBe("ORDER BY Timestamp ASC, _part ASC, _part_offset ASC");
	});

	it("is the list's default, its oldest-first order, and the tie order under any other sort", async () => {
		await getLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: {} } as never);
		expect(collector.mock.calls[1][0].query).toContain("ORDER BY Timestamp DESC, _part DESC, _part_offset DESC");
		collector.mockClear();
		await getLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: {}, sorting: { type: "Timestamp", direction: "asc" } } as never);
		expect(collector.mock.calls[1][0].query).toContain("ORDER BY Timestamp ASC, _part ASC, _part_offset ASC");
		collector.mockClear();
		await getLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: {}, sorting: { type: "SeverityNumber", direction: "desc" } } as never);
		expect(collector.mock.calls[1][0].query).toContain("ORDER BY SeverityNumber DESC, Timestamp DESC, _part DESC, _part_offset DESC");
	});

	it("is the surrounding lines' order on both sides", () => {
		const q = buildLogContextQueries("otel_logs", { at: position.ts, service: "orders", lines: 20 });
		expect(q.before.sql).toContain("ORDER BY Timestamp DESC, _part DESC, _part_offset DESC");
		expect(q.after.sql).toContain("ORDER BY Timestamp ASC, _part ASC, _part_offset ASC");
	});

	it("is the infrastructure page's order for log lines and events", () => {
		const window = { since: new Date("2026-10-28T00:00:00Z"), until: new Date("2026-10-28T06:00:00Z") };
		expect(buildDetailLogsQuery({ kind: "pod", name: "p", namespace: "n" } as never, window as never).sql).toContain(logOrderBy("desc"));
		expect(buildDetailEventsQuery({ kind: "pod", name: "p", namespace: "n" } as never, window as never).sql).toContain(logOrderBy("desc"));
	});
});

describe("cursors", () => {
	it("round-trip a position as an opaque, URL-safe string", () => {
		const cursor = encodeLogCursor(position);
		expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
		expect(decodeLogCursor(cursor)).toEqual(position);
	});

	it("are absent when nothing was sent", () => {
		expect(decodeLogCursor(undefined)).toBeNull();
		expect(decodeLogCursor(null)).toBeNull();
		expect(decodeLogCursor("")).toBeNull();
	});

	const b64 = (value: unknown) => Buffer.from(JSON.stringify(value), "latin1").toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
	it.each([
		["not a string", { ts: position.ts }],
		["not base64url", "abc+/="],
		["too long", "a".repeat(513)],
		["not JSON", b64("x").slice(0, -2) + "!!"],
		["an object, not the tuple", b64(position)],
		["a timestamp that is not ClickHouse's", b64(["2026-10-28T12:00:00Z", position.part, 1])],
		["SQL in the timestamp", b64(["2026-10-28 12:00:00' OR 1=1 --", position.part, 1])],
		["SQL in the part", b64([position.ts, "p' OR '1", 1])],
		["a negative offset", b64([position.ts, position.part, -1])],
		["a fractional offset", b64([position.ts, position.part, 1.5])],
		["an offset as text", b64([position.ts, position.part, "1"])],
		["extra fields", b64([position.ts, position.part, 1, "x"])],
	])("refuse %s", (_why, raw) => {
		expect(decodeLogCursor(raw)).toBe("invalid");
	});

	it("refuse to encode a position that would not decode", () => {
		expect(() => encodeLogCursor({ ...position, part: "a b" })).toThrow();
	});

	it("come from the position columns a read selects, which are then dropped", () => {
		const raw = { rowId: "9", Body: "hi", __streamTs: position.ts, __streamPart: position.part, __streamRow: "41" };
		expect(logRowCursor(raw)).toBe(encodeLogCursor(position));
		expect(withStreamCursor(raw)).toEqual({ rowId: "9", Body: "hi", streamCursor: encodeLogCursor(position) });
		expect(withStreamCursor({ rowId: "9" })).toEqual({ rowId: "9" });
	});

	it("survive the adapter's normalize and denormalize", () => {
		const cursor = encodeLogCursor(position);
		expect(denormalizeLogToClickHouseRow(normalizeLogRow({ rowId: "9", Timestamp: position.ts, Body: "hi", streamCursor: cursor })).streamCursor).toBe(cursor);
	});

	it("know their two directions", () => {
		expect(isLogStreamDirection("older")).toBe(true);
		expect(isLogStreamDirection("newer")).toBe(true);
		expect(isLogStreamDirection("sideways")).toBe(false);
	});
});

describe("continuing the list from a cursor", () => {
	it("keeps strictly older lines with every value bound, newest first, no OFFSET and no count", async () => {
		await getLogs({ timeLimit, limit: 100, offset: 500, selectedConfig: {}, logCursor: position, logDirection: "older" } as never);
		expect(collector).toHaveBeenCalledTimes(1);
		const { query, query_params } = collector.mock.calls[0][0];
		expect(query).not.toContain("COUNT(");
		expect(query).toContain("OFFSET 0");
		expect(query).toContain("ORDER BY Timestamp DESC, _part DESC, _part_offset DESC");
		expect(query).toContain("Timestamp < toDateTime64({streamTs:String}, 9)");
		expect(query).toContain("_part_offset < {streamRow:UInt64}");
		expect(query).not.toContain(position.part);
		expect(query_params).toMatchObject({ streamTs: position.ts, streamPart: position.part, streamRow: 41 });
		// The window still bounds the read.
		expect(query).toMatch(/Timestamp >= |TimestampTime >= |parseDateTime/);
	});

	it("reads newer lines oldest first", async () => {
		await getLogs({ timeLimit, limit: 100, offset: 0, selectedConfig: {}, logCursor: position, logDirection: "newer" } as never);
		const { query } = collector.mock.calls[0][0];
		expect(query).toContain("ORDER BY Timestamp ASC, _part ASC, _part_offset ASC");
		expect(query).toContain("Timestamp > toDateTime64({streamTs:String}, 9)");
		expect(query).toContain("_part_offset > {streamRow:UInt64}");
	});

	it("hands each row its cursor", async () => {
		collector.mockResolvedValueOnce({ data: [{ total: 1 }], err: null }).mockResolvedValueOnce({
			data: [{ rowId: "1", Body: "a", __streamTs: position.ts, __streamPart: position.part, __streamRow: 41 }],
			err: null,
		});
		const result = await getLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: {} } as never);
		expect(result.total).toBe(1);
		expect(result.records).toEqual([{ rowId: "1", Body: "a", streamCursor: encodeLogCursor(position) }]);
	});

	it("passes the cursor through the adapter's query mapping both ways", () => {
		const params = { timeLimit, limit: 100, selectedConfig: {}, logCursor: position, logDirection: "newer" } as never;
		const query = metricParamsToShield360Query(params, "logs");
		expect(query.logCursor).toEqual(position);
		expect(toMetricParams(query, "db-1")).toMatchObject({ logCursor: position, logDirection: "newer" });
	});

	it("binds the cursor in its own conjunct", () => {
		const bound: Record<string, unknown> = {};
		const sql = logCursorWhere(position, "older", bound);
		expect(sql.startsWith("TimestampTime <= toDateTime(")).toBe(true);
		expect(bound).toEqual({ streamTs: position.ts, streamPart: position.part, streamRow: 41 });
	});
});

describe("surrounding lines from a cursor", () => {
	const anchor = { at: "2026-11-02 12:00:05.000000000", service: "orders", lines: 50, scope: { key: "k8s.pod.name" as const, value: "p1" } };

	it("reads older lines inside the hour before the anchor, scoped and bound", () => {
		const q = buildLogContextPageQuery("otel_logs", anchor, position, "older");
		expect(q.sql).toContain("TimestampTime >= toDateTime(parseDateTime64BestEffort({at:String}, 9)) - {window:UInt32}");
		expect(q.sql).toContain("Timestamp < toDateTime64({streamTs:String}, 9)");
		expect(q.sql).toContain("ResourceAttributes[{scopeKey:String}] = {scopeValue:String}");
		expect(q.sql).toMatch(/ORDER BY Timestamp DESC, _part DESC, _part_offset DESC\nLIMIT 50$/);
		expect(q.params).toMatchObject({ service: "orders", scopeValue: "p1", streamPart: position.part });
	});

	it("reads newer lines inside the hour after the anchor", () => {
		const q = buildLogContextPageQuery("otel_logs", anchor, position, "newer");
		expect(q.sql).toContain("TimestampTime <= toDateTime(parseDateTime64BestEffort({at:String}, 9)) + {window:UInt32}");
		expect(q.sql).toMatch(/ORDER BY Timestamp ASC, _part ASC, _part_offset ASC\nLIMIT 50$/);
	});

	it("returns one page, oldest first, each line with its cursor", async () => {
		collector.mockResolvedValueOnce({
			data: [
				{ rowId: "2", Body: "b", TimestampText: position.ts, __streamTs: position.ts, __streamPart: position.part, __streamRow: 2 },
				{ rowId: "1", Body: "a", TimestampText: position.ts, __streamTs: position.ts, __streamPart: position.part, __streamRow: 1 },
			],
			err: null,
		});
		const lines = await readLogContext("db-1", { ...anchor, cursor: position, direction: "older" });
		expect(collector).toHaveBeenCalledTimes(1);
		expect(lines.map((l) => l.Body)).toEqual(["a", "b"]);
		expect(decodeLogCursor(lines[0].streamCursor)).toEqual({ ...position, row: 1 });
	});

	it("keeps the stream a line was written to", () => {
		expect(toLogContext([], [{ rowId: "1", Body: "x", Stream: "stderr" }])[0].Stream).toBe("stderr");
	});
});
