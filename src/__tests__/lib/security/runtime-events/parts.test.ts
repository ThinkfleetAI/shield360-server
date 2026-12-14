/**
 * @jest-environment node
 *
 * SHIELD: security overview perf — found 2026-11-16: /security took 22 s to
 * settle because its WAF count and its detections list each ran all four
 * 7-day scans (list, series, summary, top) when each shows one. A caller now
 * names its parts and the others are not read.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(async () => ({ data: [] })), OTEL_LOGS_TABLE_NAME: "otel_logs" }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "db.otel_traces" })), queryScopedTracesSql: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { dataCollector } from "@/lib/platform/common";
import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";
import { readRuntimeEvents } from "@/lib/security/runtime-events/read";
import { ALL_RUNTIME_PARTS, parseRuntimeParts } from "@/lib/security/runtime-events/shared";

const window = { start: new Date("2026-11-09T00:00:00Z"), end: new Date("2026-11-16T00:00:00Z") };
const traces = queryScopedTracesSql as jest.Mock;
const logs = dataCollector as jest.Mock;
const sqlOf = (mock: jest.Mock, at = 0) => String(mock.mock.calls[at][0]);

beforeEach(() => {
	jest.clearAllMocks();
	traces.mockResolvedValue({ data: [{ key: "blocked", count: 3 }] });
});

describe("parseRuntimeParts", () => {
	it("reads every part when none is named", () => {
		expect(parseRuntimeParts(null)).toBe(ALL_RUNTIME_PARTS);
		expect(parseRuntimeParts("")).toBe(ALL_RUNTIME_PARTS);
	});

	it("reads only the parts named, and refuses an unknown one", () => {
		expect(Array.from(parseRuntimeParts("summary, list") ?? [])).toEqual(["summary", "list"]);
		expect(parseRuntimeParts("summary,everything")).toBeNull();
	});
});

describe("readRuntimeEvents with parts", () => {
	it("runs only the WAF summary scan for a count", async () => {
		const answer = await readRuntimeEvents("cfg_a", "waf", window, {}, 1, false, new Set(["summary"]));
		expect(traces).toHaveBeenCalledTimes(1);
		expect(sqlOf(traces)).toMatch(/GROUP BY key/);
		expect(answer).toMatchObject({ rows: [], series: [], summary: { total: 3, top: [] } });
	});

	it("runs only the list scan for a detections list", async () => {
		await readRuntimeEvents("cfg_a", "waf", window, {}, 200, false, new Set(["list"]));
		expect(traces).toHaveBeenCalledTimes(1);
		expect(sqlOf(traces)).toMatch(/ORDER BY ev_ts DESC LIMIT 200/);
		await readRuntimeEvents("cfg_a", "tetragon", window, {}, 200, false, new Set(["list"]));
		expect(logs).toHaveBeenCalledTimes(1);
	});

	it("still runs all four when no parts are named", async () => {
		await readRuntimeEvents("cfg_a", "waf", window, {}, 200);
		expect(traces).toHaveBeenCalledTimes(4);
	});
});
