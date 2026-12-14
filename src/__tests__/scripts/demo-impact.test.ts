/** @jest-environment node */
// SHIELD: demo — the AI system impact assessments the seeder writes
// (scripts/demo/lib/impact.js), held against the app's own TypeScript: the
// scope and coverage rules, the A.5 check and the control history, the
// workflow, the section parser, the facts shape and the overdue alert.
import { coverage, inScope, scopeAssets } from "@/lib/platform/governance/impact/scope";
import { applyStep } from "@/lib/platform/governance/impact/workflow";
import { parseSections } from "@/lib/platform/governance/impact/input";
import { asFacts } from "@/lib/platform/governance/impact/facts";
import { sectionsOf, toAssessmentView } from "@/lib/platform/governance/impact/records";
import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { MIN_TEAM_SIZE, isAssessmentId } from "@/lib/platform/governance/impact/types";
import { alertKind } from "@/lib/alerts/kinds";
import { goodEvidence } from "../../../test-support/controls-evidence";

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { buildRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { demoIds } = require("../../../scripts/demo/seed");
const { checkStatusOn } = require("../../../scripts/demo/lib/compliance");
const { REVIEW_DUE_IN_DAYS } = require("../../../scripts/demo/lib/impact");
const { agentKey } = require("../../../scripts/demo/lib/telemetry");

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 11, 15, 30);
const TODAY = Date.UTC(2026, 9, 11);
const ids = demoIds({});
const world = buildWorld("northwind");
const records = buildRecords(world, ids, NOW);
const rows = records.impact.assessments;
const events = records.impact.events;

/**
 * The AI systems the app counts as in scope in the demo: the LLM applications,
 * the coding agents the CLI instruments (traced, with tools: agents) and the
 * gateway agents.
 */
const SYSTEMS = [
	...world.applications.map((a: any) => `otel:${agentKey("northwind-prod", "production", a.service)}`),
	"gateway:demo_agent_triage",
	"gateway:demo_agent_release",
	"gateway:demo_agent_analyst",
];

describe("demo impact assessments", () => {
	it("cover every in-scope AI system the inventory records, as the app decides scope", () => {
		const inventoryKeys = new Set(records.inventory.map((r: any) => r.assetKey));
		for (const key of SYSTEMS) expect([key, inventoryKeys.has(key)]).toEqual([key, true]);
		for (const key of SYSTEMS) {
			const type = key.startsWith("gateway:") || records.inventory.find((r: any) => r.assetKey === key)?.purpose === "Coding agent" ? "agent" : "application";
			const record = records.inventory.find((r: any) => r.assetKey === key);
			expect(inScope({ type, active: true, status: record.statusOverride ?? "approved", record } as never)).toBe(true);
		}
		expect(new Set(rows.map((r: any) => r.assetKey))).toEqual(new Set(SYSTEMS));
		// No other tool is rated high and still allowed: v0 is high risk but rejected.
		const highTools = records.inventory.filter((r: any) => r.assetKey.startsWith("tool:") && r.riskRating === "high");
		expect(highTools.every((r: any) => r.statusOverride === "rejected")).toBe(true);
	});

	it("show approved assessments, one superseded version, one in review, none overdue and one review due next week", () => {
		const now = new Date(NOW);
		const c = coverage(SYSTEMS, rows.map((r: any) => ({ assetKey: r.assetKey, status: r.status, nextReviewDate: r.nextReviewDate ? r.nextReviewDate.toISOString().slice(0, 10) : null })), now);
		expect(c).toEqual(expect.objectContaining({ inScope: 9, assessed: 9, overdue: 0, missing: 0, inReview: 1 }));
		const by = (status: string) => rows.filter((r: any) => r.status === status).map((r: any) => r.assetName).sort();
		expect(by("superseded")).toEqual(["support-assistant"]);
		expect(by("in_review")).toEqual(["contract-reviewer"]);
		expect(rows.filter((r: any) => toAssessmentView(r, now).overdue)).toEqual([]);
		const copilot = rows.find((r: any) => r.assetName === "analytics-copilot");
		expect(copilot.status).toBe("approved");
		expect(Math.round((copilot.nextReviewDate.getTime() - TODAY) / DAY)).toBe(REVIEW_DUE_IN_DAYS);
		// The soonest review of any approved assessment.
		const soonest = rows.filter((r: any) => r.status === "approved").sort((a: any, b: any) => a.nextReviewDate - b.nextReviewDate)[0];
		expect(soonest.assetName).toBe("analytics-copilot");
		// The A.5 check is met today, as the live controls page will say.
		const check = CHECKS["impact.assessed"]({ ...goodEvidence(), now, inventory: { ...goodEvidence().inventory!, impactScope: SYSTEMS }, impactAssessments: rows.filter((r: any) => r.status !== "superseded").map((r: any) => ({ assetKey: r.assetKey, status: r.status, nextReviewDate: r.nextReviewDate ? r.nextReviewDate.toISOString().slice(0, 10) : null })) });
		expect(check.status).toBe("met");
	});

	it("agree with the control history: A.5.2–A.5.5 met on every recorded day, with no finding against them", () => {
		for (let d = 1; d <= 120; d++) expect([d, checkStatusOn("impact.assessed", d)]).toEqual([d, "met"]);
		// Every v1 was approved before the history starts, so nothing was missing on any recorded day.
		for (const r of rows.filter((x: any) => x.version === 1)) expect(r.approvedAt.getTime()).toBeLessThan(TODAY - 120 * DAY);
		const a5 = records.compliance.snapshots.filter((s: any) => ["A.5.2", "A.5.3", "A.5.4", "A.5.5"].includes(s.controlId));
		expect(a5.length).toBeGreaterThan(0);
		expect(a5.filter((s: any) => s.reasons.includes("impact.assessed"))).toEqual([]);
		const day1 = a5.filter((s: any) => Math.round((TODAY - s.day.getTime()) / DAY) === 1);
		expect(day1.map((s: any) => [s.controlId, s.status]).sort()).toEqual([["A.5.2", "met"], ["A.5.3", "met"], ["A.5.4", "met"], ["A.5.5", "met"]]);
		expect(records.compliance.findings.filter((f: any) => f.controlIds.some((id: string) => id.startsWith("A.5.")))).toEqual([]);
		// The deliberate live gap is still v0, rejected in the inventory and still used.
		expect(checkStatusOn("inventory.rejected_in_use", 1)).toBe("gap");
	});

	it("count the data gateway's agents as the applications they are linked to, rated like them", () => {
		const gatewayAgents = records.dataGateway.agents;
		expect(gatewayAgents.map((a: any) => a.name).sort()).toEqual(["analytics-copilot", "support-assistant"]);
		const assets = [
			...SYSTEMS.map((key) => ({ key, type: key.startsWith("gateway:") ? "agent" : "application", active: true, status: "approved", record: null, attributes: {} })),
			...gatewayAgents.map((a: any) => ({ key: `gateway:${a.id}`, type: "agent", active: true, status: "approved", record: null, attributes: { linked: [`otel:${a.agentKey}`] } })),
		];
		for (const a of gatewayAgents) {
			expect(SYSTEMS).toContain(`otel:${a.agentKey}`);
			const record = records.inventory.find((r: any) => r.assetKey === `gateway:${a.id}`);
			const app = records.inventory.find((r: any) => r.assetKey === `otel:${a.agentKey}`);
			expect([a.name, record?.riskRating]).toEqual([a.name, app.riskRating]);
		}
		expect(scopeAssets(assets as never[]).map((a: any) => a.key).sort()).toEqual([...SYSTEMS].sort());
	});

	it("record the residual risk the inventory holds for each asset, as approving one records it", () => {
		for (const r of rows.filter((x: any) => x.status === "approved")) {
			const record = records.inventory.find((i: any) => i.assetKey === r.assetKey);
			expect([r.assetName, r.residualRisk]).toEqual([r.assetName, record.riskRating]);
		}
	});

	it("hold sections the app's parser accepts, and replay through the app's workflow to their status", () => {
		for (const r of rows) {
			const sections = sectionsOf(r);
			const [err] = parseSections(sections as never);
			expect([r.assetName, r.version, err]).toEqual([r.assetName, r.version, null]);
			const mine = events.filter((e: any) => e.assessmentId === r.id).sort((a: any, b: any) => a.createdAt - b.createdAt);
			expect(mine[0]).toEqual(expect.objectContaining({ action: "create", fromStatus: null, toStatus: "draft" }));
			let status: any = "draft";
			for (const e of mine.slice(1)) {
				if (e.action === "update") continue;
				if (e.action === "supersede") {
					status = "superseded";
					continue;
				}
				const [refusal, step] = applyStep({ status, createdByUserId: "author", submittedByUserId: "author", sections }, e.action, "reviewer", e.createdAt, { nextReviewDate: r.nextReviewDate?.toISOString().slice(0, 10) });
				expect([r.assetName, e.action, refusal]).toEqual([r.assetName, e.action, null]);
				expect(e.toStatus).toBe(step!.to);
				status = step!.to;
			}
			expect([r.assetName, r.version, status]).toEqual([r.assetName, r.version, r.status]);
			if (r.status === "superseded") expect(rows.find((x: any) => x.id === r.supersededById)).toEqual(expect.objectContaining({ assetKey: r.assetKey, version: r.version + 1, status: "approved" }));
		}
	});

	it("carry facts in the app's shape, counted by team and naming nobody", () => {
		const names = world.people.flatMap((p: any) => [p.displayName, p.userName, p.email]);
		for (const r of rows) {
			const facts = asFacts(r.facts)!;
			expect(facts).not.toBeNull();
			expect(facts.facts.map((f) => f.id)).toEqual(["usage", "data_protection", "prompt_injection", "models", "agent_access", "evaluations", "risks", "decision"]);
			const usage = facts.facts[0].data as any;
			for (const t of usage.usersByTeam) expect(t.team === "other" || t.users >= MIN_TEAM_SIZE).toBe(true);
			const text = JSON.stringify(r.facts);
			for (const name of names) expect(text.includes(name)).toBe(false);
		}
	});

	it("raise no overdue alert, as none is overdue, and the risk the high IP harm opened", () => {
		expect(rows.filter((r: any) => r.overdueAlertedFor)).toEqual([]);
		expect(records.alerts.filter((a: any) => a.kind === "impact_assessment.overdue")).toEqual([]);
		expect(alertKind("impact_assessment.overdue")).toBeDefined();
		const withRisk = rows.filter((r: any) => r.riskIds.length);
		expect(withRisk.map((r: any) => r.assetName)).toEqual(["contract-reviewer"]);
		const risk = records.risks.find((x: any) => x.id === withRisk[0].riskIds[0]);
		expect(risk).toEqual(expect.objectContaining({ assetKeys: [withRisk[0].assetKey], category: "compliance" }));
	});

	it("are deterministic, scoped to the demo, keep their ids as days pass, and are reset with the rest", () => {
		const again = buildRecords(buildWorld("northwind"), ids, NOW).impact;
		expect(JSON.stringify(again)).toEqual(JSON.stringify(records.impact));
		const later = buildRecords(buildWorld("northwind"), ids, NOW + 3 * DAY).impact;
		expect(later.assessments.map((r: any) => r.id)).toEqual(rows.map((r: any) => r.id));
		expect(rows.every((r: any) => isAssessmentId(r.id) && r.databaseConfigId === ids.databaseConfigId)).toBe(true);
		expect(events.every((e: any) => e.databaseConfigId === ids.databaseConfigId)).toBe(true);
		// SHIELD: steps name the demo's colleague accounts (a supersession is the system's), and nobody approves their own.
		const { demoColleagues } = require("../../../scripts/demo/lib/colleagues");
		const colleagueIds = new Set(demoColleagues(world).map((c: any) => c.id));
		for (const e of events as any[]) expect(e.action === "supersede" ? e.actorUserId === null : colleagueIds.has(e.actorUserId)).toBe(true);
		for (const r of rows as any[]) if (r.approvedByUserId) expect(r.approvedByUserId).not.toBe(r.createdByUserId);
		const models = DEMO_TABLES.map((t: any) => t.model);
		expect(models.indexOf("impactAssessmentEvent")).toBeGreaterThanOrEqual(0);
		expect(models.indexOf("impactAssessmentEvent")).toBeLessThan(models.indexOf("impactAssessment"));
		const text = JSON.stringify(records.impact);
		const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
		expect(emails).toEqual([]);
	});
});
