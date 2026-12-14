/** @jest-environment node */
// SHIELD: demo — the records security-ops.js seeds for the rules engine, Bot
// Check, playbooks, threat intel, risk, problems, trace funnels, the usage
// meter and cloud metrics: in the shapes the screens parse, cleared by the
// nightly reset, and synthetic. Pure: no database.
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));

import { Prisma } from "@prisma/client";
import { parseEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { parseRuleSet, compiledIdOf } from "@/lib/security/rules/model";
import { ruleSetHash } from "@/lib/security/rules/store";
import { hasEdgeRules, importedRules } from "@/lib/security/rules/legacy";
import { compileRuleExpr } from "@/lib/security/rasp/rule-expr";
import { ruleBelongsTo } from "@/lib/security/rasp/events";
import { parsePlaybookInput } from "@/lib/security/playbooks/shared";
import { ENTITY_TYPES, RISK_CATEGORIES } from "@/lib/security/risk/score";
import { INDICATOR_TYPES, MATCH_FIELDS } from "@/lib/security/threat-intel/shared";
import { PROBLEM_SIGNAL_TYPES } from "@/lib/problems/shared";
import { parseFunnelDefinition } from "@/lib/platform/traces/funnel";
import { isPublicKey } from "@/lib/platform/bot-check/keys";
import { SERVICES } from "@/lib/platform/cloud-metrics/catalog";
import { awsResource, pointLabels, resourceAttributes } from "@/lib/platform/cloud-metrics/entities";
import { EDGE_EVENT_NAME, EDGE_RULES } from "@/lib/security/runtime-events/shared";
import { isCaseId } from "@/lib/platform/cases/input";
import { parseStory } from "@/lib/platform/analyst/case-investigation/attack-story/view";
import { STORY_LIMITS, STORY_STEP_ID, isStoryRef, isStoryStage } from "@/lib/platform/analyst/case-investigation/attack-story/types";
import { parseDefinition } from "@/lib/query-dashboards/definition";
import { parsePromQl } from "@/lib/query/promql/parse";
import { listStaticSources } from "@/lib/query/sources";

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { generateTelemetry } = require("../../../scripts/demo/lib/telemetry");
const { buildAppProtectionTelemetry } = require("../../../scripts/demo/lib/app-protection");
const { buildRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { LEGACY_EDGE, IMPORTED_RASP_RULE, AWS_ACCOUNT, canonicalJson } = require("../../../scripts/demo/lib/security-ops");
const { demoIds, addRuntimeTelemetry } = require("../../../scripts/demo/seed");
const { generateLiveSlice } = require("../../../scripts/demo/lib/live");

type Row = Record<string, any>;
const NOW = Date.UTC(2026, 10, 18, 15, 30);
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
const ops = records.securityOps;
const lastDay = (rows: Row[], column: string) => rows.filter((r) => Date.parse(r[column]) > NOW - DAY);

describe("the demo's rule set", () => {
	const [v1, v2] = ops.ruleSets;

	it("parses exactly as stored, with the hash change control compares", () => {
		for (const v of ops.ruleSets) {
			const parsed = parseRuleSet(v.rules);
			expect(parsed.ok).toBe(true);
			if (!parsed.ok) return;
			expect(canonicalJson(parsed.set)).toBe(canonicalJson(v.rules));
			expect(v.hash).toBe(ruleSetHash(parsed.set));
		}
		expect(ops.ruleSets.map((v: Row) => v.version)).toEqual([1, 2]);
	});

	it("starts with what the import makes of the old Edge lists and the RASP custom rule", () => {
		const waf = parseEdgeWaf({ access: { allow: LEGACY_EDGE.allow, deny: LEGACY_EDGE.deny }, exclusions: LEGACY_EDGE.exclusions });
		expect(waf).not.toBeNull();
		const expected = importedRules({ rasp: [{ ...IMPORTED_RASP_RULE, enabled: true }], waf: waf! }, new Set());
		const strip = (r: Row) => ({ ...r, changedAt: null, changedByUserId: null });
		expect(v1.rules.rules.map(strip)).toEqual(expected.map(strip));
		expect(v1.change).toBe("imported");
		expect(compileRuleExpr(IMPORTED_RASP_RULE.expression).ok).toBe(true);
		expect(v2.rules.rules.some((r: Row) => compiledIdOf(r as never) === IMPORTED_RASP_RULE.id)).toBe(true);
	});

	it("leaves nothing for the import to move again, so a nightly reset never duplicates the rules", () => {
		const waf = parseEdgeWaf(records.platform.edge.settings.waf);
		expect(waf).not.toBeNull();
		expect(hasEdgeRules(waf!)).toBe(false);
		expect(DEMO_TABLES.map((t: { model: string }) => t.model)).toEqual(expect.arrayContaining(["securityRuleSetVersion", "raspCustomRule"]));
	});

	it("gives the written rules something to count in the last day", () => {
		const events = lastDay(telemetry.otel_traces, "Timestamp")
			.filter((s: Row) => s["Events.Name"]?.[0] === EDGE_EVENT_NAME)
			.map((s: Row) => s["Events.Attributes"][0]["shield360.edge.rule"]);
		for (const rule of ["bot.fake", "challenge.issued", "ratelimit.exceeded", "ai_app.injection"]) expect([rule, events.includes(rule)]).toEqual([rule, true]);
		for (const rule of new Set(events)) expect(EDGE_RULES).toContain(rule);
		const custom = lastDay(telemetry.shield360_rasp_events, "occurred_at").filter((e: Row) => e.rule === `custom.${IMPORTED_RASP_RULE.id}`);
		expect(custom.length).toBeGreaterThan(0);
		for (const e of custom) expect(ruleBelongsTo(e.rule, e.attack)).toBe(true);
	});
});

describe("the demo's security operations records", () => {
	it("are playbooks the editor accepts, in dry run, with the containing one off", () => {
		for (const p of ops.playbooks) {
			const parsed = parsePlaybookInput(p);
			expect([p.id, parsed.ok]).toEqual([p.id, true]);
			expect(p.dryRun).toBe(true);
			if (p.steps.some((s: Row) => s.type.startsWith("contain_"))) expect(p.enabled).toBe(false);
		}
		const [run] = ops.runs;
		expect(run.dryRun).toBe(true);
		expect(ops.playbooks.map((p: Row) => p.id)).toContain(run.playbookId);
		expect(records.alerts.map((a: Row) => a.id)).toContain(run.subject.id);
	});

	it("keeps a manual threat-intel list whose matches Edge really saw", () => {
		const { indicators, matches } = ops.threatIntel;
		for (const i of indicators) {
			expect(INDICATOR_TYPES).toContain(i.type);
			expect(i.sourceKey).toBe("manual");
			expect(i.feedId).toBeNull();
		}
		const clientIps = new Set(telemetry.otel_traces.flatMap((s: Row) => (s["Events.Attributes"] || []).map((e: Row) => e["shield360.edge.client.ip"])));
		const networks = new Set(telemetry.otel_traces.map((s: Row) => s.SpanAttributes?.["shield360.edge.client.network"]));
		for (const m of matches) {
			expect(MATCH_FIELDS).toContain(m.field);
			expect(indicators.map((i: Row) => i.id)).toContain(m.indicatorId);
			expect(m.field === "edge_client" ? clientIps.has(m.value) : networks.has(m.value)).toBe(true);
		}
	});

	it("scores entities in the scorer's own categories", () => {
		for (const r of ops.risks) {
			expect(ENTITY_TYPES).toContain(r.entityType);
			expect(r.score).toBeGreaterThanOrEqual(0);
			expect(r.score).toBeLessThanOrEqual(100);
			for (const f of r.factors) expect(RISK_CATEGORIES).toContain(f.category);
		}
	});

	it("opens a problem behind the open incident, its signals pointing at seeded records", () => {
		const incidents = new Set(records.platform.oncall.incidents.map((i: Row) => i.id));
		const alerts = new Set(records.alerts.map((a: Row) => a.id));
		const monitors = new Set(records.platform.uptime.monitors.map((m: Row) => m.id));
		expect(ops.problems.map((p: Row) => p.status).sort()).toEqual(["closed", "open"]);
		for (const p of ops.problems) {
			expect(incidents.has(p.incidentId)).toBe(true);
			expect(p.signalCount).toBe(p.signals.length);
			for (const s of p.signals) {
				expect(PROBLEM_SIGNAL_TYPES).toContain(s.type);
				if (s.type === "alert") expect(alerts.has(s.sourceId)).toBe(true);
				if (s.type === "uptime") expect(monitors.has(s.sourceId)).toBe(true);
			}
		}
	});

	it("saves a funnel the trace page parses, over spans the demo writes", () => {
		for (const f of ops.funnels) {
			const def = parseFunnelDefinition(f.definition);
			for (const step of def.steps) expect(telemetry.otel_traces.some((s: Row) => s.ServiceName === step.service && s.SpanName === step.operation)).toBe(true);
		}
	});

	it("meters usage every day and caps one noisy log stream", () => {
		const { caps, days } = ops.ingest;
		expect(caps).toHaveLength(1);
		expect(new Set(days.map((d: Row) => d.day.toISOString())).size).toBe(30);
		for (const d of days) expect(d.kept + d.capped).toBe(d.received);
		expect(days.some((d: Row) => d.capped > BigInt(0))).toBe(true);
	});

	it("has a Bot Check site with a real-shaped key and verdicts", () => {
		expect(isPublicKey(ops.botCheck.sites[0].publicKey)).toBe(true);
		expect(new Set(ops.botCheck.events.map((e: Row) => e.verdict))).toEqual(new Set(["human", "likely_bot", "verified_agent", "unknown"]));
	});

	it("writes one AWS account's resources as the CloudWatch pull would", () => {
		expect(ops.cloudConnection.status).toBe("disabled");
		expect(ops.cloudConnection.secretRef).toBeNull();
		expect(AWS_ACCOUNT).toBe("123456789012");
		const gauge = telemetry.otel_metrics_gauge.filter((r: Row) => r.ResourceAttributes["shield360.source"] === "cloud-metrics");
		expect(gauge.length).toBeGreaterThan(0);
		// The trickle keeps them coming, with the seed's own resources.
		const live = generateLiveSlice(world, { from: NOW, to: NOW + 5 * MIN, tenant: TENANT }).otel_metrics_gauge.filter((r: Row) => r.ResourceAttributes["shield360.source"] === "cloud-metrics");
		expect(new Set(live.map((r: Row) => r.ResourceAttributes["cloud.resource_id"]))).toEqual(new Set(gauge.map((r: Row) => r.ResourceAttributes["cloud.resource_id"])));
		const byId = new Map<string, Row>(gauge.map((r: Row) => [r.ResourceAttributes["cloud.resource_id"], r]));
		for (const [, row] of Array.from(byId)) {
			const service = SERVICES.aws.find((s) => s.id === row.ResourceAttributes["shield360.cloud.service"]) as (typeof SERVICES.aws)[number] & { dimensions: string[] };
			const dims = { [service.dimensions[0]]: row.ResourceAttributes["cloud.resource_id"].split(/[/:]/).pop() };
			const resource = awsResource(service as never, "us-east-2", AWS_ACCOUNT, dims, new Map([[row.ResourceAttributes["cloud.resource_id"], row.ResourceAttributes["shield360.cloud.resource_name"]]]))!;
			expect(row.ResourceAttributes).toEqual(resourceAttributes(resource));
			expect(row.Attributes).toEqual(pointLabels(resource));
			for (const name of new Set(gauge.filter((g: Row) => g.ResourceAttributes === row.ResourceAttributes).map((g: Row) => g.MetricName))) {
				if (name !== "system.cpu.utilization") expect(service.metrics.map((m) => m.name)).toContain(name);
			}
		}
	});
});

describe("the demo's cases", () => {
	const all = [...records.oversight.cases.cases, ...ops.attackCase.cases];

	it("have ids the case routes accept (the attack story page refused demo_case_1)", () => {
		for (const c of all) expect([c.id, isCaseId(c.id)]).toEqual([c.id, true]);
		expect(new Set(all.map((c: Row) => c.id)).size).toBe(all.length);
		const cases = new Set(all.map((c: Row) => c.id));
		for (const e of [...records.oversight.cases.evidence, ...records.oversight.cases.events, ...ops.attackCase.events]) {
			expect(isCaseId(e.id)).toBe(true);
			expect(cases.has(e.caseId)).toBe(true);
		}
	});

	it("include a built attack story whose every step rests on the night's own Edge requests", () => {
		const [row] = ops.attackCase.stories;
		expect(row.status).toBe("done");
		expect(ops.attackCase.cases.map((c: Row) => c.id)).toContain(row.caseId);
		const story = parseStory(row.story)!;
		expect(story).not.toBeNull();
		expect(story.steps.length).toBeGreaterThanOrEqual(3);
		expect(story.steps.length).toBeLessThanOrEqual(STORY_LIMITS.steps);
		expect(story.summary.length).toBeLessThanOrEqual(STORY_LIMITS.summary);
		const requests = new Set(telemetry.otel_traces.map((s: Row) => `request:${s.TraceId}:${s.SpanId}`));
		for (const step of story.steps) {
			expect(STORY_STEP_ID.test(step.id)).toBe(true);
			expect(isStoryStage(step.stage)).toBe(true);
			expect(step.evidence.length).toBeGreaterThan(0);
			expect(step.evidence.length).toBeLessThanOrEqual(STORY_LIMITS.evidencePerStep);
			for (const e of step.evidence) {
				expect(isStoryRef(e.ref)).toBe(true);
				expect(requests.has(e.ref)).toBe(true);
			}
		}
		expect(story.client?.network).toBe("203.0.113.0/24");
		// Sealed with the app's key (here the test's NEXTAUTH_SECRET), never in the clear.
		expect(row.targetSealed).toEqual(expect.any(String));
		expect(row.targetSealed).not.toContain("203.0.113");
		expect(JSON.stringify(row.story)).not.toMatch(/203\.0\.113\.\d+(?!\/)\b/);
	});
});

describe("the demo's query dashboard", () => {
	const [dash] = ops.dashboards;
	const sources = new Set(listStaticSources().map((s) => s.name));

	it("parses, and uses every newer panel type", () => {
		const def = parseDefinition(dash.definition);
		expect(def.panels).toHaveLength(dash.definition.panels.length);
		for (const viz of ["stat", "bargauge", "toplist", "histogram", "state", "table"]) expect(def.panels.map((p) => p.viz)).toContain(viz);
	});

	it("reads only Engineering sources the demo fills", () => {
		expect(dash.workspace).toBe("engineering");
		for (const panel of dash.definition.panels) {
			for (const query of panel.query.queries) {
				expect(() => parsePromQl(query.expr)).not.toThrow();
				const names = Array.from(String(query.expr).matchAll(/([a-z_]+)\{/g)).map((m) => m[1]);
				for (const name of names) expect([name, sources.has(name)]).toEqual([name, true]);
				for (const name of names) expect(listStaticSources().find((s) => s.name === name)!.workspace).toBe("engineering");
			}
		}
	});
});

describe("the reset and the data", () => {
	const models = new Map(Prisma.dmmf.datamodel.models.map((m) => [m.name, m]));
	const check = (name: string, rows: Row[]) => {
		const model = models.get(name)!;
		expect(model).toBeDefined();
		const scalar = new Set(model.fields.filter((f) => f.kind !== "object").map((f) => f.name));
		const required = model.fields.filter((f) => f.kind !== "object" && f.isRequired && !f.hasDefaultValue && !f.isUpdatedAt).map((f) => f.name);
		expect([name, rows.length > 0]).toEqual([name, true]);
		for (const row of rows) {
			for (const key of Object.keys(row)) expect([name, key, scalar.has(key)]).toEqual([name, key, true]);
			for (const key of required) expect([name, key, row[key] !== undefined]).toEqual([name, key, true]);
		}
	};
	const TABLES: [string, string, Row[]][] = [
		["SecurityRuleSetVersion", "securityRuleSetVersion", ops.ruleSets],
		["ConnectorInstance", "connectorInstance", [ops.cloudConnection]],
		["BotCheckSite", "botCheckSite", ops.botCheck.sites],
		["BotCheckEvent", "botCheckSite", ops.botCheck.events],
		["BotCheckChallengeCount", "botCheckSite", ops.botCheck.counts],
		["SecurityPlaybook", "securityPlaybook", ops.playbooks],
		["SecurityPlaybookRun", "securityPlaybook", ops.runs],
		["ThreatIntelIndicator", "threatIntelIndicator", ops.threatIntel.indicators],
		["ThreatIntelMatch", "threatIntelMatch", ops.threatIntel.matches],
		["SecurityEntityRisk", "securityEntityRisk", ops.risks],
		["Problem", "problem", ops.problems],
		["TraceFunnel", "traceFunnel", ops.funnels],
		["IngestCap", "ingestCap", ops.ingest.caps],
		["IngestUsageDay", "ingestUsageDay", ops.ingest.days],
		["QueryDashboard", "queryDashboard", ops.dashboards],
		["SecurityCase", "securityCase", ops.attackCase.cases],
		["SecurityCaseEvent", "securityCase", ops.attackCase.events],
		["AnalystAttackStory", "analystAttackStory", ops.attackCase.stories],
	];

	it("gives every model its columns and required fields, and clears each by the demo's own ids", () => {
		const cleared = new Set(DEMO_TABLES.map((t: { model: string }) => t.model));
		for (const [name, clearedBy, rows] of TABLES) {
			check(name, rows);
			expect([name, cleared.has(clearedBy)]).toEqual([name, true]);
		}
		for (const table of DEMO_TABLES) {
			const scope = JSON.stringify(table.where(ids));
			expect(scope.includes(ids.organisationId) || scope.includes(ids.databaseConfigId)).toBe(true);
		}
	});

	it("names only documentation addresses and reserved hosts", () => {
		const text = JSON.stringify({ ...ops, botCheck: { ...ops.botCheck, sites: [] }, ingest: null }, (_, v) => (typeof v === "bigint" ? String(v) : v));
		for (const ip of text.match(/\b\d{1,3}(?:\.\d{1,3}){3}\b/g) || []) expect(ip).toMatch(/^(192\.0\.2|198\.51\.100|203\.0\.113|198\.1[89])\./);
		for (const host of text.match(/\b[a-z0-9-]+(?:\.[a-z0-9-]+)*\.(?:com|net|org|io|example|invalid)\b/g) || []) {
			expect([host, /(\.example|\.invalid|^generativelanguage\.googleapis\.com|^api\.openai\.com)$/.test(host)]).toEqual([host, true]);
		}
	});
});
