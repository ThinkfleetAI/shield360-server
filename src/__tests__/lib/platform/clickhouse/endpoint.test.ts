/**
 * @jest-environment node
 */
import {
	applyTelemetryTables,
	normalizeClickHouseEndpoint,
	normalizeTelemetryTables,
	prepareClickHouseEndpoint,
	tracesTableOf,
} from "@/lib/platform/clickhouse/endpoint";
import { qualifiedTracesTable } from "@/lib/platform/connectors/datasource/clickhouse/sql";
import { constructURL } from "@/utils/parser";
import { databaseTarget } from "@/lib/tenancy/database-target";

describe("ClickHouse endpoint", () => {
	it("keeps a plain host on http, as before", () => {
		const e = normalizeClickHouseEndpoint({ host: "clickhouse", port: "8123" });
		expect(e).toMatchObject({ host: "clickhouse", port: "8123", secure: false, url: "http://clickhouse:8123" });
		expect(constructURL(e.host, e.port)).toBe("http://clickhouse:8123");
	});

	it("accepts an https:// URL with its port, and connects over TLS", () => {
		const e = normalizeClickHouseEndpoint({ host: "https://abc.us-east-1.aws.clickhouse.cloud:8443", port: "" });
		expect(e).toMatchObject({ host: "https://abc.us-east-1.aws.clickhouse.cloud", port: "8443", secure: true });
		// Every connection builder honours the stored scheme.
		expect(constructURL(e.host, e.port)).toBe("https://abc.us-east-1.aws.clickhouse.cloud:8443");
	});

	it("defaults to TLS on 8443 and 9440, and honors the switch either way", () => {
		expect(normalizeClickHouseEndpoint({ host: "ch", port: "8443" }).url).toBe("https://ch:8443");
		expect(normalizeClickHouseEndpoint({ host: "ch", port: "9440" }).url).toBe("https://ch:9440");
		expect(normalizeClickHouseEndpoint({ host: "ch", port: "8443", secure: false }).url).toBe("http://ch:8443");
		expect(normalizeClickHouseEndpoint({ host: "ch", port: "8123", secure: "true" }).host).toBe("https://ch");
	});

	it("refuses other schemes, paths, credentials, bad ports and contradictions", () => {
		expect(() => normalizeClickHouseEndpoint({ host: "ftp://ch", port: "21" })).toThrow("http:// or https://");
		expect(() => normalizeClickHouseEndpoint({ host: "https://ch/x", port: "8443" })).toThrow("no path");
		expect(() => normalizeClickHouseEndpoint({ host: "https://ch?x=1", port: "8443" })).toThrow("no path");
		expect(() => normalizeClickHouseEndpoint({ host: "https://u:p@ch", port: "8443" })).toThrow("credentials");
		expect(() => normalizeClickHouseEndpoint({ host: "ch", port: "70000" })).toThrow("port");
		expect(() => normalizeClickHouseEndpoint({ host: "https://ch:8443", port: "8123" })).toThrow("differs");
		expect(() => normalizeClickHouseEndpoint({ host: "https://ch", port: "8443", secure: false })).toThrow("TLS");
		expect(() => normalizeClickHouseEndpoint({ host: "https://169.254.169.254", port: "8443" })).toThrow();
	});

	it("runs the SSRF check on the final URL: private allowed, metadata never", async () => {
		const resolvesTo = (address: string) => ({ lookup: async () => [{ address }] });
		await expect(prepareClickHouseEndpoint({ host: "ch.internal", port: "8123" }, resolvesTo("10.0.0.4"))).resolves.toMatchObject({ host: "ch.internal" });
		await expect(prepareClickHouseEndpoint({ host: "evil.example", port: "8443" }, resolvesTo("169.254.169.254"))).rejects.toThrow(/cloud metadata/);
		await expect(prepareClickHouseEndpoint({ host: "evil.example", port: "8443" }, resolvesTo("fd00:ec2::254"))).rejects.toThrow();
	});

	it("treats https://h and h as the same database target", () => {
		expect(databaseTarget({ host: "https://CH.acme.test", port: "8443", database: "d" })).toBe(
			databaseTarget({ host: "ch.acme.test", port: "8443", database: "d" })
		);
	});
});

describe("ClickHouse telemetry tables", () => {
	it("stores defaults and blanks as null and refuses anything but an identifier", () => {
		expect(normalizeTelemetryTables({ tracesTable: "otel_traces", logsTable: "", metricsTable: "m" })).toEqual({
			tracesTable: null,
			logsTable: null,
			metricsTable: "m",
		});
		expect(() => normalizeTelemetryTables({ tracesTable: "a.b" })).toThrow("Traces table");
		expect(() => normalizeTelemetryTables({ logsTable: "x; DROP TABLE y" })).toThrow("Logs table");
		expect(() => normalizeTelemetryTables({ metricsTable: "1abc" })).toThrow("Metrics table");
	});

	it("points reads at the config's tables, whole identifiers only", () => {
		const config = { tracesTable: "spans", logsTable: "app_logs", metricsTable: "m" };
		const sql = [
			"SELECT * FROM otel_traces WHERE x IN (SELECT y FROM `otel_traces_trace_id_ts`)",
			"UNION ALL SELECT * FROM db.`otel_logs`",
			"JOIN otel_metrics_gauge g JOIN otel_metrics_exponential_histogram h",
			"WHERE name = 'otel_traces'",
		].join(" ");
		expect(applyTelemetryTables(sql, config)).toBe(
			[
				"SELECT * FROM spans WHERE x IN (SELECT y FROM `otel_traces_trace_id_ts`)",
				"UNION ALL SELECT * FROM db.`app_logs`",
				"JOIN m_gauge g JOIN m_exponential_histogram h",
				"WHERE name = 'spans'",
			].join(" ")
		);
	});

	it("leaves a config on the defaults, or an unsafe stored name, alone", () => {
		const sql = "SELECT 1 FROM otel_traces";
		expect(applyTelemetryTables(sql, { tracesTable: null })).toBe(sql);
		expect(applyTelemetryTables(sql, { tracesTable: "otel_traces" })).toBe(sql);
		expect(applyTelemetryTables(sql, { tracesTable: "x; DROP" })).toBe(sql);
		expect(tracesTableOf({ tracesTable: "x; DROP" })).toBe("otel_traces");
	});

	it("qualifies the connector's own traces table for direct reads", () => {
		expect(qualifiedTracesTable("db", "spans")).toBe("`db`.`spans`");
		expect(qualifiedTracesTable("db", null)).toBe("`db`.`otel_traces`");
		expect(qualifiedTracesTable("db", "bad name")).toBe("`db`.`otel_traces`");
	});
});
