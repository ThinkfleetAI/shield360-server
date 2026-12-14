/**
 * SHIELD: the seeded Coding Agents "Total tool calls" widget against a real
 * ClickHouse, through the widget runner (filter sections, bound parameters,
 * SQL checks).
 *
 * Skipped unless SHIELD360_CH_INTEGRATION=1. To run it:
 *
 *   docker run -d -p 18223:8123 -e CLICKHOUSE_SKIP_USER_SETUP=1 clickhouse/clickhouse-server:24.4.1
 *   SHIELD360_CH_INTEGRATION=1 INIT_DB_HOST=localhost INIT_DB_PORT=18223 \
 *   npx jest src/__tests__/integration/coding-agents-tool-calls-widget.int.test.ts
 *
 * OpenCode in minimal capture emits no tool-call spans; its session snapshots
 * carry the running count instead. Under full capture it emits both, and the
 * count must not double.
 */
import { createClient, type ClickHouseClient } from "@clickhouse/client";
import seed from "@/clickhouse/seed-data/shield360-dashboard-coding-agents-layout.json";

const enabled = process.env.SHIELD360_CH_INTEGRATION === "1";
const describeIf = enabled ? describe : describe.skip;
const database = `tool_calls_${Date.now().toString(36)}`;
const WIDGET_ID = "9a1f1c20-3b27-4f88-9d51-1aaa11111114";
let client: ClickHouseClient;

async function run(query: string, options?: { query_params?: Record<string, unknown> }) {
	try {
		const result = await client.query({
			query,
			format: "JSONEachRow",
			...(options?.query_params ? { query_params: options.query_params } : {}),
		});
		return { err: null, data: await result.json() };
	} catch (err) {
		return { err: String(err), data: [] };
	}
}

jest.mock("@/lib/platform/common", () => ({
	// getWidgetById reads the widget row; hand back the seeded one.
	dataCollector: jest.fn(async () => {
		const widget = (seed as any).widgets[WIDGET_ID];
		return {
			err: null,
			data: [{ ...widget, properties: JSON.stringify(widget.properties), config: JSON.stringify(widget.config) }],
		};
	}),
	connectorDataCollector: jest.fn(),
	connectorReadDataCollector: jest.fn(),
	OTEL_TRACES_TABLE_NAME: "otel_traces",
}));
jest.mock("@/lib/platform/coding-agents/source", () => ({
	...jest.requireActual("@/lib/platform/coding-agents/source"),
	resolveCodingAgentsClickHouseDbConfigId: jest.fn(async () => "db-1"),
}));
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	...jest.requireActual("@/lib/platform/traces/clickhouse-read"),
	traceReadScope: jest.fn(async () => ({ table: `${database}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: jest.fn((query: string, _scope: unknown, _db: unknown, options?: any) => run(query, options)),
}));
jest.mock("@/lib/db-config", () => ({ getDBConfigByIdForBackground: jest.fn(), getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/user", () => ({}));

import { runWidgetQuery } from "@/lib/platform/manage-dashboard/widget";

jest.setTimeout(60_000);

const WINDOW = { start: "2026-10-22T08:00:00Z", end: "2026-10-22T09:00:00Z", type: "CUSTOM" };

type Row = [session: string, vendor: string, name: string, ts: string, toolCount?: number];
const ROWS: Row[] = [
	// OpenCode, minimal capture: snapshots only, running count 2 then 3.
	["oc-min", "opencode", "coding_agent.session.snapshot", "2026-10-22 08:10:00", 2],
	["oc-min", "opencode", "coding_agent.session.snapshot", "2026-10-22 08:11:00", 3],
	// OpenCode, full capture: four tool-call spans and a snapshot saying 4.
	["oc-full", "opencode", "coding_agent.tool.call", "2026-10-22 08:20:00"],
	["oc-full", "opencode", "coding_agent.tool.call", "2026-10-22 08:20:01"],
	["oc-full", "opencode", "coding_agent.tool.call", "2026-10-22 08:20:02"],
	["oc-full", "opencode", "coding_agent.tool.call", "2026-10-22 08:20:03"],
	["oc-full", "opencode", "coding_agent.session.snapshot", "2026-10-22 08:21:00", 4],
	// Claude Code: two tool-call spans, no snapshots.
	["cc-1", "claude-code", "coding_agent.tool.call", "2026-10-22 08:30:00"],
	["cc-1", "claude-code", "coding_agent.tool.call", "2026-10-22 08:30:05"],
	// Previous window: one Claude Code call.
	["cc-0", "claude-code", "coding_agent.tool.call", "2026-10-22 07:30:00"],
];

async function totals(filter: Record<string, unknown> = {}) {
	const res: any = await runWidgetQuery(WIDGET_ID, { filter: { timeLimit: WINDOW, ...filter } as any });
	expect(res.err).toBeFalsy();
	const [row] = res.data as any[];
	return { total: Number(row.total_tools), previous: Number(row.total_tools_previous) };
}

describeIf("Coding Agents total tool calls widget (integration)", () => {
	beforeAll(async () => {
		client = createClient({
			url: `http://${process.env.INIT_DB_HOST}:${process.env.INIT_DB_PORT}`,
			username: process.env.INIT_DB_USERNAME || "default",
			password: process.env.INIT_DB_PASSWORD || "",
		});
		await client.command({ query: `CREATE DATABASE ${database}` });
		await client.command({
			query: `CREATE TABLE ${database}.otel_traces (
				Timestamp DateTime64(9), TraceId String, SpanId String, ParentSpanId String, SpanName LowCardinality(String),
				ServiceName LowCardinality(String), ResourceAttributes Map(LowCardinality(String), String),
				SpanAttributes Map(LowCardinality(String), String), Duration UInt64, StatusCode LowCardinality(String)
			) ENGINE = MergeTree() ORDER BY (ServiceName, SpanName, toDateTime(Timestamp))`,
		});
		const values = ROWS.map(([session, vendor, name, ts, count], i) => {
			const attrs = [
				`'coding_agent.session.id', '${session}'`,
				`'coding_agent.client', '${vendor}'`,
				`'gen_ai.user.name', '${vendor}-dev@example.com'`,
				...(count === undefined ? [] : [`'coding_agent.session.tool_call_count', '${count}'`]),
			].join(", ");
			return `('${ts}', 'trace-${session}', 'span-${i}', '', '${name}', 'shield360-cli', map(), map(${attrs}), 0, 'Unset')`;
		});
		await client.command({ query: `INSERT INTO ${database}.otel_traces VALUES ${values.join(", ")}` });
	});

	afterAll(async () => {
		if (client) {
			await client.command({ query: `DROP DATABASE IF EXISTS ${database}` });
			await client.close();
		}
	});

	it("counts snapshot-only sessions and does not double sessions that have both", async () => {
		// oc-min 3 (snapshot), oc-full 4 (spans and snapshot agree), cc-1 2.
		expect(await totals()).toEqual({ total: 9, previous: 1 });
	});

	it("keeps the vendor and user filters", async () => {
		expect(await totals({ vendor: "opencode" })).toEqual({ total: 7, previous: 0 });
		expect(await totals({ vendor: "claude-code" })).toEqual({ total: 2, previous: 1 });
		expect(await totals({ user: "opencode-dev@example.com" })).toEqual({ total: 7, previous: 0 });
	});
});
