/**
 * @jest-environment node
 *
 * SHIELD: the demo's command center apps and oversight pages — cases, vendor
 * due diligence, model testing and the inbound agent log. Built without a
 * database; judged with the app's own rules, so each page tells the story it
 * is seeded for: named apps with a believable mix in the command center,
 * cases in every working state, most vendors current, an overdue
 * revalidation and a drift to act on, and an inbound log in Observe mode.
 */
import { assessVendor } from "@/lib/platform/governance/vendors/assess";
import { scheduleFor, defaultCadence } from "@/lib/platform/governance/model-testing/schedule";
import { driftLevel } from "@/lib/platform/governance/model-testing/drift";
import { mergeProtection } from "@/lib/command/protection";
import { commandAppRows } from "@/lib/command/view";
import { serviceOf } from "@/lib/incidents/policy";
import { subjectHash as productSubjectHash } from "@/lib/platform/cases/subjects";
import { CASE_STATUSES, EVIDENCE_KINDS } from "@/lib/platform/cases/types";
import { parseFeedRowId } from "@/lib/platform/compliance/feed-ids";
import { ASSURANCE_LEVELS, INBOUND_STATUSES } from "@/lib/platform/inbound-agents/types";
import { RASP_ATTACK_TYPES } from "@/lib/security/rasp/types";

jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("bcrypt-ts", () => ({}));

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { generateTelemetry } = require("../../../scripts/demo/lib/telemetry");
const { buildRecords, resetRecords, DEMO_TABLES } = require("../../../scripts/demo/lib/postgres");
const { buildAppProtectionTelemetry, liveAppProtectionRows, APP_PROTECTION } = require("../../../scripts/demo/lib/app-protection");
const { generateLiveSlice } = require("../../../scripts/demo/lib/live");
const { COLLEAGUE_ID_PREFIX } = require("../../../scripts/demo/lib/colleagues");
const { demoIds } = require("../../../scripts/demo/seed");

const NOW = Date.UTC(2026, 9, 30, 9, 0, 0);
const DAY = 24 * 3600_000;
const ids = demoIds({});
const world = buildWorld("northwind");
const telemetry = generateTelemetry(world, { now: NOW, days: 28, tenant: ids.databaseConfigId });
const ENV = { NEXTAUTH_SECRET: "test-only-demo-secret" };
const records = buildRecords(world, ids, NOW, { telemetry, env: ENV });
const o = records.oversight;
const today = new Date(NOW);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);

describe("the reset", () => {
	const models = ["securityCaseEvent", "securityCaseEvidence", "securityCase", "aiVendor", "vendorProcurementStandard", "modelValidation", "modelMonitoringEntry", "modelMaterialChange", "modelValidationCadence", "inboundAgentDecision", "inboundAgentPolicy", "raspSetting"];
	const at = (model: string) => DEMO_TABLES.findIndex((t: { model: string }) => t.model === model);

	it("clears every new table, by the demo's own ids, a case's children before the case", () => {
		for (const model of models) expect([model, at(model) >= 0]).toEqual([model, true]);
		expect(at("securityCaseEvent")).toBeLessThan(at("securityCase"));
		expect(at("securityCaseEvidence")).toBeLessThan(at("securityCase"));
		for (const model of models.filter((m) => m !== "vendorProcurementStandard")) {
			expect(DEMO_TABLES[at(model)].where(ids)).toEqual({ databaseConfigId: ids.databaseConfigId });
		}
		expect(DEMO_TABLES[at("vendorProcurementStandard")].where(ids)).toEqual({ organisationId: ids.organisationId });
	});

	it("is idempotent: the same seed and time give the same records (sealed names aside), and a reset recreates them all", async () => {
		const again = buildRecords(buildWorld("northwind"), ids, NOW, { telemetry, env: ENV }).oversight;
		const unsealed = (x: typeof o) => JSON.stringify({ ...x, cases: { ...x.cases, cases: x.cases.cases.map((c: Record<string, unknown>) => ({ ...c, subjectSealed: null })) } });
		expect(unsealed(again)).toEqual(unsealed(o));

		const created: Record<string, number> = {};
		const tx: any = new Proxy({}, { get: (_t, model: string) => (model === "$queryRawUnsafe" ? async () => [] : { deleteMany: async () => ({}), createMany: async ({ data }: { data: unknown[] }) => { created[model] = (created[model] || 0) + data.length; }, create: async () => { created[model] = (created[model] || 0) + 1; } }) });
		await resetRecords({ $transaction: async (work: (t: unknown) => Promise<unknown>) => work(tx) }, ids, records);
		expect(created.securityCase).toBe(o.cases.cases.length);
		expect(created.aiVendor).toBe(o.vendors.vendors.length);
		expect(created.vendorProcurementStandard).toBe(1);
		expect(created.modelValidation).toBe(o.modelTesting.validations.length);
		expect(created.inboundAgentDecision).toBe(o.inbound.decisions.length);
		expect(created.inboundAgentPolicy).toBe(1);
		expect(created.raspSetting).toBe(o.raspSettings.length);
	});

	it("keeps every row in the demo's environment or organisation", () => {
		for (const list of [o.cases.cases, o.cases.evidence, o.cases.events, o.vendors.vendors, o.modelTesting.validations, o.modelTesting.changes, o.modelTesting.monitoring, o.modelTesting.cadences, o.inbound.decisions, [o.inbound.policy], o.raspSettings]) {
			for (const row of list) expect(row.databaseConfigId).toBe(ids.databaseConfigId);
		}
		expect(o.vendors.standard.organisationId).toBe(ids.organisationId);
	});
});

describe("cases", () => {
	const cases = o.cases.cases;

	it("are in every working state, one past its due date, assigned to demo colleagues", () => {
		const statuses = new Set(cases.map((c: { status: string }) => c.status));
		for (const s of ["new", "investigating", "escalated", "resolved"]) expect(statuses.has(s)).toBe(true);
		for (const c of cases) expect((CASE_STATUSES as readonly string[]).includes(c.status)).toBe(true);
		const overdue = cases.filter((c: any) => !["resolved", "dismissed"].includes(c.status) && c.slaDueAt.getTime() < NOW);
		expect(overdue).toHaveLength(1);
		// The SLA job already alerted it, so it does not raise another alert after the reset.
		expect(overdue[0].slaBreachAlertedAt).not.toBeNull();
		for (const c of cases) if (c.assigneeUserId) expect(c.assigneeUserId.startsWith(COLLEAGUE_ID_PREFIX)).toBe(true);
		expect(cases.find((c: any) => c.status === "escalated").findingId).toBeTruthy();
	});

	it("link to the night's own events and the analyst's story, by reference only", () => {
		const eventIds = new Set([...telemetry.shield360_guard_events, ...telemetry.shield360_policy_violations, ...telemetry.shield360_injection_events].map((r: any) => r.event_id));
		const findingIds = new Set(records.findings.map((f: { id: string }) => f.id));
		for (const c of cases) expect([c.title, o.cases.evidence.some((e: any) => e.caseId === c.id)]).toEqual([c.title, true]);
		for (const e of o.cases.evidence) {
			expect((EVIDENCE_KINDS as readonly string[]).includes(e.kind)).toBe(true);
			if (e.kind === "story") expect(findingIds.has(e.ref)).toBe(true);
			else expect(eventIds.has(parseFeedRowId(e.ref)!.eventId)).toBe(true);
		}
	});

	it("pseudonymise the subject as the product does, and never keep a name in the clear", () => {
		const saved = { ...process.env };
		Object.assign(process.env, ENV);
		try {
			const names = new Set(world.people.flatMap((p: { userName: string; displayName: string }) => [p.userName, p.displayName]));
			for (const c of cases.filter((x: any) => x.subjectHash)) {
				const owner = world.people.find((p: { userName: string }) => productSubjectHash(ids.databaseConfigId, "person", p.userName) === c.subjectHash);
				expect(owner).toBeTruthy();
				expect(c.subjectSealed.startsWith("enc:v1:")).toBe(true);
				expect(names.has(c.subjectSealed)).toBe(false);
			}
		} finally {
			process.env = saved;
		}
		// Without a key nothing is sealed: the hash alone is kept.
		const keyless = buildRecords(world, ids, NOW, { telemetry, env: {} }).oversight.cases.cases;
		for (const c of keyless) expect(c.subjectSealed).toBeNull();
	});
});

describe("vendors", () => {
	const standard = { ...o.vendors.standard, effectiveDate: day(o.vendors.standard.effectiveDate) };
	const facts = (v: any) => ({
		...v,
		contractStart: day(v.contractStart),
		contractEnd: day(v.contractEnd),
		questionnaireDate: day(v.questionnaireDate),
		modelDocsReceivedAt: day(v.modelDocsReceivedAt),
		validationEvidenceAt: day(v.validationEvidenceAt),
		insuranceExpiresAt: day(v.insuranceExpiresAt),
		nextReviewAt: day(v.nextReviewAt),
	});
	const statuses = o.vendors.vendors.map((v: any) => [v.vendorKey, assessVendor(facts(v), standard, today).status]);
	const count = (s: string) => statuses.filter(([, x]: string[]) => x === s).length;

	it("are mostly current under an approved standard, with two lapsing soon and one missing", () => {
		expect(o.vendors.standard.status).toBe("approved");
		expect(o.vendors.standard.approvedByUserId).not.toBe(o.vendors.standard.draftedByUserId);
		expect(count("current")).toBeGreaterThanOrEqual(7);
		expect(count("expiring")).toBe(2);
		expect(count("missing")).toBe(1);
		for (const v of o.vendors.vendors) {
			if (v.status !== "active") continue;
			expect(v.riskRating).toBeTruthy();
		}
	});

	it("link AI systems, rate risk and set the next review", () => {
		const current = o.vendors.vendors.filter((v: any) => assessVendor(facts(v), standard, today).status === "current");
		for (const v of current) {
			expect(v.nextReviewAt.getTime()).toBeGreaterThan(NOW);
			expect(v.riskReason).not.toBe("");
		}
		expect(o.vendors.vendors.filter((v: any) => v.assetKeys.length > 0).length).toBeGreaterThanOrEqual(10);
	});
});

describe("model testing", () => {
	const t = o.modelTesting;
	const scheduleOf = (assetKey: string) => {
		const cadenceRow = t.cadences.find((c: any) => c.assetKey === assetKey);
		const cadence = cadenceRow ? { months: cadenceRow.months, revalidateDays: cadenceRow.revalidateDays, custom: true } : defaultCadence();
		const validations = t.validations.filter((v: any) => v.assetKey === assetKey).map((v: any) => ({ id: v.id, validatedOn: day(v.validatedOn)!, kind: v.kind, status: v.status, decision: v.decision }));
		const changes = t.changes.filter((c: any) => c.assetKey === assetKey).map((c: any) => ({ id: c.id, changedOn: day(c.changedOn)!, revalidateBy: day(c.revalidateBy)!, resolvedAt: null }));
		return scheduleFor(validations, changes, cadence, today);
	};

	it("has an independent validator, an overdue revalidation, an open material change and a drift to act on", () => {
		expect(t.validations.some((v: any) => v.independent && v.method === "external" && v.status === "signed_off")).toBe(true);
		const states = Array.from(new Set(t.validations.map((v: any) => v.assetKey))).map((key) => scheduleOf(key as string));
		expect(states.filter((s) => s.state === "overdue")).toHaveLength(1);
		expect(states.some((s) => s.dueReason === "material_change" && s.openChanges === 1)).toBe(true);
		for (const m of t.monitoring) expect(m.level).toBe(driftLevel(m.value, m.warnAt, m.actAt));
		expect(t.monitoring.filter((m: any) => m.level === "act")).toHaveLength(1);
	});

	it("is signed off by a second person, never its author", () => {
		for (const v of t.validations.filter((x: any) => x.status === "signed_off")) {
			expect(v.signedOffByUserId).not.toBe(v.createdByUserId);
			expect(v.signedOffByUserId).not.toBe(v.submittedByUserId);
		}
	});
});

describe("inbound agents", () => {
	const { policy, decisions } = o.inbound;

	it("logs a believable month in Observe mode: nothing blocked, denials shown", () => {
		expect(policy.mode).toBe("observe");
		expect(decisions.length).toBeGreaterThan(100);
		for (const d of decisions) {
			expect(d.blocked).toBe(false);
			expect((INBOUND_STATUSES as readonly string[]).includes(d.status)).toBe(true);
			expect(d.checkedAt.getTime()).toBeLessThanOrEqual(NOW);
			expect(d.checkedAt.getTime()).toBeGreaterThan(NOW - 30 * DAY);
			if (d.reason) expect(d.reason).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
			if (d.assurance) expect((ASSURANCE_LEVELS as readonly string[]).includes(d.assurance)).toBe(true);
			if (d.operatorDomain) expect(d.operatorDomain.endsWith(".example")).toBe(true);
		}
		const has = (pred: (d: any) => boolean) => decisions.some(pred);
		for (const level of ASSURANCE_LEVELS) expect(has((d) => d.status === "verified" && d.assurance === level)).toBe(true);
		expect(has((d) => d.status === "absent" && d.decision === "deny")).toBe(true);
		expect(has((d) => d.status === "invalid" && d.reason === "replayed")).toBe(true);
		expect(new Set(decisions.map((d: any) => d.operatorId).filter(Boolean)).size).toBeGreaterThanOrEqual(3);
	});
});

describe("command center apps", () => {
	const seeded = buildAppProtectionTelemetry(world, { now: NOW, days: 28, tenant: ids.databaseConfigId });
	const since = NOW - DAY;
	const lastBy = (rows: any[], extra: (r: any) => Record<string, unknown> = () => ({})) => {
		const out = new Map<string, any>();
		for (const r of rows) {
			const t = Date.parse(r.seen_at);
			if (t < since) continue;
			const prev = out.get(r.app);
			out.set(r.app, { app: r.app, last: !prev || r.seen_at > prev.last ? r.seen_at.replace("T", " ").replace("Z", "") : prev.last, ...extra(r), enforcing: Boolean(prev?.enforcing) || Boolean(r.enforcing) });
		}
		return Array.from(out.values());
	};

	it("names every application, with a believable mix: most healthy, two needing attention", () => {
		const project = { projectId: ids.projectId, projectName: "Northwind Production" };
		const protection = mergeProtection(project, [{ runtime: lastBy(seeded.shield360_rasp_components), guard: lastBy(seeded.shield360_guard_heartbeats), settings: records.oversight.raspSettings }]);
		expect(protection.map((p) => p.app).sort()).toEqual(world.applications.map((a: { service: string }) => a.service).sort());
		const window = seeded.shield360_rasp_events.filter((e: any) => Date.parse(e.occurred_at) >= NOW - 7 * DAY);
		const byApp = Array.from(new Set(window.map((e: any) => e.app))).map((app) => {
			const rows = window.filter((e: any) => e.app === app);
			const sum = (pred: (e: any) => boolean) => rows.filter(pred).reduce((n: number, e: any) => n + e.count, 0);
			return { ...project, app, rasp: { events: sum(() => true), blocked: sum((e) => e.decision === "blocked"), monitored: sum((e) => e.decision === "monitored") }, guard: null, aiSecurity: null };
		});
		const rows = commandAppRows(null, { protection, protectionProjects: [ids.projectId], byApp } as any);
		const severity = Object.fromEntries(rows.map((r) => [r.app, r.severity]));
		expect(severity["contract-reviewer"]).toBe("critical");
		expect(severity["invoice-extractor"]).toBe("warning");
		expect(rows.filter((r) => r.attention).length).toBeLessThanOrEqual(4);
		expect(rows.filter((r) => !r.unprotected).length).toBe(5);
		expect(rows.some((r) => r.app === "")).toBe(false);
		for (const e of seeded.shield360_rasp_events) expect((RASP_ATTACK_TYPES as readonly string[]).includes(e.attack)).toBe(true);
	});

	it("counts the attack alerts against the app they name", () => {
		const rasp = records.alerts.filter((a: any) => a.kind === "rasp.attack");
		expect(rasp.length).toBeGreaterThan(0);
		for (const a of rasp) expect(Object.keys(APP_PROTECTION)).toContain(serviceOf(a));
		expect(rasp.filter((a: any) => a.status === "firing").map((a: any) => serviceOf(a))).toEqual(["contract-reviewer"]);
	});

	it("keeps reporting between resets: the trickle sends heartbeats and the daily package report", () => {
		const hour = Array.from({ length: 60 }, (_, i) => liveAppProtectionRows(world, { from: NOW + i * 60_000, to: NOW + (i + 1) * 60_000, tenant: ids.databaseConfigId }));
		const beats = hour.flatMap((s) => s.shield360_guard_heartbeats);
		expect(new Set(beats.map((b: any) => b.app)).size).toBe(Object.keys(APP_PROTECTION).length);
		const midnight = Math.floor(NOW / DAY) * DAY + DAY;
		const report = liveAppProtectionRows(world, { from: midnight, to: midnight + 5 * 60_000, tenant: ids.databaseConfigId });
		expect(new Set(report.shield360_rasp_components.map((c: any) => c.app)).size).toBe(Object.values(APP_PROTECTION).filter((p: any) => p.rasp).length);
		const slice = generateLiveSlice(world, { from: NOW, to: NOW + 15 * 60_000, tenant: ids.databaseConfigId });
		expect(slice.shield360_guard_heartbeats.length).toBeGreaterThan(0);
	});
});
