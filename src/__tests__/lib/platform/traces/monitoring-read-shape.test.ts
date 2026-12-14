// SHIELD: the agent page's Monitoring tab, as production asked for it:
// /agents/<id>?from=services&tab=monitoring&tr=3M&envs=production&services=dashful
//
// Its summary chart was refused by the 10-million-row read cap. otel_traces is
// PARTITION BY toDate(Timestamp) and ORDER BY (ServiceName, SpanName, ...), so
// a read pruned by the window and the service reads only that service's spans
// in those days. These tests pin that shape: the time bound and the service
// are plain conjuncts the table's keys can use, never inside an OR.

const mockDataCollector = jest.fn();
const mockScopedRead = jest.fn();

// SHIELD: these suites pin the otel_traces reads; the rollup and index paths
// have their own suites (telemetry/trace-rollups*.test.ts).
jest.mock("@/lib/platform/telemetry/trace-rollups/reads", () => ({
	countFromRollups: jest.fn(async () => null),
	summaryFromRollups: jest.fn(async () => null),
	aggregateFromRollups: jest.fn(async () => null),
	costByApplicationFromRollups: jest.fn(async () => null),
	rollupReadsEnabled: () => false,
}));
jest.mock("@/lib/platform/telemetry/trace-rollups/index-keys", () => ({ indexKeyPlan: jest.fn(async () => null) }));
jest.mock("@/lib/platform/common", () => ({
	OTEL_LOGS_TABLE_NAME: "otel_logs",
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	OTEL_METRICS_GAUGE_TABLE_NAME: "otel_metrics_gauge",
	OTEL_METRICS_SUM_TABLE_NAME: "otel_metrics_sum",
	OTEL_METRICS_HISTOGRAM_TABLE_NAME: "otel_metrics_histogram",
	OTEL_METRICS_SUMMARY_TABLE_NAME: "otel_metrics_summary",
	OTEL_METRICS_EXPONENTIAL_HISTOGRAM_TABLE_NAME: "otel_metrics_exponential_histogram",
	dataCollector: (...args: unknown[]) => mockDataCollector(...args),
}));

jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: async () => ({ table: "otel_traces", where: "1 = 1" }),
	scopedWhere: (_scope: unknown, where: string) => `(1 = 1) AND (${where})`,
	queryScopedTracesSql: (...args: unknown[]) => mockScopedRead(...args),
}));

import { getSignalSummary } from "@/lib/platform/observability";
import { getRequests } from "@/lib/platform/request";

const monitoring = {
	timeLimit: {
		start: "2026-07-15T00:00:00.000Z",
		end: "2026-10-13T00:00:00.000Z",
		type: "3M",
	},
	limit: 25,
	offset: 0,
	selectedConfig: {
		services: ["dashful"],
		serviceNames: ["dashful"],
		environments: ["production"],
	},
	databaseConfigId: "db-1",
};

const TIME_BOUND =
	"Timestamp >= parseDateTimeBestEffort('2026-07-15T00:00:00.000Z') AND Timestamp <= parseDateTimeBestEffort('2026-10-13T00:00:00.000Z')";

/** The top-level AND terms of a WHERE clause (parentheses respected). */
function conjuncts(where: string): string[] {
	const terms: string[] = [];
	let depth = 0;
	let current = "";
	const tokens = where.split(/(\(|\)|\s+AND\s+)/);
	for (const token of tokens) {
		if (token === "(") depth += 1;
		if (token === ")") depth -= 1;
		if (/^\s+AND\s+$/.test(token) && depth === 0) {
			terms.push(current.trim());
			current = "";
			continue;
		}
		current += token;
	}
	if (current.trim()) terms.push(current.trim());
	return terms;
}

function whereOf(sql: string): string {
	const match = sql.match(/WHERE\s+([\s\S]*?)(\s+GROUP BY|\s+ORDER BY|$)/);
	return (match?.[1] || "").replace(/^\(1 = 1\) AND \(([\s\S]*)\)$/, "$1").trim();
}

beforeEach(() => {
	jest.clearAllMocks();
	mockDataCollector.mockResolvedValue({ err: null, data: [] });
	mockScopedRead.mockResolvedValue({ err: null, data: [] });
});

describe("Monitoring tab reads (3M, one service, one environment)", () => {
	it("bounds the summary chart by the window and the service, as top-level conjuncts", async () => {
		await getSignalSummary(monitoring as any, "traces");
		const sql = mockDataCollector.mock.calls[0][0].query as string;
		expect(sql).toContain("FROM otel_traces");
		const terms = conjuncts(whereOf(sql));
		expect(terms).toEqual(
			expect.arrayContaining([
				"Timestamp >= parseDateTimeBestEffort('2026-07-15T00:00:00.000Z')",
				"Timestamp <= parseDateTimeBestEffort('2026-10-13T00:00:00.000Z')",
				"ServiceName IN ('dashful')",
			])
		);
	});

	it("bounds the paginated list and its count the same way", async () => {
		await getRequests(monitoring as any);
		const [countSql, keysSql] = mockScopedRead.mock.calls.map((call) => call[0] as string);
		expect(countSql).toContain(TIME_BOUND);
		expect(conjuncts(whereOf(countSql))).toEqual(
			expect.arrayContaining([
				"Timestamp >= parseDateTimeBestEffort('2026-07-15T00:00:00.000Z')",
				"ServiceName IN ('dashful')",
			])
		);
		// SHIELD: the page is chosen from keys first (request/list-page.ts): the
		// same filter, plus the newest-first slice as its own conjunct.
		expect(keysSql).toContain(TIME_BOUND);
		expect(keysSql).toContain("ServiceName IN ('dashful')");
		expect(keysSql).toMatch(/AND Timestamp >= toDateTime\(\d+\)/);
		expect(keysSql).toMatch(/^SELECT TraceId, SpanId, toString\(Timestamp\) AS ts, toUnixTimestamp\(Timestamp\) AS sec/);
		expect(keysSql).toMatch(/ORDER BY Timestamp DESC, SpanId DESC\s+LIMIT 25\s+OFFSET 0/);
	});
});
