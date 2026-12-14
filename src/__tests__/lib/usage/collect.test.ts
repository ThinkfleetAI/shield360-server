/**
 * @jest-environment node
 *
 * SHIELD: usage metering — what the job reads from each environment. Every
 * collector read carries its tenant; only devices enrolled in that
 * environment (and hosted proxy keys) speak for people, never an SDK's end
 * users; an environment's database is read once for applications.
 */
import { activityQuery, appSpansQuery, collectOrganisationMonth, directoryQuery, type UsageQuery } from "@/lib/usage/collect";
import { tenantPredicate } from "@/lib/platform/collector/tenant";

const start = new Date("2026-10-01T00:00:00Z");
const end = new Date("2026-11-01T00:00:00Z");

describe("queries", () => {
	it("collector and directory reads carry the tenant; a bad tenant never builds a query", () => {
		expect(activityQuery("shield360_collector_usage", "cfg_a", start, end)).toContain(tenantPredicate("cfg_a"));
		expect(activityQuery("shield360_guard_events", "cfg_a", start, end)).toContain("occurred_at >=");
		expect(directoryQuery("cfg_a")).toContain(tenantPredicate("cfg_a"));
		expect(() => activityQuery("shield360_collector_usage", "x' OR 1=1 --", start, end)).toThrow();
	});

	it("application spans leave out people's own tools and anything not an LLM call", () => {
		const sql = appSpansQuery(start, end);
		expect(sql).toContain("ResourceAttributes['shield360.collector.id'] = ''");
		expect(sql).toContain("ServiceName != 'shield360-collector'");
		expect(sql).toContain("gen_ai.request.model");
		expect(sql).toContain("deployment.environment");
	});
});

describe("collectOrganisationMonth", () => {
	const environments = [
		{ id: "cfg_a", environment: "production", host: "ch", port: "8123", database: "acme" },
		// The same database as cfg_a, under another environment name.
		{ id: "cfg_b", environment: "staging", host: "CH", port: "8123", database: "acme" },
	];
	const devices = [
		{ id: "m1", databaseConfigId: "cfg_a", kind: "machine", username: "rrader", hostname: "laptop" },
		{ id: "b1", databaseConfigId: "cfg_a", kind: "browser", username: "", hostname: "browser:1" },
		{ id: "p1", databaseConfigId: "cfg_a", kind: "proxy", username: "", hostname: "proxy" },
		{ id: "m9", databaseConfigId: "cfg_b", kind: "machine", username: "other", hostname: "pc" },
	];

	it("classifies rows by the device they came from, and skips what no device of this environment sent", async () => {
		const reads: string[] = [];
		const query: UsageQuery = async <T,>(sql: string, tenantId: string) => {
			reads.push(`${tenantId}:${sql.includes("otel_traces") ? "traces" : sql.includes("directory") ? "directory" : "activity"}`);
			if (sql.includes("otel_traces")) return [{ service: "bot", environment: "", calls: "7" }] as T[];
			if (sql.includes("directory")) return [] as T[];
			if (tenantId !== "cfg_a" || !sql.includes("shield360_collector_usage")) return [] as T[];
			return [
				{ collector_id: "m1", user_name: "", host_name: "" },
				{ collector_id: "b1", user_name: "ryan@contoso.com", host_name: "browser:1" },
				{ collector_id: "p1", user_name: "sam@contoso.com", host_name: "proxy" },
				{ collector_id: "proxykey_k1", user_name: "lee@contoso.com", host_name: "" },
				// An application's SDK: its end users are not monitored people.
				{ collector_id: "", user_name: "customer-123", host_name: "" },
				// Enrolled in cfg_b: never speaks for cfg_a.
				{ collector_id: "m9", user_name: "other", host_name: "pc" },
			] as T[];
		};
		const month = await collectOrganisationMonth({ environments, devices, start, end, query });
		expect(month.observations).toEqual([
			{ tenantId: "cfg_a", source: "machine", deviceId: "m1", userName: "rrader", hostName: "laptop" },
			{ tenantId: "cfg_a", source: "browser", deviceId: "b1", userName: "ryan@contoso.com", hostName: "browser:1" },
			{ tenantId: "cfg_a", source: "gateway", deviceId: "p1", userName: "sam@contoso.com", hostName: "proxy" },
			{ tenantId: "cfg_a", source: "gateway", deviceId: "proxykey_k1", userName: "lee@contoso.com", hostName: "" },
		]);
		// One traces read for the shared database, production only if every environment on it is.
		expect(reads.filter((r) => r.endsWith("traces"))).toEqual(["cfg_a:traces"]);
		expect(month.apps).toEqual([{ configProduction: false, rows: [{ service: "bot", environment: "", calls: 7 }] }]);
		expect(month.failed).toEqual([]);
	});

	it("an environment that cannot be read is reported, and the rest still count", async () => {
		const query: UsageQuery = async <T,>(sql: string, tenantId: string) => {
			if (tenantId === "cfg_a" && sql.includes("shield360_collector_usage")) throw new Error("ClickHouse down");
			return [] as T[];
		};
		const errors: string[] = [];
		const month = await collectOrganisationMonth({ environments, devices, start, end, query, onError: (t) => errors.push(t) });
		expect(month.failed).toEqual(["cfg_a"]);
		expect(errors).toEqual(["cfg_a"]);
	});
});
