/**
 * @jest-environment node
 *
 * SHIELD: system logs — records the agents send (container output, the
 * systemd journal, files, syslog, the Windows Event Log, cluster events):
 * ingest stores them in the logs table with their `log.source`; the logs
 * page's source filter survives the adapter round trip and becomes a fixed
 * expression with only known sources; and the behavior engine measures their
 * volume, error rate and new error patterns per host or workload.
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

const mockAdapter = {
	listLogs: jest.fn(),
	distinctValues: jest.fn(),
};
jest.mock("@/lib/platform/connectors/datasource/facade", () => ({
	resolveSignalReadContext: jest.fn(async () => ({ adapter: mockAdapter })),
	rethrowIfSourceFailure: jest.fn(),
	facadeErrorMessage: (e: unknown) => String(e),
}));

import { dataCollector } from "@/lib/platform/common";
import { getLogs as getClickHouseLogs } from "@/lib/platform/observability";
import { getLogsConfig } from "@/lib/platform/logs/read";
import { metricParamsToShield360Query, toMetricParams } from "@/lib/platform/connectors/datasource/clickhouse/query-map";
import { LOG_SOURCES, LOG_SOURCE_SQL, logSourceOf } from "@/lib/platform/logs/filters";
import { logRows } from "@/lib/platform/otlp/rows";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { LOG_ENTITY, logCountsQuery, logSamplesQuery, SQL_LIMITS } from "@/lib/behavior/sql";
import { judge, logSeries } from "@/lib/behavior/run";
import { BUCKET_MS, SENSITIVITY_Z, SIGNAL_SPECS } from "@/lib/behavior/shared";
import { formatSignalValue, signalLabel } from "@/lib/behavior/describe";
import getMessage from "@/constants/messages";

const collector = dataCollector as jest.Mock;
const timeLimit = { type: "CUSTOM", start: "2026-10-29T00:00:00.000Z", end: "2026-10-30T00:00:00.000Z" };

beforeEach(() => {
	jest.clearAllMocks();
	collector.mockResolvedValue({ data: [], err: null });
});

const str = (stringValue: string) => ({ stringValue });

// What the node agent sends for a journal record and a container line.
const agentRequest = {
	resourceLogs: [
		{
			resource: {
				attributes: [
					{ key: "log.source", value: str("system") },
					{ key: "host.name", value: str("node-1") },
					{ key: "k8s.cluster.name", value: str("prod") },
				],
			},
			scopeLogs: [
				{
					logRecords: [
						{
							timeUnixNano: "1793318400000000000",
							severityNumber: 17,
							severityText: "err",
							body: str("kubelet: failed to pull image: password=***"),
							attributes: [{ key: "systemd.unit", value: str("kubelet.service") }],
						},
					],
				},
			],
		},
		{
			resource: {
				attributes: [
					{ key: "log.source", value: str("container") },
					{ key: "service.name", value: str("checkout") },
					{ key: "k8s.namespace.name", value: str("shop") },
					{ key: "k8s.deployment.name", value: str("checkout") },
					{ key: "k8s.pod.name", value: str("checkout-7d9-abc") },
				],
			},
			scopeLogs: [
				{
					logRecords: [
						{
							observedTimeUnixNano: "1793318400000000001",
							body: { kvlistValue: { values: [{ key: "message", value: str("GET /cart 500") }] } },
							attributes: [{ key: "log.iostream", value: str("stderr") }],
						},
					],
				},
			],
		},
	],
};

describe("ingest of system-log records", () => {
	it("stores them in the logs table with their source, host and workload", () => {
		const outcome = logRows(agentRequest, "hex");
		expect(outcome.rejected).toBe(0);
		expect(outcome.tables).toHaveLength(1);
		expect(outcome.tables[0].table).toBe(OTEL_TABLES.logs);
		const [journal, container] = outcome.tables[0].rows as Record<string, any>[];
		expect(journal.ResourceAttributes).toMatchObject({ "log.source": "system", "host.name": "node-1" });
		expect(journal.LogAttributes).toEqual({ "systemd.unit": "kubelet.service" });
		expect(journal.Body).toBe("kubelet: failed to pull image: password=***");
		expect(journal.ServiceName).toBe("");
		expect(container.ServiceName).toBe("checkout");
		expect(container.ResourceAttributes["k8s.deployment.name"]).toBe("checkout");
		// A map body (a record an agent did not flatten) is kept as JSON text.
		expect(JSON.parse(container.Body)).toEqual({ message: "GET /cart 500" });
		expect(logSourceOf(journal.ResourceAttributes)).toBe("system");
		expect(logSourceOf({ "service.name": "app" })).toBe("app");
	});
});

describe("the source filter", () => {
	it("survives the adapter round trip, keeping only known sources", () => {
		const query = metricParamsToShield360Query(
			{ timeLimit, selectedConfig: { logSources: ["container", "system", "nope"], severities: ["ERROR"] } } as any,
			"logs"
		);
		expect(query.filters).toEqual(
			expect.arrayContaining([{ target: "attribute", scope: "resource", key: "log.source", op: "in", value: ["container", "system"] }])
		);
		const back = toMetricParams(query).selectedConfig as Record<string, unknown>;
		expect(back.logSources).toEqual(["container", "system"]);
		expect(back.severities).toEqual(["ERROR"]);
		expect(back.customFilters).toBeUndefined();
	});

	it("filters by a fixed expression, application logs being those with no source", async () => {
		await getClickHouseLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: { logSources: ["app", "container", "x') OR 1=1 --"] } } as any);
		expect(collector).toHaveBeenCalledTimes(2);
		for (const [call] of collector.mock.calls) {
			expect(call.query).toContain(`${LOG_SOURCE_SQL} IN ('app', 'container')`);
			expect(call.query).not.toContain("OR 1=1");
		}
		expect(LOG_SOURCE_SQL).toContain("ResourceAttributes['log.source'] = '', 'app'");
	});

	it("matches nothing when no listed source is known", async () => {
		await getClickHouseLogs({ timeLimit, limit: 25, offset: 0, selectedConfig: { logSources: ["bogus"] } } as any);
		expect(collector.mock.calls[0][0].query).toContain("0 = 1");
	});

	it("offers every source, each with a label", async () => {
		mockAdapter.distinctValues.mockResolvedValue([]);
		const config = await getLogsConfig({ timeLimit } as any);
		expect(config.data[0].logSources).toEqual([...LOG_SOURCES]);
		const m = getMessage();
		for (const source of LOG_SOURCES) expect(m.LOGS_SOURCE_LABELS[source]).toBeTruthy();
	});
});

describe("the behavior engine on system logs", () => {
	it("counts per host or workload, application logs still per service, within the same bounds", () => {
		const window = { from: Date.UTC(2026, 9, 30, 11, 0), to: Date.UTC(2026, 9, 30, 12, 0) };
		const counts = logCountsQuery(window, 6);
		expect(counts.sql).toContain(`${LOG_ENTITY} AS entity`);
		expect(counts.sql).toContain("AS system");
		expect(counts.params.limit).toBe(SQL_LIMITS.entitiesPerBucket * 6);
		expect(LOG_ENTITY).toMatch(/ResourceAttributes\['log.source'\] = '', ServiceName/);
		expect(LOG_ENTITY).toContain("concat('host:', ResourceAttributes['host.name'])");
		expect(LOG_ENTITY).toContain("concat('k8s:', ResourceAttributes['k8s.namespace.name']");
		// New error patterns are found per host or workload too, from the same capped sample.
		const samples = logSamplesQuery(window);
		expect(samples.sql).toContain(`${LOG_ENTITY} AS entity`);
		expect(samples.sql).toContain("substring(Body, 1, 512)");
		expect(samples.params.limit).toBe(SQL_LIMITS.logSamples);
	});

	it("turns a host's counts into volume, errors and an error rate; an app gets no rate", () => {
		const at = Date.UTC(2026, 9, 30, 11, 50) / 1000;
		const rows = logSeries([
			{ bucket: at, entity: "host:web-1", total: 200, errors: 30, system: 1 },
			{ bucket: at, entity: "checkout", total: 100, errors: 5, system: 0 },
		]);
		const host = rows.filter((r) => r.entity === "host:web-1");
		expect(host.map((r) => [r.signal, r.value])).toEqual([
			["log_volume", 200],
			["error_log_rate", 30],
			["system_error_rate", 0.15],
		]);
		expect(rows.filter((r) => r.entity === "checkout").map((r) => r.signal)).toEqual(["log_volume", "error_log_rate"]);
	});

	it("judges a host's error rate against its log volume, not requests", () => {
		const LATEST = Date.UTC(2026, 9, 30, 11, 50);
		const points = (value: (i: number) => number) =>
			Array.from({ length: 2 * 144 }, (_, i) => ({ at: LATEST - (2 * 144 - 1 - i) * BUCKET_MS, value: value(i) }));
		const history = new Map();
		const last = 2 * 144 - 1;
		history.set("system_error_rate\u0000host:web-1\u0000", {
			signal: "system_error_rate",
			entity: "host:web-1",
			dimension: "",
			points: points((i) => (i === last ? 0.6 : 0.02 + (i % 3) * 0.005)),
		});
		history.set("log_volume\u0000host:web-1\u0000", { signal: "log_volume", entity: "host:web-1", dimension: "", points: points(() => 400) });
		const ticks = { logs: points(() => 0).map((p) => p.at) };
		const { detections, judged } = judge({ history, ticks, target: LATEST, z: SENSITIVITY_Z.normal, horizonMinutes: 60, security: false });
		expect(judged.has("system_error_rate\u0000host:web-1\u0000")).toBe(true);
		expect(detections).toEqual([expect.objectContaining({ kind: "spike", signal: "system_error_rate", entity: "host:web-1" })]);

		// Too few records to judge a rate: nothing.
		history.set("log_volume\u0000host:web-1\u0000", { signal: "log_volume", entity: "host:web-1", dimension: "", points: points(() => 10) });
		const quiet = judge({ history, ticks, target: LATEST, z: SENSITIVITY_Z.normal, horizonMinutes: 60, security: false });
		expect(quiet.detections.filter((d) => d.signal === "system_error_rate")).toEqual([]);
		expect(SIGNAL_SPECS.system_error_rate.minBase).toBe(50);
	});

	it("describes the rate as a percentage", () => {
		expect(formatSignalValue("system_error_rate", 0.15)).toBe("15.0%");
		expect(signalLabel("system_error_rate")).toBe("System log error rate");
	});
});
