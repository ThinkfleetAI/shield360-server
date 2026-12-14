/**
 * @jest-environment node
 *
 * SHIELD: NVIDIA OpenShell sandbox decisions in the SIEM export. They are
 * read from each config's own otel_traces, walking the time the platform
 * received them (stamped at ingest) and the span id, and mapped back to the
 * OCSF class OpenShell wrote them as — from the minimised attributes
 * Shield360 stored, never adding what it dropped.
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({ connectorDataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), dataCollector: jest.fn() }));
const mockTraces = jest.fn();
jest.mock("@/lib/platform/traces/clickhouse-read", () => ({
	traceReadScope: jest.fn(async (id: string) => ({ table: `db_${id}.otel_traces`, where: "1 = 1" })),
	queryScopedTracesSql: (...a: unknown[]) => mockTraces(...a),
}));

import { openShellQuery, readClickHouseStream, streamsFor } from "@/lib/platform/siem/sources";
import { openShellSpanToOcsf, stableEventId, type OpenShellSiemRow } from "@/lib/platform/siem/ocsf";
import { SIEM_CATEGORIES } from "@/lib/platform/siem/types";
import { categoryLabel } from "@/components/(playground)/settings/siem/shared";

const CTX = { organisationId: "org_1", projectId: "p1", databaseConfigId: "cfg_1", environment: "production" };
const CURSOR = { t: "2026-10-23T19:00:00.000Z", id: "9bf83dd95c083001" };

const row = (over: Partial<OpenShellSiemRow>): OpenShellSiemRow => ({
	trace_id: "6b1a51f57d2c7833a44a15d1b519b5fa",
	span_id: "9bf83dd95c083001",
	span_name: "openshell.network",
	time_ms: Date.parse("2026-10-23T19:29:51.862Z"),
	received_ms: Date.parse("2026-10-23T19:29:53.000Z"),
	cls: "network",
	activity: "open",
	decision: "deny",
	disposition: "blocked",
	severity: "medium",
	reason: "transparent_tcp_policy_denied",
	dest_host: "httpbin.org",
	dest_port: "443",
	http_method: "",
	http_scheme: "",
	http_path: "",
	executable: "/usr/bin/curl",
	agent: "claude",
	policy_rule: "",
	policy_engine: "",
	policy_hash: "",
	policy_changed: "",
	config_state: "",
	sandbox_id: "6b285808-0c37-403b-afc2-aebbf29481a0",
	sandbox_name: "agent1",
	workspace: "default",
	openshell_version: "0.1.5",
	ocsf_version: "1.8.0",
	host_name: "dev-laptop",
	user_name: "dev",
	...over,
});

describe("the category", () => {
	it("is one a destination can choose, with a label", () => {
		expect(SIEM_CATEGORIES).toContain("agent_sandbox");
		expect(categoryLabel("agent_sandbox")).toBeTruthy();
		expect(categoryLabel("agent_sandbox", true)).toBeTruthy();
	});

	it("reads one stream per database config", () => {
		const streams = streamsFor(["agent_sandbox"], [{ id: "cfg_1", projectId: "p1", environment: "production" }, { id: "bad id'", projectId: null, environment: "x" }]);
		expect(streams).toEqual([{ key: "openshell.cfg_1", kind: "openshell", databaseConfigId: "cfg_1", projectId: "p1", environment: "production" }]);
	});
});

describe("the read", () => {
	it("walks (received, span id) on the config's own traces, bounded and settled", () => {
		const sql = openShellQuery("db_cfg_1.otel_traces", CURSOR, 100);
		const ms = Date.parse(CURSOR.t);
		expect(sql).toContain("FROM db_cfg_1.otel_traces");
		expect(sql).toContain("ServiceName = 'openshell'");
		expect(sql).toContain(`> (toUInt64(${ms}), '9bf83dd95c083001')`);
		expect(sql).toContain(`Timestamp >= fromUnixTimestamp64Milli(toInt64(${ms - 7 * 86400000}))`);
		expect(sql).toMatch(/<= toUnixTimestamp64Milli\(now64\(3\)\) - 10000/);
		expect(sql).toContain("ORDER BY received_ms, SpanId");
		expect(sql).toContain("LIMIT 100");
		// What was never stored is never asked for: no body, no header, no query.
		expect(sql).not.toMatch(/body|header|query|cmd_line|message/i);
	});

	it("refuses an id that is not a span id", () => {
		expect(openShellQuery("t", { t: CURSOR.t, id: "x') OR 1=1 --" }, 10)).toContain("'')");
	});

	it("reads with the config's own connection and moves the cursor to the last row", async () => {
		mockTraces.mockResolvedValue({ data: [row({}), row({ span_id: "aaaaaaaaaaaaaaaa", received_ms: Date.parse("2026-10-23T19:30:00.000Z") })] });
		const result = await readClickHouseStream({ key: "openshell.cfg_1", kind: "openshell", databaseConfigId: "cfg_1", projectId: "p1", environment: "production" }, "org_1", CURSOR, 2);
		expect(mockTraces.mock.calls[0][2]).toBe("cfg_1");
		expect(mockTraces.mock.calls[0][0]).toContain("db_cfg_1.otel_traces");
		expect(result.events).toHaveLength(2);
		expect(result.next).toEqual({ t: "2026-10-23T19:30:00.000Z", id: "aaaaaaaaaaaaaaaa" });
		expect(result.more).toBe(true);
	});

	it("says why when the read fails", async () => {
		mockTraces.mockResolvedValue({ err: "Code: 60. UNKNOWN_TABLE" });
		await expect(readClickHouseStream({ key: "openshell.cfg_1", kind: "openshell", databaseConfigId: "cfg_1" }, "org_1", CURSOR, 2)).rejects.toThrow();
	});
});

describe("the mapping back to OCSF", () => {
	it("a denied connection is Network Activity, denied and blocked, by the binary, to the destination", () => {
		const e = openShellSpanToOcsf(row({}), CTX);
		expect(e).toMatchObject({ category: "agent_sandbox", kind: "openshell.network.deny", severity: "medium", host: "dev-laptop", user: "dev" });
		expect(e.id).toBe(stableEventId("openshell", "cfg_1", "6b1a51f57d2c7833a44a15d1b519b5fa9bf83dd95c083001"));
		expect(e.ocsf).toMatchObject({
			class_uid: 4001,
			category_uid: 4,
			activity_id: 1,
			activity_name: "Open",
			type_uid: 400101,
			action_id: 2,
			action: "Denied",
			disposition_id: 2,
			disposition: "Blocked",
			status_detail: "transparent_tcp_policy_denied",
			dst_endpoint: { hostname: "httpbin.org", port: 443 },
			actor: { process: { name: "curl", file: { path: "/usr/bin/curl", name: "curl" } }, app_name: "claude" },
			container: { uid: "6b285808-0c37-403b-afc2-aebbf29481a0", name: "agent1" },
			device: { hostname: "dev-laptop" },
		});
		expect(e.ocsf.metadata).toMatchObject({ version: "1.3.0", logged_time: Date.parse("2026-10-23T19:29:53.000Z") });
		expect((e.ocsf.unmapped as any).shield360).toMatchObject({ openshell_version: "0.1.5", source_ocsf_version: "1.8.0", workspace: "default" });
		expect(e.ocsf.firewall_rule).toBeUndefined();
	});

	it("an HTTP request is HTTP Activity by method, with the path only when it was stored", () => {
		const post = openShellSpanToOcsf(row({ span_name: "openshell.http", cls: "http", activity: "", http_method: "POST", http_scheme: "https", dest_host: "api.github.com", policy_rule: "github_readonly", policy_engine: "l7", executable: "", reason: "" }), CTX);
		expect(post.ocsf).toMatchObject({
			class_uid: 4002,
			activity_id: 6,
			activity_name: "Post",
			http_request: { http_method: "POST", url: { hostname: "api.github.com", port: 443, scheme: "https" } },
			firewall_rule: { name: "github_readonly", type: "l7" },
		});
		expect((post.ocsf.http_request as any).url.path).toBeUndefined();
		const withPath = openShellSpanToOcsf(row({ span_name: "openshell.http", cls: "http", http_method: "GET", http_scheme: "https", http_path: "/repos/x/y", decision: "allow", disposition: "allowed", severity: "informational" }), CTX);
		expect((withPath.ocsf.http_request as any).url).toMatchObject({ path: "/repos/x/y", url_string: "https://httpbin.org:443/repos/x/y" });
		expect(withPath.ocsf).toMatchObject({ activity_id: 3, action_id: 1, disposition_id: 1 });
		expect(withPath.severity).toBe("informational");
	});

	it("a policy replaced while running is a Device Config State Change", () => {
		const e = openShellSpanToOcsf(row({ span_name: "openshell.config", cls: "config", activity: "loaded", decision: "", disposition: "", severity: "informational", dest_host: "", dest_port: "", executable: "", reason: "", config_state: "loaded", policy_hash: "c6cf5c5e97b5fe52", policy_changed: "true" }), CTX);
		expect(e.kind).toBe("openshell.config.policy_changed");
		expect(e.ocsf).toMatchObject({ class_uid: 5019, category_uid: 5, activity_id: 1 });
		expect((e.ocsf.unmapped as any).shield360).toMatchObject({ policy_hash: "c6cf5c5e97b5fe52", policy_changed: true, config_state: "loaded" });
		expect(e.ocsf.action_id).toBeUndefined();
	});

	it("a process launch, an SSH session and an unknown class keep their place", () => {
		expect(openShellSpanToOcsf(row({ span_name: "openshell.process", cls: "process", activity: "launch", decision: "", executable: "sleep", dest_host: "", dest_port: "" }), CTX).ocsf).toMatchObject({
			class_uid: 1007,
			category_uid: 1,
			activity_id: 1,
			process: { name: "sleep" },
		});
		expect(openShellSpanToOcsf(row({ span_name: "openshell.ssh", cls: "ssh", activity: "open", decision: "allow", dest_host: "" }), CTX).ocsf).toMatchObject({ class_uid: 4007, activity_id: 1, action_id: 1 });
		expect(openShellSpanToOcsf(row({ span_name: "openshell.finding", cls: "finding", activity: "create", decision: "" }), CTX).ocsf).toMatchObject({ class_uid: 2004, category_uid: 2 });
	});

	it("carries nothing it was not given", () => {
		const e = openShellSpanToOcsf(row({ http_path: "", reason: "" }), CTX);
		const s = JSON.stringify(e);
		for (const absent of ["cmd_line", "http_request", "\"url\"", "src_endpoint", "proxy_endpoint", "status_detail", "message\":\"\""]) expect(s).not.toContain(absent);
	});
});
