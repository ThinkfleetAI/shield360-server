/** @jest-environment node */
// SHIELD: unified explore — "Both" reads each source through its own facade,
// bounded (the window, a LIMIT, keyset cursors), asks for no span count, and
// gives spans the same question the logs are asked.
const mockGetLogs = jest.fn();
const mockGetLogsSummary = jest.fn();
const mockListTraceRecords = jest.fn();
const mockGetTraceSummary = jest.fn();

jest.mock("@/lib/platform/logs/read", () => ({
	getLogs: (...a: unknown[]) => mockGetLogs(...a),
	getLogsSummary: (...a: unknown[]) => mockGetLogsSummary(...a),
}));
jest.mock("@/lib/platform/traces/read", () => ({
	listTraceRecords: (...a: unknown[]) => mockListTraceRecords(...a),
	getTraceSummary: (...a: unknown[]) => mockGetTraceSummary(...a),
}));

import { readExploreHistogram, readExplorePage, spanExploreConfig } from "@/lib/platform/explore/read";
import { MAX_FILTER_CLAUSES } from "@/lib/platform/filter-query/model";
import { encodeLogCursor } from "@/lib/platform/logs/stream";
import type { MetricParams } from "@/lib/platform/common";

const params: MetricParams = { timeLimit: { start: "2026-11-24T00:00:00.000Z", end: "2026-11-24T12:00:00.000Z", type: "CUSTOM" }, selectedConfig: { services: ["api"], search: "timeout" }, environment: "production" };
const logCursor = encodeLogCursor({ ts: "2026-11-24 10:00:00.000000000", part: "all_1_1_0", row: 3 });

beforeEach(() => {
	mockGetLogs.mockReset().mockResolvedValue({ err: null, records: [{ rowId: "l1", Timestamp: "2026-11-24 10:00:01.000000000", streamCursor: logCursor }] });
	mockListTraceRecords.mockReset().mockResolvedValue({ err: null, records: [{ SpanId: "s1", TraceId: "t1", Timestamp: "2026-11-24 10:00:02.000000000" }] });
	mockGetLogsSummary.mockReset().mockResolvedValue({ err: null, buckets: [{ label: "2026-11-24 10:00:00", count: 2 }] });
	mockGetTraceSummary.mockReset().mockResolvedValue({ err: null, buckets: [{ label: "2026-11-24 10:00:00", count: 5 }] });
});

describe("spanExploreConfig", () => {
	it("drops the log-only filters and asks spans the same question", () => {
		const config = spanExploreConfig({ services: ["api"], search: "timeout", severities: ["error"], logSources: ["app"], traceIds: ["abc123", "x' OR 1=1"], spanIds: ["def"] });
		expect(config).toEqual({
			services: ["api"],
			filterClauses: [
				{ scope: "field", key: "span_name", op: "contains", values: ["timeout"] },
				{ scope: "field", key: "trace_id", op: "is", values: ["abc123"] },
				{ scope: "field", key: "span_id", op: "is", values: ["def"] },
			],
		});
	});

	it("never makes a full filter invalid", () => {
		const full = Array.from({ length: MAX_FILTER_CLAUSES }, (_, i) => ({ scope: "attribute", key: `k${i}`, op: "is", values: ["v"] }));
		expect((spanExploreConfig({ filterClauses: full, search: "x" }).filterClauses as unknown[]).length).toBe(MAX_FILTER_CLAUSES);
	});
});

describe("readExplorePage", () => {
	it("reads a bounded, newest-first page of each, with no span count", async () => {
		const page = await readExplorePage(params, { logs: true, spans: true }, { logs: {}, spans: {} }, 50);
		expect(mockGetLogs).toHaveBeenCalledWith(expect.objectContaining({ timeLimit: params.timeLimit, limit: 50, offset: 0, sorting: { type: "Timestamp", direction: "desc" }, environment: "production" }));
		const [spanParams, opts] = mockListTraceRecords.mock.calls[0];
		expect(spanParams).toMatchObject({ timeLimit: params.timeLimit, limit: 50, offset: 0 });
		expect(spanParams.selectedConfig.search).toBeUndefined();
		expect(opts).toEqual({ count: false, loops: false });
		expect(page.rows.map((r) => r.id)).toEqual(["s1", "l1"]);
		expect(page.err).toBeNull();
	});

	it("continues each source from its cursor, never by OFFSET", async () => {
		await readExplorePage(params, { logs: true, spans: true }, { logs: { cursor: logCursor }, spans: { cursor: { ts: "2026-11-24 10:00:02.000000000", spanId: "s1" } } }, 25);
		expect(mockGetLogs).toHaveBeenCalledWith(expect.objectContaining({ offset: 0, logDirection: "older", logCursor: { ts: "2026-11-24 10:00:00.000000000", part: "all_1_1_0", row: 3 } }));
		expect(mockListTraceRecords.mock.calls[0][0]).toMatchObject({ offset: 0, cursor: { ts: "2026-11-24 10:00:02.000000000", spanId: "s1" } });
	});

	it("reads only the sources asked for, and none that is done", async () => {
		await readExplorePage(params, { logs: true, spans: false }, { logs: {}, spans: {} }, 10);
		expect(mockListTraceRecords).not.toHaveBeenCalled();
		await readExplorePage(params, { logs: true, spans: true }, { logs: { done: true }, spans: {} }, 10);
		expect(mockGetLogs).toHaveBeenCalledTimes(1);
	});

	it("shows the source that answered when the other fails, and is an error only when all fail", async () => {
		mockListTraceRecords.mockResolvedValue({ err: "boom" });
		const partial = await readExplorePage(params, { logs: true, spans: true }, { logs: {}, spans: {} }, 10);
		expect(partial.err).toBeNull();
		expect(partial.errors).toEqual({ spans: "boom" });
		expect(partial.rows.map((r) => r.kind)).toEqual(["log"]);
		expect(partial.nextCursor?.spans).toEqual({});
		mockGetLogs.mockResolvedValue({ err: "down", records: [] });
		expect((await readExplorePage(params, { logs: true, spans: true }, { logs: {}, spans: {} }, 10)).err).toBe("down");
	});
});

describe("readExploreHistogram", () => {
	it("merges the two series, with the spans asked the logs' question", async () => {
		const result = await readExploreHistogram(params, { logs: true, spans: true });
		expect(result.buckets).toEqual([expect.objectContaining({ logs: 2, spans: 5 })]);
		expect(result.totals).toEqual({ logs: 2, spans: 5 });
		expect(mockGetTraceSummary.mock.calls[0][0].selectedConfig.search).toBeUndefined();
		expect(mockGetTraceSummary.mock.calls[0][1]).toBe("traces");
		expect(mockGetTraceSummary.mock.calls[0][2]).toBe(false);
	});
});
