/**
 * @jest-environment node
 *
 * SHIELD: infrastructure — metric threshold rules (infra_metric) validate
 * their params, bind every value a person chose, fire one alert per host
 * carrying its service (so they group into the app's incident), and resolve;
 * the Infrastructure reads merge hosts, containers and processes and treat a
 * database with no metric tables as empty.
 */
const { createAlertsDb } = require("../../fixtures/alerts-db");

const mockHolder: { db: any } = { db: null };
jest.mock("@/lib/prisma", () => ({
	__esModule: true,
	get default() {
		return mockHolder.db;
	},
}));
jest.mock("@/utils/log", () => ({ consoleLog: jest.fn() }));
jest.mock("@/lib/audit/record", () => ({ writeAuditEvent: async () => undefined }));
const mockRead = jest.fn();
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: (...a: unknown[]) => mockRead(...a) }));
jest.mock("@/lib/platform/clickhouse/errors", () => ({ isMissingTable: (err: unknown) => String(err).includes("UNKNOWN_TABLE") }));

import { evaluateRule } from "@/lib/alerts/rules/evaluate";
import { parseRuleInput, RULE_TYPE_DEFINITIONS, isSpanRuleType } from "@/lib/alerts/rules/types";
import { alertRuleTemplates } from "@/lib/alerts/rules/templates";
import { formatInfraValue, parseInfraMetricParams, INFRA_METRIC_DEFAULTS } from "@/lib/alerts/infra-rules/metric";
import { buildCurrentQuery, buildRuleQuery, buildSeriesQuery, buildNetworkQuery, MAX_WINDOW_MS } from "@/lib/infrastructure/sql";
import { infraOverview } from "@/lib/infrastructure/read";
import { liveMetricSources, type MetricSources } from "@/lib/alerts/rules/metrics";
import { HOST_COLLECTOR_CONFIG } from "@/components/(playground)/infrastructure/collector-snippets";
import { readFileSync } from "fs";
import { join } from "path";

const ORG = "org_a";
const NOW = new Date("2026-10-29T12:00:00Z");
let db: any;

beforeEach(() => {
	db = mockHolder.db = createAlertsDb();
	db.project.rows.push({ id: "proj_a", organisationId: ORG, name: "A" });
	db.databaseConfig.rows.push({ id: "cfg_a", projectId: "proj_a" });
	db.alertChannel.rows.push({ id: "chn_a", organisationId: ORG, type: "webhook", enabled: true, config: {}, secret: null });
	mockRead.mockReset();
});

function ruleRow(params: Record<string, unknown> = {}): any {
	const row = {
		id: `rule_${db.alertRule.rows.length + 1}`,
		organisationId: ORG,
		projectId: "proj_a",
		databaseConfigId: "cfg_a",
		name: "High CPU",
		type: "infra_metric",
		params: { ...INFRA_METRIC_DEFAULTS, ...params },
		severity: "warning",
		enabled: true,
		channelIds: ["chn_a"],
		cooldownMinutes: 10,
		quietHours: null,
		lastEvaluatedAt: null,
		lastNotifiedAt: null,
		state: {},
		fireAfter: 1,
		resolveAfter: 1,
		breachStreak: 0,
		clearStreak: 0,
		flapThreshold: null,
		flapWindowMinutes: 60,
		transitions: [],
		flapping: false,
		flappingSince: null,
		escalateAfterMinutes: null,
		escalationChannelIds: [],
		escalationRepeatMinutes: null,
	};
	db.alertRule.rows.push(row);
	return row;
}

describe("infra_metric rules", () => {
	it("is a fast rule raising infra.metric with templates for CPU, memory and disk", () => {
		expect(RULE_TYPE_DEFINITIONS.infra_metric).toMatchObject({ kind: "infra.metric", cadence: "fast" });
		expect(isSpanRuleType("infra_metric")).toBe(true);
		const templates = alertRuleTemplates().filter((t) => t.type === "infra_metric");
		expect(templates.map((t) => t.id)).toEqual(["infra_cpu", "infra_memory", "infra_disk"]);
		for (const t of templates) expect(parseInfraMetricParams(t.params as Record<string, unknown>)[0]).toBeNull();
		expect(parseRuleInput({ name: "CPU", type: "infra_metric", params: { metric: "cpu", threshold: 0.9 } })[1]?.params).toMatchObject({ metric: "cpu", windowSec: 300, aggregation: "sustained" });
	});

	it("refuses unknown metrics, shares above 100% and out-of-range windows", () => {
		const base = { ...INFRA_METRIC_DEFAULTS } as Record<string, unknown>;
		expect(parseInfraMetricParams({ ...base, metric: "gpu" })[0]).toBeTruthy();
		expect(parseInfraMetricParams({ ...base, threshold: 1.5 })[0]).toBeTruthy();
		expect(parseInfraMetricParams({ ...base, metric: "process_memory", threshold: 2e9 })[0]).toBeNull();
		expect(parseInfraMetricParams({ ...base, windowSec: 10 })[0]).toBeTruthy();
		expect(parseInfraMetricParams({ ...base, groupBy: "pod" })[0]).toBeTruthy();
		expect(formatInfraValue("cpu", 0.934)).toBe("93.4%");
		expect(formatInfraValue("container_memory", 1.5e9)).toBe("1.5 GB");
	});

	it("binds the service, host and window; never puts them in the SQL", () => {
		const hostile = "x') OR 1=1 --";
		const rule = buildRuleQuery("cpu", { windowSec: 300, now: NOW, aggregation: "sustained", operator: "gt", groupBy: "entity", filter: { service: hostile }, minSamples: 3 });
		expect(rule.sql).not.toContain(hostile);
		expect(rule.sql).toContain("min(v)");
		expect(Object.values(rule.params)).toEqual(expect.arrayContaining([hostile, NOW.getTime(), NOW.getTime() - 300_000, 3]));
		expect(buildRuleQuery("memory", { windowSec: 300, now: NOW, aggregation: "sustained", operator: "lt", groupBy: "none" }).sql).toContain("max(v)");
		const current = buildCurrentQuery("disk", { since: new Date(0), until: NOW }, { entity: hostile });
		expect(current.sql).not.toContain(hostile);
		// The window is clamped to seven days.
		expect(Object.values(current.params)).toContain(NOW.getTime() - MAX_WINDOW_MS);
		expect(buildSeriesQuery("cpu", { since: new Date(NOW.getTime() - 3_600_000), until: NOW }, 60, [hostile]).sql).not.toContain(hostile);
		expect(buildNetworkQuery({ since: new Date(NOW.getTime() - 3_600_000), until: NOW }, { service: hostile }).sql).not.toContain(hostile);
	});

	it("fires one alert per host carrying its service, and resolves when it clears", async () => {
		const rule = ruleRow();
		const readings = [
			[
				{ group: { host: "web-1", service: "checkout" }, samples: 10, value: 0.95 },
				{ group: { host: "web-2", service: "checkout" }, samples: 10, value: 0.4 },
			],
			[{ group: { host: "web-1", service: "checkout" }, samples: 10, value: 0.5 }],
		];
		const sources = { infraMetric: jest.fn(async () => readings.shift() ?? []) } as unknown as MetricSources;
		expect(await evaluateRule(rule, sources, NOW)).toBe("fired");
		expect(db.alertEvent.rows).toHaveLength(1);
		expect(db.alertEvent.rows[0]).toMatchObject({ kind: "infra.metric", link: "/telemetry/infrastructure", attributes: expect.objectContaining({ host: "web-1", service: "checkout" }) });
		expect(db.alertEvent.rows[0].title).toBe("Host CPU 95% > 90% over 300s (host=web-1, service=checkout)");
		expect(await evaluateRule(rule, sources, new Date(NOW.getTime() + 15_000))).toBe("resolved");
		expect(db.alertEvent.rows[0].status).toBe("resolved");
	});

	it("reads the project's own metrics, and a database with no metric tables as no readings", async () => {
		mockRead.mockResolvedValueOnce({ data: [{ g0: "web-1", g1: "checkout", samples: "4", value: 0.97 }] });
		const rows = await liveMetricSources.infraMetric!("cfg_a", { ...INFRA_METRIC_DEFAULTS }, NOW);
		expect(rows).toEqual([{ group: { host: "web-1", service: "checkout" }, samples: 4, value: 0.97 }]);
		expect(mockRead.mock.calls[0][2]).toBe("cfg_a");
		expect(mockRead.mock.calls[0][0]).toMatchObject({ clickhouse_settings: { max_execution_time: 10 } });
		mockRead.mockResolvedValueOnce({ err: "Code: 60. UNKNOWN_TABLE otel_metrics_gauge" });
		expect(await liveMetricSources.infraMetric!("cfg_a", { ...INFRA_METRIC_DEFAULTS }, NOW)).toEqual([]);
	});
});

describe("the Infrastructure overview", () => {
	it("merges hosts' CPU, memory, disk and network, containers and processes, and ranks the top consumers", async () => {
		mockRead.mockImplementation(async ({ query }: { query: string }) => {
			if (query.includes("system.network.io")) return { data: [{ entity: "web-1", receiveBps: 100, transmitBps: "10" }] };
			const p = mockRead.mock.calls[mockRead.mock.calls.length - 1][0].query_params;
			const names = Object.values(p).find(Array.isArray) as string[];
			const row = (entity: string, value: number) => ({ entity, services: ["checkout"], value, lastSeen: "2026-10-29 11:59:00.000000000", samples: "2" });
			if (names.includes("system.cpu.utilization")) return { data: [row("web-1", 0.92), row("web-2", 0.3)] };
			if (names.includes("system.memory.utilization")) return { data: [row("web-1", 0.5)] };
			if (names.includes("container.memory.usage.total")) return { data: [row("api", 2e9)] };
			if (names.includes("process.memory.usage")) return { data: [row("web-2", 1e8)] };
			return { data: [] };
		});
		const view = await infraOverview("cfg_a", "1h", {}, NOW);
		expect(view.hosts.find((h) => h.name === "web-1")).toMatchObject({ cpu: 0.92, memory: 0.5, receiveBps: 100, transmitBps: 10, lastSeen: "2026-10-29T11:59:00.000Z" });
		expect(view.top.cpu.map((t) => t.name)).toEqual(["web-1", "web-2"]);
		expect(view.containers[0]).toMatchObject({ name: "api", memoryBytes: 2e9 });
		expect(view.processes[0]).toMatchObject({ name: "web-2", memoryBytes: 1e8 });
		expect(view.services).toEqual(["checkout"]);
	});

	it("is empty, not an error, before any metric arrives", async () => {
		mockRead.mockResolvedValue({ err: "UNKNOWN_TABLE" });
		const view = await infraOverview("cfg_a", "24h", {}, NOW);
		expect(view.hosts).toEqual([]);
		expect(view.containers).toEqual([]);
	});
});

describe("the published collector config", () => {
	it("on Getting started is the validated examples file, header aside", () => {
		const file: string = readFileSync(join(__dirname, "../../../../../../examples/app-monitoring/otel-collector/host.yaml"), "utf8");
		const lines = file.split("\n");
		let i = 0;
		while (i < lines.length && (lines[i].startsWith("#") || !lines[i].trim())) i++;
		expect(HOST_COLLECTOR_CONFIG).toBe(`${lines.slice(i).join("\n").replace(/\n+$/, "")}\n`);
	});
});
