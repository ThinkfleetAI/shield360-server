/**
 * SHIELD: runtime events — over a long window the Edge report's panel
 * queries are the slowest reads. Found 2026-11-09: a 7-day drill-down page
 * failed whole ("Runtime events could not be loaded") when they timed out.
 * A failed panel read now leaves the panels out and says so; the events,
 * chart and totals are still answered.
 */
jest.mock("@/lib/platform/common", () => ({ dataCollector: jest.fn(), OTEL_LOGS_TABLE_NAME: "otel_logs" }));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({ traceReadScope: jest.fn(async () => ({ table: "db.otel_traces" })), queryScopedTracesSql: jest.fn() }));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));

import { queryScopedTracesSql } from "@/lib/platform/traces/clickhouse-read";
import { readRuntimeEvents } from "@/lib/security/runtime-events/read";

const window = { start: new Date("2026-11-02T00:00:00Z"), end: new Date("2026-11-09T00:00:00Z") };
const query = queryScopedTracesSql as jest.Mock;

beforeEach(() => query.mockReset());

it("answers the events and marks the panels failed when a panel read times out", async () => {
	let n = 0;
	// The four event reads come first; every later read is a panel.
	query.mockImplementation(async () => (++n <= 4 ? { data: [] } : { err: "Timeout exceeded: elapsed 20 seconds" }));
	const answer = await readRuntimeEvents("cfg_a", "waf", window, {}, 200, true);
	expect(answer.source).toBe("waf");
	expect(answer).toMatchObject({ rows: [], insightsFailed: true });
	expect((answer as { insights?: unknown }).insights).toBeUndefined();
});

it("still fails when the events themselves cannot be read", async () => {
	query.mockResolvedValue({ err: "down" });
	await expect(readRuntimeEvents("cfg_a", "waf", window, {}, 200, true)).rejects.toThrow();
});

it("says nothing about panels when they were read", async () => {
	query.mockResolvedValue({ data: [] });
	const answer = await readRuntimeEvents("cfg_a", "waf", window, {}, 200, true);
	expect((answer as { insightsFailed?: boolean }).insightsFailed).toBeUndefined();
});
