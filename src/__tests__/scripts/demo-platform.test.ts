/** @jest-environment node */
// SHIELD: demo — the features shipped since the seeder last grew: Edge,
// Tetragon, sandboxes, APM, logs, cluster metrics, on-call, code security,
// uptime, issues, behavior, flags and the NAIC registers. Pure: no database.
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { Prisma } from "@prisma/client";
import { RASP_VULNERABILITIES_SCHEMA, COLLECTOR_SCHEMA, allColumns } from "@/lib/platform/collector/schema";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { EDGE_RULES, EDGE_EVENT_NAME } from "@/lib/security/runtime-events/shared";
import { OPENSHELL_CLASSES, OPENSHELL_DECISIONS } from "@/lib/platform/openshell/attributes";
import { raspVulnFingerprint } from "@/lib/security/rasp/vulnerabilities";
import { RASP_VULN_RULES } from "@/lib/security/rasp/vulnerability-types";
import { ruleBelongsTo } from "@/lib/security/rasp/events";
import { OPERATORS } from "@/lib/platform/flags/engine";
import { MAX_SCAN_MS } from "@/lib/issues/sql";
import { parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { DECISION_ROLES, AUTONOMY_LEVELS, DATA_SENSITIVITY_LEVELS, REVERSIBILITY_LEVELS, VENDOR_DEPENDENCE_LEVELS, VOLUME_LEVELS } from "@/lib/platform/governance/ai-systems/types";
import { CHECK_EVERY_MS, removeUnseededAlerts, NEVER_DUE_MS } from "../../../scripts/demo/lib/platform-records";

const { buildWorld, releaseOf, RELEASE_CADENCE } = require("../../../scripts/demo/lib/world");
const { generateTelemetry } = require("../../../scripts/demo/lib/telemetry");
const { buildAppProtectionTelemetry, ATTACKS } = require("../../../scripts/demo/lib/app-protection");
const { buildRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { generateLiveSlice } = require("../../../scripts/demo/lib/live");
const { ERROR_QUIET_MS } = require("../../../scripts/demo/lib/infra");
const { demoIds, addRuntimeTelemetry } = require("../../../scripts/demo/seed");

type Row = Record<string, any>;
const NOW = Date.UTC(2026, 10, 6, 15, 30);
const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const ids = demoIds({});
const TENANT = ids.databaseConfigId;
const world = buildWorld("northwind");
const options = { now: NOW, days: 28, tenant: TENANT };
const telemetry = generateTelemetry(world, { ...options, projectId: ids.projectId });
Object.assign(telemetry, buildAppProtectionTelemetry(world, options));
addRuntimeTelemetry(telemetry, world, options);
const records = buildRecords(world, ids, NOW, { telemetry, env: { NEXTAUTH_SECRET: "test" } });
const platform = records.platform;
const spans = telemetry.otel_traces as Row[];
const logs = telemetry.otel_logs as Row[];
const within = (rows: Row[], column: string, ago: number) => rows.filter((r) => Date.parse(r[column]) > NOW - ago);

const edgeEvents = spans.filter((s) => s["Events.Name"]?.[0] === EDGE_EVENT_NAME);

describe("the demo's runtime detections", () => {
	it("gives every Edge category and decision something to show in the default 24 hours", () => {
		const recent = within(edgeEvents, "Timestamp", DAY).map((s) => s["Events.Attributes"][0]);
		const rules = new Set(recent.map((e) => e["shield360.edge.rule"]));
		for (const rule of ["waf.blocked", "waf.matched", "deception.hit", "ratelimit.exceeded", "access.denied", "reputation.escalated", "openapi.violation", "budget.exceeded"]) expect(rules.has(rule)).toBe(true);
		for (const rule of Array.from(rules)) expect(EDGE_RULES).toContain(rule);
		for (const event of recent) expect(event["shield360.edge.client.network"]).toMatch(/^(203\.0\.113|198\.51\.100|192\.0\.2)\.0\/24$/);
	});

	it("has Edge's live view filled by the trickle, with hosts on the reserved domain", () => {
		const slice = generateLiveSlice(world, { from: NOW, to: NOW + MIN, tenant: TENANT });
		const edge = slice.otel_traces.filter((s: Row) => s.ServiceName === "shield360-edge");
		expect(edge.length).toBeGreaterThan(0);
		for (const s of edge) {
			expect(s.SpanKind).toBe("SPAN_KIND_SERVER");
			expect(s.SpanAttributes["server.address"]).toMatch(/\.northwind-demo\.example$/);
			expect(s.ResourceAttributes["service.instance.id"]).toMatch(/^edge-prod-\d$/);
		}
	});

	it("writes Tetragon policy matches the tab's query selects", () => {
		const tetragon = logs.filter((l) => l.ResourceAttributes["log.source"] === "tetragon");
		expect(within(tetragon, "Timestamp", DAY).length).toBeGreaterThan(5);
		for (const l of tetragon) {
			expect(l.LogAttributes["tetragon.event"]).toMatch(/^process_(kprobe|tracepoint|lsm|uprobe)$/);
			expect(l.LogAttributes["tetragon.policy"]).not.toBe("");
		}
		const hours = Array.from({ length: 180 }, (_, i) => generateLiveSlice(world, { from: NOW + i * MIN, to: NOW + (i + 1) * MIN, tenant: TENANT }));
		expect(hours.flatMap((s) => s.otel_logs).some((l: Row) => l.ResourceAttributes["log.source"] === "tetragon")).toBe(true);
	});

	it("writes sandbox decisions as the OpenShell contract names them", () => {
		const sandbox = spans.filter((s) => s.ServiceName === "openshell");
		expect(within(sandbox, "Timestamp", DAY).length).toBeGreaterThan(5);
		for (const s of sandbox) {
			expect(s.SpanName.startsWith("openshell.")).toBe(true);
			expect(OPENSHELL_CLASSES).toContain(s.SpanAttributes["openshell.event.class"]);
			expect(OPENSHELL_DECISIONS).toContain(s.SpanAttributes["openshell.decision"]);
		}
	});

	it("keeps Edge and sandbox spans out of the agents materializer", () => {
		for (const s of spans.filter((x) => ["shield360-edge", "openshell"].includes(x.ServiceName))) expect(s.ResourceAttributes["telemetry.sdk.name"]).not.toBe("shield360");
	});
});

describe("the demo's runtime protection reports", () => {
	it("reports vulnerabilities as ingest would accept them, inside the default window at any hour", () => {
		const rows = telemetry.shield360_rasp_vulnerabilities as Row[];
		const columns = new Set(allColumns(RASP_VULNERABILITIES_SCHEMA).map((c) => c.name));
		for (const row of rows) {
			for (const key of Object.keys(row)) expect([key, columns.has(key)]).toEqual([key, true]);
			expect(RASP_VULN_RULES).toContain(row.rule);
			expect(row.fingerprint).toBe(raspVulnFingerprint(row.route, row.sink, row.input_key, row.rule));
		}
		expect(within(rows, "occurred_at", DAY).length).toBeGreaterThan(0);
	});

	it("keeps something waiting for a decision in any 24 hours, with rules the attack allows", () => {
		for (const a of ATTACKS) expect([a[2], ruleBelongsTo(a[2], a[1])]).toEqual([a[2], true]);
		const day = Array.from({ length: 24 * 60 }, (_, i) => generateLiveSlice(world, { from: NOW + i * MIN, to: NOW + (i + 1) * MIN, tenant: TENANT }));
		const events = day.flatMap((s) => s.shield360_rasp_events);
		expect(events.filter((e: Row) => e.decision === "monitored").length).toBeGreaterThan(3);
		expect(events.filter((e: Row) => e.decision === "blocked").length).toBeGreaterThan(3);
		expect(day.flatMap((s) => s.shield360_rasp_vulnerabilities).length).toBeGreaterThan(5);
	});
});

describe("the demo's alerts and incidents", () => {
	it("keeps the firing count believable, and every incident's alert exists", () => {
		expect(records.alerts.filter((a: Row) => a.status === "firing").length).toBeLessThanOrEqual(10);
		const alertIds = new Set(records.alerts.map((a: Row) => a.id));
		for (const link of platform.oncall.incidentAlerts) expect(alertIds.has(link.alertEventId)).toBe(true);
	});

	it("has one incident open and two with a remembered fix", () => {
		const statuses = platform.oncall.incidents.map((i: Row) => i.status);
		expect(statuses.filter((s: string) => s === "triggered")).toHaveLength(1);
		expect(platform.oncall.resolutions).toHaveLength(2);
		for (const r of platform.oncall.resolutions) expect(r.note.length).toBeGreaterThan(10);
	});

	it("never pages: no incident is due an escalation, and the policy takes no alert a cron raises", () => {
		for (const i of platform.oncall.incidents) expect(i.nextEscalationAt).toBeNull();
		expect(platform.oncall.policy.kinds).toEqual(["rasp.attack", "uptime.down"]);
		expect(platform.oncall.policy.autoResolve).toBe(false);
	});

	it("names only demo colleagues on call", () => {
		for (const id of platform.oncall.schedule.participants) expect(id).toMatch(/^demo_colleague_/);
	});

	it("removes only alerts the seed did not write, in the demo organization", async () => {
		const groupBy = jest.fn(async () => [{ kind: "risk.threshold", _count: { _all: 3 } }]);
		const deleteMany = jest.fn(async () => ({ count: 3 }));
		const result = await removeUnseededAlerts({ alertEvent: { groupBy, deleteMany } } as never, ids);
		expect(result).toEqual({ removed: 3, kinds: { "risk.threshold": 3 } });
		expect(deleteMany).toHaveBeenCalledWith({ where: { organisationId: ids.organisationId, NOT: { id: { startsWith: "demo_" } } } });
	});

	it("writes no seeded alert id outside the prefix the tidy keeps", () => {
		for (const a of records.alerts) expect(a.id).toMatch(/^demo_/);
	});
});

describe("the demo's code security", () => {
	const scans = records.codeScans;

	it("covers every priority source: a critical AI component, a committed secret, failed configuration, cost patterns", () => {
		const kinds = new Set(scans.findings.map((f: Row) => f.kind));
		for (const kind of ["vulnerability", "secret", "misconfiguration", "code", "cost"]) expect(kinds.has(kind)).toBe(true);
		expect(scans.findings.some((f: Row) => f.aiComponent && f.severity === "CRITICAL")).toBe(true);
		for (const f of scans.findings) expect(f.fingerprint).toMatch(/^[0-9a-f]{32}$/);
		expect(new Set(scans.findings.map((f: Row) => f.fingerprint)).size).toBe(scans.findings.length);
	});

	it("keeps findings on each target's latest scan, with history beside it", () => {
		const latest = new Set(scans.findings.map((f: Row) => f.scanId));
		for (const id of Array.from(latest)) expect(String(id).endsWith("_previous")).toBe(false);
		expect(scans.scans.filter((s: Row) => s.id.endsWith("_previous")).length).toBe(6);
		expect(scans.components.some((c: Row) => c.aiComponent)).toBe(true);
	});
});

describe("the demo's observability", () => {
	it("serves requests in every app, with releases that change over the window", () => {
		for (const app of world.applications) {
			const server = spans.filter((s) => s.ServiceName === app.service && s.SpanKind === "SPAN_KIND_SERVER");
			expect(within(server, "Timestamp", DAY).length).toBeGreaterThan(20);
			const llm = spans.filter((s) => s.ServiceName === app.service && s.SpanAttributes["gen_ai.request.model"]);
			expect(new Set(llm.map((s) => s.ResourceAttributes["service.version"])).size).toBeGreaterThanOrEqual(2);
			expect(RELEASE_CADENCE[app.service]).toBeDefined();
		}
		expect(releaseOf("support-assistant", NOW)).toMatch(/^3\.\d+\.0$/);
	});

	it("gives the service map edges between services, a database and an external host", () => {
		const byId = new Map(spans.map((s) => [s.SpanId, s]));
		const edges = spans.filter((s) => s.ParentSpanId && byId.get(s.ParentSpanId) && byId.get(s.ParentSpanId)!.ServiceName !== s.ServiceName);
		expect(edges.some((s) => s.ServiceName === "internal-search")).toBe(true);
		expect(spans.some((s) => s.SpanAttributes["db.system"] === "postgresql")).toBe(true);
		for (const s of edges.slice(0, 50)) expect(s.ResourceAttributes["service.version"]).toMatch(/^\d+\.\d+\.0$/);
		expect(spans.some((s) => s.SpanKind === "SPAN_KIND_CLIENT" && s.SpanAttributes["server.address"] === "api.openai.com")).toBe(true);
	});

	it("tags requests with customers and pods, so Compute can split a cost by route and customer", () => {
		const server = spans.filter((s) => s.SpanAttributes["http.route"]);
		expect(server.some((s) => s.SpanAttributes["shield360.customer.tenant_id"])).toBe(true);
		for (const s of server.slice(0, 200)) expect(s.ResourceAttributes["host.name"]).not.toBeUndefined();
		expect(server.some((s) => s.ResourceAttributes["k8s.pod.name"])).toBe(true);
	});

	it("keeps errors out of the issue scanner's reach: quiet before now, none in the trickle", () => {
		expect(ERROR_QUIET_MS).toBeGreaterThan(MAX_SCAN_MS);
		const errors = [...logs.filter((l) => l.SeverityNumber >= 17).map((l) => l.Timestamp), ...spans.filter((s) => s["Events.Name"]?.[0] === "exception").map((s) => s.Timestamp)];
		expect(errors.length).toBeGreaterThan(10);
		for (const at of errors) expect(Date.parse(at)).toBeLessThan(NOW - MAX_SCAN_MS);
		const hour = Array.from({ length: 60 }, (_, i) => generateLiveSlice(world, { from: NOW + i * MIN, to: NOW + (i + 1) * MIN, tenant: TENANT }));
		expect(hour.flatMap((s) => s.otel_logs).some((l: Row) => l.SeverityNumber >= 17)).toBe(false);
		expect(hour.flatMap((s) => s.otel_traces).some((s: Row) => s["Events.Name"]?.[0] === "exception")).toBe(false);
	});

	it("keeps every pod and node reporting through the trickle, on the seed's own pods", () => {
		const gauge = telemetry.otel_metrics_gauge as Row[];
		const pods = new Set(gauge.map((g) => g.ResourceAttributes["k8s.pod.name"]).filter(Boolean));
		const slice = generateLiveSlice(world, { from: NOW, to: NOW + MIN, tenant: TENANT });
		const live = new Set(slice.otel_metrics_gauge.map((g: Row) => g.ResourceAttributes["k8s.pod.name"]).filter(Boolean));
		expect(Array.from(live).sort()).toEqual(Array.from(pods).sort());
		expect(pods.has("shield360-edge-5f7c9d-k2x8p")).toBe(true);
		expect(slice.otel_logs.length + slice.otel_traces.length).toBeGreaterThan(0);
		// SHIELD: the cluster's hosts; the AWS account's EC2 instance (security-ops.js) comes from cloud metrics.
		const hosts = gauge.filter((g) => g.MetricName === "system.cpu.utilization" && Date.parse(g.TimeUnix) > NOW - 10 * MIN && g.ResourceAttributes["shield360.source"] !== "cloud-metrics");
		expect(new Set(hosts.map((g) => g.ResourceAttributes["host.name"])).size).toBe(3);
	});

	it("gives the network chart a counter that only rises, across the seed and the trickle", () => {
		const series = (rows: Row[]) => rows.filter((r) => r.MetricName === "system.network.io" && r.Attributes.direction === "receive" && r.ResourceAttributes["host.name"].startsWith("ip-10-0-1-11"));
		const seeded = series(telemetry.otel_metrics_sum).map((r) => r.Value);
		const later = series(generateLiveSlice(world, { from: NOW, to: NOW + 5 * MIN, tenant: TENANT }).otel_metrics_sum).map((r: Row) => r.Value);
		expect(later.length).toBeGreaterThan(0);
		expect(later[0]).toBeGreaterThan(Math.max(...seeded));
	});

	it("names the issues from the night's own exceptions, with counts that match", () => {
		expect(platform.issues.length).toBeGreaterThanOrEqual(5);
		const exceptions = spans.filter((s) => s["Events.Name"]?.[0] === "exception").length;
		expect(platform.issues.reduce((n: number, i: Row) => n + Number(i.count), 0)).toBe(exceptions);
		expect(platform.issues.filter((i: Row) => i.status === "resolved")).toHaveLength(1);
	});

	it("never lets the uptime worker probe a monitor, and uses only reserved hosts", () => {
		expect(NEVER_DUE_MS).toBeGreaterThan(DAY);
		for (const m of platform.uptime.monitors) {
			expect(m.url).toMatch(/^https:\/\/[a-z]+\.northwind-demo\.example\//);
			expect(m.nextCheckAt.getTime()).toBeGreaterThan(NOW + 2 * DAY);
		}
		expect(CHECK_EVERY_MS).toBe(5 * MIN);
	});

	it("rolls flags out with operators the engine knows, naming segments that exist", () => {
		const segments = new Set(platform.flags.segments.map((s: Row) => s.key));
		for (const s of platform.flags.segments) for (const c of s.conditions) expect(OPERATORS).toContain(c.operator);
		for (const f of platform.flags.flags) {
			for (const r of f.rules) {
				for (const c of r.conditions) {
					expect(OPERATORS).toContain(c.operator);
					if (c.operator === "in_segment") for (const v of c.values) expect(segments.has(v)).toBe(true);
				}
			}
		}
		// The experiment's spans are stamped with the flag's key.
		expect(spans.some((s) => s.SpanAttributes["shield360.flag.summarize-with-haiku"] === "on")).toBe(true);
	});
});

describe("the demo's settings and registers", () => {
	it("stores Edge's WAF settings in the shape the console parses, its bans moved into the rule set", () => {
		const waf = parseEdgeWaf(platform.edge.settings.waf);
		expect(waf).not.toBeNull();
		// SHIELD: security rules engine — the deny list and the exclusion are rules now (security-ops.js).
		expect(waf!.access.deny).toHaveLength(0);
		expect(waf!.exclusions).toHaveLength(0);
		expect(waf!.routes.contracts.mode).toBe("monitor");
		expect(platform.edge.settings.waf.deception.paths).toContain("/.env");
		const deny = records.securityOps.ruleSets[1].rules.rules.find((r: Row) => r.id === "edge-deny-list");
		expect(deny.threat.entry.cidrs).toHaveLength(3);
		for (const entry of deny.threat.entry.cidrs) expect(entry).toMatch(/^(203\.0\.113|198\.51\.100)\./);
	});

	it("tiers AI systems in the methodology's own words", () => {
		for (const p of platform.register.profiles) {
			expect(DECISION_ROLES).toContain(p.decisionRole);
			expect(AUTONOMY_LEVELS).toContain(p.tiering.autonomy);
			expect(REVERSIBILITY_LEVELS).toContain(p.tiering.reversibility);
			expect(VOLUME_LEVELS).toContain(p.tiering.volume);
			expect(DATA_SENSITIVITY_LEVELS).toContain(p.tiering.dataSensitivity);
			expect(VENDOR_DEPENDENCE_LEVELS).toContain(p.tiering.vendorDependence);
		}
	});
});

describe("the demo's records match the database", () => {
	const models = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
	const check = (name: string, rows: Row[]) => {
		const model = models.get(name)!;
		expect(model).toBeDefined();
		const scalar = new Map(model.fields.filter((f) => f.kind !== "object").map((f) => [f.name, f]));
		const required = model.fields.filter((f) => f.kind !== "object" && f.isRequired && !f.hasDefaultValue && !f.isUpdatedAt).map((f) => f.name);
		for (const row of rows) {
			for (const key of Object.keys(row)) expect([name, key, scalar.has(key)]).toEqual([name, key, true]);
			for (const key of required) expect([name, key, row[key] !== undefined]).toEqual([name, key, true]);
		}
	};

	it("gives every model its columns and required fields", () => {
		const p = platform;
		const tables: [string, Row[]][] = [
			["EdgeEnrollmentToken", p.edge.tokens], ["EdgeInstance", p.edge.instances], ["EdgeSettings", [p.edge.settings]], ["CollectorDevice", p.edge.devices],
			["OnCallSchedule", [p.oncall.schedule]], ["EscalationPolicy", [p.oncall.policy]], ["Incident", p.oncall.incidents], ["IncidentAlert", p.oncall.incidentAlerts], ["IncidentEvent", p.oncall.incidentEvents], ["IncidentResolution", p.oncall.resolutions], ["AlertEvent", p.oncall.alerts],
			["ManagedFinding", p.managedFindings], ["CodeScan", records.codeScans.scans], ["CodeScanFinding", records.codeScans.findings], ["CodeScanComponent", records.codeScans.components], ["CodeFindingStatus", records.codeScans.statuses],
			["GatewayWorkspace", p.workspaces], ["UptimeMonitor", p.uptime.monitors], ["UptimeCheck", p.uptime.checks], ["UptimeDay", p.uptime.days], ["ErrorIssue", p.issues], ["BehaviorFinding", p.behavior],
			["FeatureFlag", p.flags.flags], ["FeatureFlagVersion", p.flags.versions], ["FeatureFlagSegment", p.flags.segments], ["FeatureFlagExperiment", p.flags.experiments],
			["AiDataset", p.register.datasets], ["AiDatasetSystem", p.register.datasetSystems], ["AiDatasetEvent", p.register.datasetEvents], ["AisCommittee", p.register.committees], ["AisProgramDocument", p.register.documents], ["AiSystemProfile", p.register.profiles],
			["RaspVulnerabilityStatus", records.raspVulnerabilityStatuses],
		];
		for (const [name, rows] of tables) {
			expect([name, rows.length > 0]).toEqual([name, true]);
			check(name, rows);
		}
	});

	it("clears every new model in the nightly reset, by the demo's own ids", () => {
		const cleared = new Set(DEMO_TABLES.map((t: { model: string }) => t.model));
		for (const model of ["incident", "incidentResolution", "escalationPolicy", "onCallSchedule", "managedFinding", "edgeInstance", "edgeEnrollmentToken", "edgeSettings", "codeScan", "codeFindingStatus", "gatewayWorkspace", "uptimeMonitor", "errorIssue", "behaviorFinding", "featureFlag", "featureFlagSegment", "aiDataset", "aisProgramDocument", "aisCommittee", "aiSystemProfile", "raspVulnerabilityStatus"]) expect([model, cleared.has(model)]).toEqual([model, true]);
		for (const table of DEMO_TABLES) {
			const scope = JSON.stringify(table.where(ids));
			expect(scope.includes(ids.organisationId) || scope.includes(ids.databaseConfigId)).toBe(true);
		}
	});

	it("truncates every table the seed fills, and writes only columns those tables have", () => {
		for (const table of ["otel_logs", "otel_metrics_gauge", "otel_metrics_sum", "shield360_feedback", COLLECTOR_TABLES.aiSoftware]) expect(telemetry[table].length).toBeGreaterThan(0);
		const schema = COLLECTOR_SCHEMA.find((s) => s.table === COLLECTOR_TABLES.aiSoftware)!;
		const columns = new Set(allColumns(schema).map((c) => c.name));
		for (const key of Object.keys(telemetry[COLLECTOR_TABLES.aiSoftware][0])) expect([key, columns.has(key)]).toEqual([key, true]);
	});

	it("records AI interactions without their text, and keeps them coming", () => {
		for (const row of telemetry[COLLECTOR_TABLES.aiInteractions]) {
			expect(row.prompt).toBe("");
			expect(row.response).toBe("");
		}
		expect(within(telemetry[COLLECTOR_TABLES.aiInteractions], "occurred_at", DAY).length).toBeGreaterThan(5);
		const day = Array.from({ length: 12 * 60 }, (_, i) => generateLiveSlice(world, { from: NOW + i * MIN, to: NOW + (i + 1) * MIN, tenant: TENANT }));
		expect(day.flatMap((s) => s[COLLECTOR_TABLES.aiInteractions]).length).toBeGreaterThan(0);
	});

	it("links every prompt version to a prompt", () => {
		const prompts = new Set(telemetry.shield360_prompts.map((p: Row) => p.id));
		expect(prompts.size).toBe(3);
		for (const v of telemetry.shield360_prompt_versions) expect(prompts.has(v.prompt_id)).toBe(true);
		expect(telemetry.shield360_contexts.length).toBeGreaterThan(0);
	});

	it("keeps people and addresses synthetic", () => {
		const text = JSON.stringify([platform.oncall.incidentEvents, platform.managedFindings, platform.workspaces, platform.uptime.monitors, platform.edge.settings], (_k, v) => (typeof v === "bigint" ? String(v) : v));
		for (const ip of text.match(/\b\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}\b/g) || []) expect(ip).toMatch(/^(203\.0\.113|198\.51\.100|192\.0\.2|198\.18|198\.19)\./);
		for (const email of text.match(/[\w.+-]+@[\w.-]+/g) || []) expect(email).toMatch(/northwind-demo\.example$/);
	});
});
