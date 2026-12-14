/**
 * SHIELD: the trace hierarchy of a long coding-agent session against a real
 * ClickHouse.
 *
 * Skipped unless SHIELD360_CH_INTEGRATION=1. To run it:
 *
 *   docker run -d -p 18223:8123 -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:24.4.1
 *   SHIELD360_CH_INTEGRATION=1 INIT_DB_HOST=localhost INIT_DB_PORT=18223 \
 *   npx jest src/__tests__/integration/trace-hierarchy-long-session.int.test.ts
 *
 * It seeds one Claude Code session trace of 12,000 spans over 32.4 hours whose
 * session root was never written (the session is still open), and opens the
 * hierarchy on a span near the end, as the production report did.
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";

const enabled = process.env.SHIELD360_CH_INTEGRATION === "1";
const describeIf = enabled ? describe : describe.skip;
const database = `hier_${Date.now().toString(36)}`;
const url = () => `http://${process.env.INIT_DB_HOST}:${process.env.INIT_DB_PORT}`;
let client: ClickHouseClient;

jest.mock("server-only", () => ({}));
jest.mock("@/lib/platform/common", () => ({
	dataCollector: jest.fn(async () => ({ err: null, data: [] })),
	connectorDataCollector: jest.fn(),
	connectorReadDataCollector: async ({ query }: { query: string }) => {
		try {
			const result = await client.query({ query, format: "JSONEachRow" });
			return { err: null, data: await result.json() };
		} catch (err) {
			return { err, data: [] };
		}
	},
	OTEL_TRACES_TABLE_NAME: "otel_traces",
	OTEL_LOGS_TABLE_NAME: "otel_logs",
}));
jest.mock("@/lib/db-config", () => ({
	getDBConfigByIdForBackground: jest.fn(async () => ({ database })),
}));
jest.mock("@/lib/platform/otlp/retention", () => ({
	...jest.requireActual("@/lib/platform/otlp/retention"),
	rawRetentionMs: jest.fn(async () => 30 * 24 * 60 * 60 * 1000),
}));
const descriptor = {
	type: "clickhouse",
	id: "builtin:db-1",
	isBuiltIn: true,
	settings: {},
	dbConfigId: "db-1",
	signals: ["traces"],
	name: "CH",
};
jest.mock("@/lib/telemetry-source", () => ({
	resolveTelemetrySourceDescriptor: jest.fn(async () => descriptor),
	getTelemetryAdapter: jest.fn(async () => {
		const { ClickHouseAdapter } = jest.requireActual(
			"@/lib/platform/connectors/datasource/clickhouse/adapter"
		);
		return new ClickHouseAdapter(descriptor);
	}),
}));

jest.mock("@/lib/platform/rule-engine/evaluate", () => ({
	evaluateRules: jest.fn(async () => ({ matchingRuleIds: [], entities: [] })),
}));
jest.mock("@/lib/platform/governance/otter-findings", () => ({
	loadOtterSecurityFindings: jest.fn(async () => ({ findings: [] })),
}));

import { getTraceHierarchy } from "@/lib/platform/traces/read";
import { buildTraceGovernanceReport } from "@/lib/platform/governance/trace-report";

const TRACE = "d7d8b15d9968605b8cd5b56112d18f2b";
const SESSION_ROOT = "2aa7c9d85c8d4146";
const SELECTED = "5f883d3e17e238f5";

jest.setTimeout(120_000);

function collect(node: any, out: string[] = []): string[] {
	out.push(node.SpanId);
	for (const child of node.children || []) collect(child, out);
	return out;
}

describeIf("trace hierarchy of a long coding-agent session (integration)", () => {
	beforeAll(async () => {
		client = createClient({ url: url() });
		const run = (query: string) => client.command({ query });
		await run(`CREATE DATABASE ${database}`);
		await run(`CREATE TABLE ${database}.otel_traces (
			Timestamp DateTime64(9) CODEC(Delta, ZSTD(1)), TraceId String, SpanId String, ParentSpanId String,
			TraceState String, SpanName LowCardinality(String), SpanKind LowCardinality(String),
			ServiceName LowCardinality(String), ResourceAttributes Map(LowCardinality(String), String),
			ScopeName String, ScopeVersion String, SpanAttributes Map(LowCardinality(String), String),
			Duration UInt64, StatusCode LowCardinality(String), StatusMessage String,
			Events Nested (Timestamp DateTime64(9), Name LowCardinality(String), Attributes Map(LowCardinality(String), String)),
			Links Nested (TraceId String, SpanId String, TraceState String, Attributes Map(LowCardinality(String), String)),
			INDEX idx_trace_id TraceId TYPE bloom_filter(0.001) GRANULARITY 1
		) ENGINE = MergeTree() PARTITION BY toDate(Timestamp) ORDER BY (ServiceName, SpanName, toDateTime(Timestamp))`);
		await run(`INSERT INTO ${database}.otel_traces
			(Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName, SpanAttributes, Duration, StatusCode)
			SELECT toDateTime64('2026-10-12 18:26:00', 9) + toIntervalMillisecond(intDiv(number * 116640000, 12000)),
				'${TRACE}', lower(hex(cityHash64(number))), '${SESSION_ROOT}',
				['coding_agent.tool.call','coding_agent.llm.turn','coding_agent.event'][1 + number % 3],
				'Internal', 'claude-code',
				map('coding_agent.session.id', 'sess-1', 'coding_agent.client', 'claude-code'), 0, 'Unset'
			FROM numbers(11999)`);
		await run(`INSERT INTO ${database}.otel_traces
			(Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName, SpanAttributes, Duration, StatusCode)
			VALUES ('2026-10-14 02:50:14.000000000', '${TRACE}', '${SELECTED}', '${SESSION_ROOT}',
				'coding_agent.tool.call', 'Internal', 'claude-code',
				map('coding_agent.session.id', 'sess-1', 'coding_agent.client', 'claude-code', 'gen_ai.tool.name', 'ToolSearch', 'gen_ai.tool.args', '{"query":"select:Read"}'), 0, 'Unset')`);
		// Two earlier identical ToolSearch calls, both past the first 5000
		// spans: with the selected one they make a loop only the whole
		// session shows. They replace two generated spans so the trace stays
		// at 12,000.
		await run(`ALTER TABLE ${database}.otel_traces
			UPDATE SpanAttributes = mapUpdate(SpanAttributes, map('gen_ai.tool.name', 'ToolSearch', 'gen_ai.tool.args', '{"query":"select:Read"}'))
			WHERE SpanId IN (lower(hex(cityHash64(9000))), lower(hex(cityHash64(10500))))
			SETTINGS mutations_sync = 1`);
		await run(`INSERT INTO ${database}.otel_traces (Timestamp, TraceId, SpanId, ParentSpanId, SpanName, ServiceName, Duration)
			SELECT toDateTime64('2026-10-10 00:00:00', 9) + toIntervalSecond(number),
				lower(hex(cityHash64(number, 'x'))), lower(hex(cityHash64(number, 'y'))), '', 'chat', 'api', 1
			FROM numbers(50000)`);
	});

	afterAll(async () => {
		if (client) {
			await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
			await client.close();
		}
	});

	it("renders the page holding a span late in a 12,000-span, 32-hour trace", async () => {
		const res: any = await getTraceHierarchy(SELECTED, { traceId: TRACE });
		expect(res.err).toBeNull();
		expect(collect(res.record)).toContain(SELECTED);
		expect(res.hierarchy).toMatchObject({ total: 12000, offset: 10000, limit: 5000, shown: 2000 });
		expect(res.hierarchy.missingParents).toEqual([{ spanId: SESSION_ROOT, children: 2000 }]);
		expect(res.hierarchy.codingAgent).toBe(true);
	});

	it("pages through the trace by offset", async () => {
		const res: any = await getTraceHierarchy(SELECTED, { traceId: TRACE, offset: 5000 });
		expect(res.err).toBeNull();
		expect(res.hierarchy).toMatchObject({ total: 12000, offset: 5000, shown: 5000 });
		expect(collect(res.record)).not.toContain(SELECTED);
	});

	it("judges governance over the whole session, not the first 5000 spans", async () => {
		const whole: any = await getTraceHierarchy(SELECTED, { traceId: TRACE, wholeTrace: true });
		expect(whole.err).toBeNull();
		expect(whole.hierarchy).toMatchObject({ total: 12000, shown: 12000 });
		expect(collect(whole.record)).toHaveLength(12000);

		const { err, report } = await buildTraceGovernanceReport(SELECTED, { traceId: TRACE });
		expect(err).toBeUndefined();
		expect(report?.span_coverage).toBeUndefined();
		expect(report?.harness.agent_loop).toMatchObject({ count: 3 });
		expect(JSON.stringify(report?.harness.agent_loop)).toContain("ToolSearch");
	});

	it("brings in an ancestor outside the page once the session root arrives", async () => {
		await client.command({
			query: `INSERT INTO ${database}.otel_traces
				(Timestamp, TraceId, SpanId, ParentSpanId, SpanName, SpanKind, ServiceName, SpanAttributes, Duration, StatusCode)
				VALUES ('2026-10-12 18:25:59.000000000', '${TRACE}', '${SESSION_ROOT}', '',
					'coding_agent.session', 'Internal', 'claude-code',
					map('coding_agent.session.id', 'sess-1'), 116700000000000, 'Unset')`,
		});
		const res: any = await getTraceHierarchy(SELECTED, { traceId: TRACE });
		expect(res.err).toBeNull();
		expect(res.record.SpanId).toBe(SESSION_ROOT);
		expect(collect(res.record)).toContain(SELECTED);
		expect(res.hierarchy.missingParents).toEqual([]);
		expect(res.hierarchy.total).toBe(12001);
	});
});
