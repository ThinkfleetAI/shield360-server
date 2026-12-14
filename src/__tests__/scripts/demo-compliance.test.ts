/** @jest-environment node */
// SHIELD: demo — the ISO/IEC 42001 management system the seeder writes
// (scripts/demo/lib/compliance.js). The seeder is plain JavaScript, so these
// tests hold its rows against the app's own TypeScript: the policy packs, the
// snapshot writer's evaluation, the findings, audit and review workflows, the
// suggestions and the management review input-pack builder.
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { evaluateFramework, evidenceChecksOf } from "@/lib/platform/governance/controls/evaluate";
import { attestationCheck, reviewDueAt } from "@/lib/platform/governance/controls/attestation";
import { controlHistory, dayKey, snapshotRows, type ControlDay } from "@/lib/platform/governance/controls/history-model";
import type { CheckResult, CheckStatus, EvidenceCheckId, SoaEntry } from "@/lib/platform/governance/controls/types";
import type { ControlEvidence } from "@/lib/platform/governance/controls/checks";
import { applyAction, effectivenessReviewDate, type ActionInput } from "@/lib/platform/governance/findings/workflow";
import { effectivenessCheck } from "@/lib/platform/governance/findings/effectiveness";
import { buildSuggestions, suggestionRange } from "@/lib/platform/governance/findings/suggestions";
import { toFindingView } from "@/lib/platform/governance/findings/view";
import { FINDING_SOURCES, isFindingId, type FindingStatus } from "@/lib/platform/governance/findings/types";
import { applyAuditStep, controlsInScope, independenceConflicts } from "@/lib/platform/governance/management-system/audit-workflow";
import { applyReviewStep, actionOverdue } from "@/lib/platform/governance/management-system/review-workflow";
import { asInputPack, buildInputPack } from "@/lib/platform/governance/management-system/input-pack";
import { ACTION_STATUSES, ACTION_CATEGORIES, CONCLUSIONS, isRecordId } from "@/lib/platform/governance/management-system/types";
import { reviewSchedule } from "@/lib/platform/governance/management-system/schedule";

const { buildWorld } = require("../../../scripts/demo/lib/world");
const { buildRecords } = require("../../../scripts/demo/lib/postgres");
const { demoIds } = require("../../../scripts/demo/seed");
const { CATALOG, checkStatusOn, NOT_RECORDED_DAYS, HISTORY_DAYS, SOA_COMPLETED_DAYS_AGO } = require("../../../scripts/demo/lib/compliance");

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 9, 11, 15, 30);
const TODAY = Date.UTC(2026, 9, 11);
const ids = demoIds({});
const world = buildWorld("northwind");
const records = buildRecords(world, ids, NOW);
const c = records.compliance;
const ISO = "iso_42001";
const isoPack = POLICY_PACKS.find((p) => p.framework === ISO)!;
// SHIELD: NIST AI RMF.
const NIST = "nist_ai_rmf";
const nistPack = POLICY_PACKS.find((p) => p.framework === NIST)!;

const daysAgoOf = (day: Date) => Math.round((TODAY - day.getTime()) / DAY);

/** A stored SoA row as the app reads it (soa.ts toSoaEntry). */
function toEntry(row: any): SoaEntry {
	const lastReviewedAt = row.lastReviewedAt ? row.lastReviewedAt.toISOString() : null;
	return {
		framework: row.framework,
		controlId: row.controlId,
		applicability: row.applicability,
		justification: row.justification,
		owner: row.owner,
		evidenceRef: row.evidenceRef,
		reviewCadenceDays: row.reviewCadenceDays,
		lastReviewedAt,
		reviewedBy: row.reviewedBy,
		reviewDueAt: reviewDueAt(lastReviewedAt, row.reviewCadenceDays),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** Each control's recorded days, as the history reader returns them. */
function historyOf(framework: string): Map<string, ControlDay[]> {
	const out = new Map<string, ControlDay[]>();
	for (const s of c.snapshots.filter((r: any) => r.framework === framework)) {
		const list = out.get(s.controlId) ?? [];
		list.push({ day: dayKey(s.day), status: s.status, checks: { met: s.checksMet, gap: s.checksGap, no_evidence: s.checksNoEvidence, not_applicable: s.checksNotApplicable }, reasons: s.reasons });
		out.set(s.controlId, list);
	}
	return out;
}

describe("demo controls catalog", () => {
	it("matches the app's policy packs: every framework, control and the checks behind each", () => {
		const fromApp = POLICY_PACKS.map((p) => ({
			framework: p.framework,
			attestable: !!p.attestable,
			controls: p.controls.map((ctl) => ({ id: ctl.control_id, title: ctl.title, checks: evidenceChecksOf(p, ctl), categories: ctl.finding_categories })),
		}));
		// When this fails, regenerate scripts/demo/lib/controls-catalog.json from POLICY_PACKS.
		expect(CATALOG).toEqual(fromApp);
	});
});

describe("demo Statement of Applicability", () => {
	const entries = c.soa.map(toEntry);

	it("has one entry for every ISO/IEC 42001 control, in this environment only", () => {
		expect(entries.map((e: SoaEntry) => e.controlId).sort()).toEqual(isoPack.controls.map((ctl) => ctl.control_id).sort());
		expect(isoPack.controls).toHaveLength(38);
		expect(c.soa.every((r: any) => r.databaseConfigId === ids.databaseConfigId && r.framework === ISO)).toBe(true);
	});

	it("reads as a real program today: mostly met, a few not applicable with reasons, two reviews overdue and one undecided", () => {
		const now = new Date(NOW);
		const statuses: [string, CheckStatus][] = entries.map((e: SoaEntry) => [e.controlId, attestationCheck(ISO, e, now).status]);
		const by = (s: CheckStatus) => statuses.filter(([, x]) => x === s).map(([id]) => id).sort();
		expect(by("gap")).toEqual(["A.10.3", "A.2.4"]);
		expect(by("no_evidence")).toEqual(["A.10.4"]);
		expect(by("not_applicable")).toEqual(["A.7.3", "A.7.4", "A.7.5", "A.7.6"]);
		expect(by("met")).toHaveLength(31);
		for (const e of entries.filter((x: SoaEntry) => x.applicability === "not_applicable")) expect(e.justification.length).toBeGreaterThan(40);
		for (const e of entries.filter((x: SoaEntry) => x.applicability === "applicable")) {
			expect(e.owner).not.toBe("");
			expect(e.evidenceRef).toMatch(/^https:\/\/[a-z.-]+\.example\//);
		}
	});
});

// SHIELD: NIST AI RMF — every subcategory attested, kept apart from the ISO/IEC 42001 statement.
describe("demo NIST AI RMF statement", () => {
	const entries = c.nistSoa.map(toEntry);

	it("has one entry for each of the 72 subcategories, in this environment only", () => {
		expect(nistPack.controls).toHaveLength(72);
		expect(entries.map((e: SoaEntry) => e.controlId)).toEqual(nistPack.controls.map((ctl) => ctl.control_id));
		expect(c.nistSoa.every((r: any) => r.databaseConfigId === ids.databaseConfigId && r.framework === NIST)).toBe(true);
		expect(new Set([...c.soa, ...c.nistSoa].map((r: any) => r.id)).size).toBe(c.soa.length + c.nistSoa.length);
	});

	it("is attested today except one undecided, with two justified as not applicable", () => {
		const now = new Date(NOW);
		const by = (s: CheckStatus) => entries.filter((e: SoaEntry) => attestationCheck(NIST, e, now).status === s).map((e: SoaEntry) => e.controlId).sort();
		expect(by("no_evidence")).toEqual(["MEASURE-3.3"]);
		expect(by("not_applicable")).toEqual(["MANAGE-3.2", "MEASURE-2.2"]);
		expect(by("gap")).toEqual([]);
		expect(by("met")).toHaveLength(69);
	});
});

describe("demo control status history", () => {
	const frameworks = POLICY_PACKS.map((p) => p.framework);

	it("covers every control of every framework on each recorded day, with a few days not recorded", () => {
		const days = new Set(c.snapshots.map((s: any) => dayKey(s.day)));
		expect(days.size).toBe(HISTORY_DAYS - NOT_RECORDED_DAYS.length);
		const perDay = POLICY_PACKS.reduce((n, p) => n + p.controls.length, 0);
		expect(c.snapshots).toHaveLength(days.size * perDay);
		expect(Math.min(...c.snapshots.map((s: any) => daysAgoOf(s.day)))).toBe(1);
		expect(c.snapshots.every((s: any) => s.presenceWindowDays === 7 && s.breachWindowDays === 1)).toBe(true);
	});

	/**
	 * The evidence a day would have read to give the seeder's check statuses:
	 * the roll-ups see something go through on the days a breach check was a gap.
	 */
	function evidenceFor(daysAgo: number): ControlEvidence {
		const end = new Date(TODAY - daysAgo * DAY + DAY - 1);
		const gap = (check: string) => checkStatusOn(check, daysAgo) === "gap";
		const feed = (through: boolean) => ({ total: 4, blocked: 2, masked: 1, warned: 1, sentAnyway: through ? 1 : 0, notEnforceable: 0, allowed: 0 });
		const soa =
			daysAgo > SOA_COMPLETED_DAYS_AGO
				? {}
				: {
						[ISO]: Object.fromEntries(c.soa.map((r: any) => [r.controlId, toEntry(r)])),
						// SHIELD: NIST AI RMF statement.
						[NIST]: Object.fromEntries(c.nistSoa.map((r: any) => [r.controlId, toEntry(r)])),
					};
		return {
			now: end,
			window: { start: new Date(end.getTime() - DAY + 1), end },
			violations: { sensitive_data: feed(gap("data_protection.violations")), unapproved_model: feed(gap("models.unapproved_use")), ai_tool: feed(false), sequence: feed(false), prompt_injection: feed(gap("injection.detections")) },
			codingAgents: { sessions: 20, permissionsBypassed: gap("oversight.coding_agents") ? 2 : 0, captureReduced: 1, subagentFanout: 3 },
			gateway: { total: 30, denied: 2 },
			evaluations: { configured: true, auto: true, byType: [{ evaluation: "hallucination", runs: 12, flagged: 1 }] },
			soa,
		} as unknown as ControlEvidence;
	}

	const run = (daysAgo: number) => (id: EvidenceCheckId): CheckResult => ({
		id,
		title: id,
		status: checkStatusOn(id, daysAgo),
		reason: "",
		counts: {},
		period: { start: "", end: "" },
		sources: [],
		evidence: [],
	});

	it("is what the app's own evaluation and snapshot writer record for each day's checks", () => {
		const byDay = new Map<number, any[]>();
		for (const s of c.snapshots) {
			const d = daysAgoOf(s.day);
			const list = byDay.get(d) ?? [];
			list.push(s);
			byDay.set(d, list);
		}
		for (const [daysAgo, rows] of Array.from(byDay.entries())) {
			const evidence = evidenceFor(daysAgo);
			const expected = snapshotRows(POLICY_PACKS.map((p) => evaluateFramework(p, evidence, run(daysAgo))));
			const actual = rows.map(({ framework, controlId, status, checksMet, checksGap, checksNoEvidence, checksNotApplicable, reasons }) => ({ framework, controlId, status, checksMet, checksGap, checksNoEvidence, checksNotApplicable, reasons }));
			expect([daysAgo, actual]).toEqual([daysAgo, expected]);
		}
	});

	it("never records a control not applicable in the SoA as anything else once the SoA was completed", () => {
		const excluded = c.soa.filter((r: any) => r.applicability === "not_applicable").map((r: any) => r.controlId);
		const rows = c.snapshots.filter((s: any) => s.framework === ISO && excluded.includes(s.controlId) && daysAgoOf(s.day) <= SOA_COMPLETED_DAYS_AGO);
		expect(rows.length).toBeGreaterThan(0);
		expect(rows.every((s: any) => s.status === "not_applicable" && s.reasons.join() === "soa.not_applicable")).toBe(true);
	});

	it("shows mostly met with gap streaks that recover", () => {
		const iso = c.snapshots.filter((s: any) => s.framework === ISO && daysAgoOf(s.day) <= 30);
		const met = iso.filter((s: any) => s.status === "met").length;
		expect(met / iso.length).toBeGreaterThan(0.7);
		// The coding-agent bypass gap on A.9.2 ended and stayed closed; the only
		// gaps since are the roll-up and (SHIELD: AI account identity) the
		// personal AI accounts the account reader found, which a finding covers.
		const a92 = historyOf(ISO).get("A.9.2")!;
		expect(a92.some((d) => d.status === "gap")).toBe(true);
		expect(
			a92
				.filter((d) => daysAgoOf(new Date(`${d.day}T00:00:00Z`)) <= 30)
				.every((d) => d.status !== "gap" || d.reasons.includes("findings.rollup") || d.reasons.includes("accounts.company_only"))
		).toBe(true);
		expect(frameworks.length).toBe(CATALOG.length);
	});
});

describe("demo findings", () => {
	const findings = c.findings;
	const events = c.findingEvents;
	const iso = historyOf(ISO);
	const historyUntil = (controlIds: string[], from: string, to: string) => controlIds.map((id) => controlHistory(id, from, to, iso.get(id) ?? []));

	it("cover every source, every step of the workflow, an overdue one and an accepted risk", () => {
		expect(new Set(findings.map((f: any) => f.source))).toEqual(new Set(FINDING_SOURCES.filter((s) => s !== "external_audit" && s !== "security_case")));
		const statuses = new Set(findings.map((f: any) => f.status));
		for (const s of ["open", "contained", "root_cause_recorded", "action_planned", "action_done", "closed", "accepted"]) expect(statuses.has(s)).toBe(true);
		const views = findings.map((f: any) => toFindingView(f, new Date(NOW)));
		expect(views.filter((v: any) => v.overdue).map((v: any) => v.controlIds)).toEqual([["A.2.4"]]);
		const accepted = findings.find((f: any) => f.status === "accepted");
		expect(accepted.acceptanceApprover).not.toBe("");
		expect(findings.every((f: any) => isFindingId(f.id) && f.databaseConfigId === ids.databaseConfigId)).toBe(true);
		const riskIds = new Set(records.risks.map((r: any) => r.id));
		const linked = findings.filter((f: any) => f.riskId);
		expect(linked.length).toBeGreaterThanOrEqual(3);
		expect(linked.every((f: any) => riskIds.has(f.riskId))).toBe(true);
		// Never on a control the SoA says does not apply.
		const excluded = new Set(c.soa.filter((r: any) => r.applicability === "not_applicable").map((r: any) => r.controlId));
		expect(findings.every((f: any) => f.controlIds.every((id: string) => !excluded.has(id)))).toBe(true);
	});

	it("replay through the app's workflow to exactly what is stored, with effectiveness judged as the history allows", () => {
		let fromHistory = 0;
		let manual = 0;
		for (const f of findings) {
			const steps = events.filter((e: any) => e.findingId === f.id).sort((a: any, b: any) => a.createdAt - b.createdAt);
			expect(steps[0]).toEqual(expect.objectContaining({ action: "create", fromStatus: null, toStatus: "open" }));
			let state = { status: "open" as FindingStatus, owner: f.owner, controlIds: f.controlIds, actionDoneAt: null as Date | null, effectivenessReviewAt: null as Date | null };
			const stored: Record<string, unknown> = {};
			for (const e of steps.slice(1)) {
				const input: ActionInput = { action: e.action };
				const field = (name: string) => (f as any)[name];
				if (e.action === "contain") input.containment = field("containment");
				if (e.action === "record_root_cause") input.rootCause = field("rootCause");
				if (e.action === "plan_action") input.actionPlan = field("actionPlan");
				if (e.action === "complete_action") input.reviewDays = Math.round((f.effectivenessReviewAt.getTime() - Date.UTC(e.createdAt.getUTCFullYear(), e.createdAt.getUTCMonth(), e.createdAt.getUTCDate())) / DAY) - 1;
				if (e.action === "verify_effectiveness") {
					input.basis = e.basis;
					if (e.basis === "manual") {
						input.effective = true;
						input.reason = f.effectivenessReason;
					}
				}
				if (e.action === "accept") {
					input.justification = f.acceptanceJustification;
					input.approver = f.acceptanceApprover;
				}
				let effectiveness = null;
				if (e.action === "verify_effectiveness") {
					const period = { from: dayKey(new Date(state.actionDoneAt!.getTime() + DAY)), to: dayKey(new Date(state.effectivenessReviewAt!.getTime() - DAY)) };
					effectiveness = effectivenessCheck({ ...state, status: "action_done" }, historyUntil(f.controlIds, period.from, period.to), e.createdAt);
					// History settles it exactly when the seeder says it did; otherwise a reviewer judged it.
					expect([f.title, effectiveness.blocked === null]).toEqual([f.title, e.basis === "history"]);
					if (e.basis === "history") fromHistory += 1;
					else manual += 1;
				}
				const [refusal, step] = applyAction(state, input, e.createdAt, effectiveness);
				expect([f.title, e.action, refusal]).toEqual([f.title, e.action, null]);
				expect([f.title, e.fromStatus, e.toStatus]).toEqual([f.title, state.status, step!.to]);
				expect(e.changed).toEqual(step!.changed.filter((k) => k !== "status"));
				Object.assign(stored, step!.patch);
				state = { ...state, status: step!.to, actionDoneAt: (step!.patch.actionDoneAt as Date) ?? state.actionDoneAt, effectivenessReviewAt: (step!.patch.effectivenessReviewAt as Date) ?? state.effectivenessReviewAt };
			}
			expect([f.title, f.status]).toEqual([f.title, state.status]);
			for (const [key, value] of Object.entries(stored)) expect([f.title, key, (f as any)[key]]).toEqual([f.title, key, value]);
			if (f.actionDoneAt) expect(f.effectivenessReviewAt).toEqual(effectivenessReviewDate(f.actionDoneAt, Math.round((f.effectivenessReviewAt.getTime() - Date.UTC(f.actionDoneAt.getUTCFullYear(), f.actionDoneAt.getUTCMonth(), f.actionDoneAt.getUTCDate())) / DAY) - 1));
		}
		expect(fromHistory).toBeGreaterThanOrEqual(2);
		expect(manual).toBe(1);
	});

	it("leave the suggestions a person would act on: the overdue supplier review, and nothing a live finding covers", () => {
		const now = new Date(NOW);
		const range = suggestionRange(now);
		const history = isoPack.controls.map((ctl) => controlHistory(ctl.control_id, range.from, range.to, (iso.get(ctl.control_id) ?? []).filter((d) => d.day >= range.from && d.day <= range.to)));
		const covered = new Set<string>(findings.filter((f: any) => f.status !== "closed").flatMap((f: any) => f.controlIds.map((id: string) => `${f.framework}:${id}`)));
		const suggestions = buildSuggestions({ pack: isoPack, history, soa: c.soa.map(toEntry), covered, now });
		expect(suggestions.map((s) => [s.controlId, s.source])).toEqual([["A.10.3", "control_gap"]]);
	});
});

describe("demo internal audits", () => {
	const audits = c.audits;
	const conclusions = c.conclusions;

	it("one reported, one in progress, one planned, each moved by the app's workflow", () => {
		expect(audits.map((a: any) => a.status)).toEqual(["reported", "in_progress", "planned"]);
		expect(audits.every((a: any) => isRecordId(a.id) && a.framework === ISO)).toBe(true);
		for (const a of audits.filter((x: any) => x.status !== "planned")) {
			const inScope = controlsInScope(isoPack, a.controlIds).map((x) => x.controlId);
			const ownersInScope = c.soa.map((r: any) => ({ controlId: r.controlId, owner: r.owner }));
			const names = (text: string) => text.includes(a.leadAuditorName);
			expect(independenceConflicts(names, inScope, ownersInScope, c.findings)).toEqual([]);
			const start = applyAuditStep({ status: "planned", leadAuditorUserId: null, leadAuditorName: a.leadAuditorName, conflicts: [], overrideReason: "", inScope, concluded: new Map(), summary: "" }, "start", {}, a.startedAt, "u");
			expect(start[0]).toBeNull();
			if (a.status === "reported") {
				const concluded = new Map(conclusions.filter((x: any) => x.auditId === a.id).map((x: any) => [x.controlId, x.conclusion]));
				const report = applyAuditStep({ status: "in_progress", leadAuditorUserId: null, leadAuditorName: a.leadAuditorName, conflicts: [], overrideReason: "", inScope, concluded: concluded as any, summary: a.summary }, "report", {}, a.reportedAt, "u");
				expect(report[0]).toBeNull();
			}
		}
	});

	it("the reported audit concludes on every control: mostly conforms, one minor nonconformity with its finding, one observation", () => {
		const reported = audits[0];
		const mine = conclusions.filter((x: any) => x.auditId === reported.id);
		expect(mine.map((x: any) => x.controlId).sort()).toEqual(isoPack.controls.map((ctl) => ctl.control_id).sort());
		expect(mine.every((x: any) => (CONCLUSIONS as readonly string[]).includes(x.conclusion))).toBe(true);
		const nc = mine.filter((x: any) => x.conclusion === "minor_nc");
		expect(nc).toHaveLength(1);
		const finding = c.findings.find((f: any) => f.id === nc[0].findingId);
		expect(finding).toEqual(expect.objectContaining({ source: "internal_audit", sourceRecordId: reported.id, controlIds: [nc[0].controlId] }));
		expect(mine.filter((x: any) => x.conclusion === "observation")).toHaveLength(1);
		expect(mine.filter((x: any) => x.conclusion === "conforms").length).toBeGreaterThan(30);
		// Not audited: exactly the controls the SoA leaves out or has not decided.
		const left = c.soa.filter((r: any) => r.applicability !== "applicable").map((r: any) => r.controlId).sort();
		expect(mine.filter((x: any) => x.conclusion === "not_audited").map((x: any) => x.controlId).sort()).toEqual(left);
	});
});

describe("demo management reviews", () => {
	const [signed, draft] = c.reviews;

	it("one signed off with decisions in mixed states, and one draft for the current period", () => {
		expect([signed.status, draft.status]).toEqual(["signed_off", "draft"]);
		const held = applyReviewStep({ status: "draft", meetingDate: dayKey(signed.meetingDate), attendees: signed.attendeeUserIds.length + signed.externalAttendees.length }, "hold", signed.heldAt, "u");
		expect(held[0]).toBeNull();
		expect(applyReviewStep({ status: "held", meetingDate: dayKey(signed.meetingDate), attendees: 1 }, "sign_off", signed.signedOffAt, "u")[0]).toBeNull();
		const actions = c.reviewActions.filter((a: any) => a.reviewId === signed.id);
		expect(actions.every((a: any) => (ACTION_STATUSES as readonly string[]).includes(a.status) && (ACTION_CATEGORIES as readonly string[]).includes(a.category) && a.owner)).toBe(true);
		expect(new Set(actions.map((a: any) => a.status))).toEqual(new Set(ACTION_STATUSES));
		expect(actions.filter((a: any) => actionOverdue(a.status, dayKey(a.dueDate), new Date(NOW)))).toHaveLength(1);
		const linked = actions.find((a: any) => a.findingId);
		expect(c.findings.find((f: any) => f.id === linked.findingId)).toEqual(expect.objectContaining({ source: "management_review", sourceRecordId: signed.id }));
		expect(draft.periodFrom.getTime()).toBe(signed.periodTo.getTime() + DAY);
	});

	it("stores the input pack the app's builder makes from the platform's records at sign-off", () => {
		const sources = c.inputPackSources;
		expect(signed.inputPack).toEqual(buildInputPack(sources, signed.signedOffAt));
		expect(asInputPack(JSON.parse(JSON.stringify(signed.inputPack)))).not.toBeNull();
		// Its history is the stored snapshots, summarised as the history reader does.
		const iso = historyOf(ISO);
		const { from, to } = sources.historyRange;
		const fromApp = isoPack.controls.map((ctl) => ({ controlId: ctl.control_id, summary: controlHistory(ctl.control_id, from, to, (iso.get(ctl.control_id) ?? []).filter((d) => d.day >= from && d.day <= to)).summary }));
		expect(sources.history.find((h: any) => h.framework === ISO).controls).toEqual(fromApp);
		const pack = signed.inputPack;
		expect(pack.findings.opened).toBeGreaterThan(3);
		expect(pack.findings.effectiveness).toEqual({ fromHistory: 2, manualEffective: 1, notEffective: 0 });
		expect(pack.audits.reported).toBe(1);
		expect(pack.soa.applicabilityChanged).toBe(4);
		expect(pack.risks.treated).toBeGreaterThan(0);
	});

	it("schedules the next review inside the interval, so nothing is overdue", () => {
		const schedule = reviewSchedule({ reviewIntervalMonths: c.settings.reviewIntervalMonths, settingsCreatedAt: c.settings.createdAt, lastReviewDate: signed.meetingDate }, new Date(NOW));
		expect(schedule.reviewOverdue).toBe(false);
		expect(Date.parse(schedule.nextReviewDue!)).toBeGreaterThan(draft.meetingDate.getTime() - 30 * DAY);
	});
});

describe("demo ISO/IEC 42001 records", () => {
	it("are deterministic, keep their ids as days pass, and move with the clock", () => {
		const again = buildRecords(buildWorld("northwind"), ids, NOW).compliance;
		expect(JSON.stringify(again)).toEqual(JSON.stringify(c));
		const later = buildRecords(buildWorld("northwind"), ids, NOW + 3 * DAY).compliance;
		expect(later.findings.map((f: any) => f.id)).toEqual(c.findings.map((f: any) => f.id));
		expect(later.findings[0].createdAt.getTime() - c.findings[0].createdAt.getTime()).toBe(3 * DAY);
	});

	it("are scoped to the demo and name no real person or mailbox", () => {
		for (const list of [c.soa, c.snapshots, c.findings, c.findingEvents, c.audits, c.conclusions, c.reviews, c.reviewActions, c.evidencePackages]) {
			expect(list.every((r: any) => r.databaseConfigId === ids.databaseConfigId)).toBe(true);
		}
		const text = JSON.stringify(c);
		const emails = text.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) || [];
		expect(emails.every((e) => e.endsWith(".example"))).toBe(true);
		const urls = text.match(/https?:\/\/[^\s"#]+/g) || [];
		expect(urls.every((u) => new URL(u).hostname.endsWith(".example"))).toBe(true);
		const people = new Set(world.people.map((p: any) => p.displayName));
		for (const f of c.findings) expect(people.has(f.owner)).toBe(true);
		// SHIELD: steps name the demo's colleague accounts (colleagues.js), never a real person,
		// and a reviewer other than the recorder judges effectiveness.
		const { demoColleagues } = require("../../../scripts/demo/lib/colleagues");
		const colleagueIds = new Set(demoColleagues(world).map((x: any) => x.id));
		expect(c.findingEvents.every((e: any) => colleagueIds.has(e.actorUserId))).toBe(true);
		const verify = c.findingEvents.filter((e: any) => e.action === "verify_effectiveness");
		const contain = c.findingEvents.filter((e: any) => e.action === "contain");
		expect(verify.length).toBeGreaterThan(0);
		for (const v of verify) for (const k of contain) expect(v.actorUserId).not.toBe(k.actorUserId);
	});

	it("records one past evidence package, unsigned unless the deployment has a signing key", () => {
		expect(c.evidencePackages).toHaveLength(1);
		expect(c.evidencePackages[0]).toEqual(expect.objectContaining({ signed: false, signerKeyId: null, framework: ISO }));
		expect(c.evidencePackages[0].id).toMatch(/^evp_[0-9a-f]{32}$/);
		const signed = buildRecords(world, ids, NOW, { signerKeyId: "2026-10" }).compliance.evidencePackages[0];
		expect(signed).toEqual(expect.objectContaining({ signed: true, signerKeyId: "2026-10" }));
	});
});
