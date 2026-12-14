/**
 * @jest-environment node
 *
 * SHIELD: internal audits and management reviews — the pure rules: each
 * workflow's legal and illegal steps, what a step needs, the lead auditor's
 * independence (a warning that a recorded reason overrides), when a finding
 * can be raised, what a request may carry, the audit programme and when the
 * next review falls due.
 */
import {
	AUDIT_TRANSITIONS,
	applyAuditStep,
	canRaiseFinding,
	controlsInScope,
	independenceConflicts,
	independenceRefusal,
	nextAuditSteps,
	severityFor,
	type AuditStepState,
} from "@/lib/platform/governance/management-system/audit-workflow";
import { actionOverdue, actionStatusPatch, applyReviewStep, canRaiseActionFinding, nextReviewSteps, reviewEditable } from "@/lib/platform/governance/management-system/review-workflow";
import {
	parseAuditChange,
	parseAuditCreate,
	parseProgrammeFramework,
	parseReviewChange,
	parseReviewCreate,
	parseSettingsChange,
	periodError,
} from "@/lib/platform/governance/management-system/input";
import { buildProgramme, nextReviewDue, reviewSchedule } from "@/lib/platform/governance/management-system/schedule";
import { MS_LIMITS, addMonths, isRecordId } from "@/lib/platform/governance/management-system/types";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const ISO = POLICY_PACKS.find((p) => p.framework === "iso_42001")!;
const [C1, C2, C3] = ISO.controls.map((c) => c.control_id);

const state = (patch: Partial<AuditStepState> = {}): AuditStepState => ({
	status: "planned",
	leadAuditorUserId: "user_lead",
	leadAuditorName: "",
	conflicts: [],
	overrideReason: "",
	inScope: [C1, C2],
	concluded: new Map(),
	summary: "",
	...patch,
});

describe("the internal audit workflow", () => {
	it("moves planned → in progress → reported, and refuses every other step with 409", () => {
		expect(AUDIT_TRANSITIONS).toEqual({ start: { from: "planned", to: "in_progress" }, report: { from: "in_progress", to: "reported" } });
		expect(nextAuditSteps("planned")).toEqual(["start"]);
		expect(nextAuditSteps("in_progress")).toEqual(["report"]);
		expect(nextAuditSteps("reported")).toEqual([]);
		expect(applyAuditStep(state({ status: "planned" }), "report", {}, NOW, "u")[0]?.status).toBe(409);
		expect(applyAuditStep(state({ status: "reported" }), "start", {}, NOW, "u")[0]?.status).toBe(409);
		expect(applyAuditStep(state({ status: "in_progress" }), "start", {}, NOW, "u")[0]?.status).toBe(409);
	});

	it("starts only with a lead auditor, and records who and when", () => {
		expect(applyAuditStep(state({ leadAuditorUserId: null }), "start", {}, NOW, "u")[0]?.status).toBe(400);
		const [, patch] = applyAuditStep(state({ leadAuditorUserId: null, leadAuditorName: "Ext Auditor Ltd" }), "start", {}, NOW, "user_a");
		expect(patch).toEqual(expect.objectContaining({ status: "in_progress", startedAt: NOW, startedByUserId: "user_a" }));
	});

	it("reports only once every control in scope has a conclusion and the results are written up", () => {
		const progress = state({ status: "in_progress" });
		expect(applyAuditStep(progress, "report", { summary: "All good" }, NOW, "u")[0]?.status).toBe(409);
		const concluded = new Map([
			[C1, "conforms" as const],
			[C2, "not_audited" as const],
		]);
		expect(applyAuditStep({ ...progress, concluded }, "report", {}, NOW, "u")[0]?.status).toBe(400);
		const [refusal, patch] = applyAuditStep({ ...progress, concluded }, "report", { summary: "  One control not reached.  " }, NOW, "user_b");
		expect(refusal).toBeNull();
		expect(patch).toEqual({ status: "reported", reportedAt: NOW, reportedByUserId: "user_b", summary: "One control not reached." });
	});

	it("warns when the lead auditor owns something in scope, and goes ahead only with a long enough reason", () => {
		const names = (text: string) => /ana lima/i.test(text);
		const conflicts = independenceConflicts(
			names,
			[C1, C2],
			[
				{ controlId: C1, owner: "Ana Lima" },
				{ controlId: C2, owner: "Platform team" },
				{ controlId: C3, owner: "Ana Lima" },
			],
			[
				{ id: "f1", owner: "Ana Lima", controlIds: [C2] },
				{ id: "f2", owner: "Ana Lima", controlIds: [C3] },
				{ id: "f3", owner: "Someone", controlIds: [C1] },
			]
		);
		// The control outside scope and the finding about it do not count.
		expect(conflicts).toEqual([`control:${C1}`, "finding:f1"]);
		expect(independenceRefusal(conflicts, "")).toEqual(expect.objectContaining({ status: 409, conflicts }));
		expect(independenceRefusal(conflicts, "too short")).not.toBeNull();
		expect(independenceRefusal(conflicts, "Only qualified auditor; reviewed by the CISO")).toBeNull();
		expect(independenceRefusal([], "")).toBeNull();

		expect(applyAuditStep(state({ conflicts }), "start", {}, NOW, "u")[0]).toEqual(expect.objectContaining({ status: 409, conflicts }));
		const [, patch] = applyAuditStep(state({ conflicts }), "start", { overrideReason: "Only qualified auditor; reviewed by the CISO" }, NOW, "u");
		expect(patch).toEqual(expect.objectContaining({ status: "in_progress", independenceConflicts: conflicts, independenceOverrideReason: "Only qualified auditor; reviewed by the CISO" }));
	});

	it("raises a finding from a nonconformity once, while the audit is in progress or reported", () => {
		expect(canRaiseFinding("in_progress", { conclusion: "major_nc", findingId: null })).toBe(true);
		expect(canRaiseFinding("reported", { conclusion: "minor_nc", findingId: null })).toBe(true);
		expect(canRaiseFinding("reported", { conclusion: "minor_nc", findingId: "cfinding000000000000001" })).toBe(false);
		expect(canRaiseFinding("reported", { conclusion: "observation", findingId: null })).toBe(false);
		expect(canRaiseFinding("planned", { conclusion: "major_nc", findingId: null })).toBe(false);
		expect(canRaiseFinding("reported", undefined)).toBe(false);
		expect(severityFor("major_nc")).toBe("high");
		expect(severityFor("minor_nc")).toBe("medium");
	});

	it("scopes to the listed controls, or every control of the framework", () => {
		expect(controlsInScope(ISO, []).length).toBe(ISO.controls.length);
		expect(controlsInScope(ISO, [C2, C1]).map((c) => c.controlId)).toEqual([C1, C2]);
		expect(controlsInScope(null, [C1])).toEqual([]);
	});
});

describe("the management review workflow", () => {
	it("moves draft → held → signed off, and refuses every other step with 409", () => {
		expect(nextReviewSteps("draft")).toEqual(["hold"]);
		expect(nextReviewSteps("held")).toEqual(["sign_off"]);
		expect(nextReviewSteps("signed_off")).toEqual([]);
		const base = { meetingDate: "2026-10-01", attendees: 2 };
		expect(applyReviewStep({ ...base, status: "draft" }, "sign_off", NOW, "u")[0]?.status).toBe(409);
		expect(applyReviewStep({ ...base, status: "signed_off" }, "hold", NOW, "u")[0]?.status).toBe(409);
		expect(applyReviewStep({ ...base, status: "signed_off" }, "sign_off", NOW, "u")[0]?.status).toBe(409);
		expect(applyReviewStep({ ...base, status: "draft" }, "hold", NOW, "user_a")[1]).toEqual({ status: "held", heldAt: NOW, heldByUserId: "user_a" });
		expect(applyReviewStep({ ...base, status: "held" }, "sign_off", NOW, "user_b")[1]).toEqual({ status: "signed_off", signedOffAt: NOW, signedOffByUserId: "user_b" });
	});

	it("is held only once its meeting day has come and someone attended", () => {
		expect(applyReviewStep({ status: "draft", meetingDate: "2026-10-11", attendees: 2 }, "hold", NOW, "u")[0]?.status).toBe(409);
		expect(applyReviewStep({ status: "draft", meetingDate: "2026-10-10", attendees: 0 }, "hold", NOW, "u")[0]?.status).toBe(400);
		expect(applyReviewStep({ status: "draft", meetingDate: "2026-10-10", attendees: 1 }, "hold", NOW, "u")[0]).toBeNull();
	});

	it("does not change once signed off, except its actions' progress", () => {
		expect(reviewEditable("draft")).toBe(true);
		expect(reviewEditable("held")).toBe(true);
		expect(reviewEditable("signed_off")).toBe(false);
		expect(actionStatusPatch("done", NOW)).toEqual({ status: "done", completedAt: NOW });
		expect(actionStatusPatch("in_progress", NOW)).toEqual({ status: "in_progress", completedAt: null });
		expect(actionOverdue("open", "2026-10-09", NOW)).toBe(true);
		expect(actionOverdue("open", "2026-10-10", NOW)).toBe(false);
		expect(actionOverdue("done", "2026-01-01", NOW)).toBe(false);
		expect(canRaiseActionFinding({ status: "open", findingId: null })).toBe(true);
		expect(canRaiseActionFinding({ status: "cancelled", findingId: null })).toBe(false);
		expect(canRaiseActionFinding({ status: "open", findingId: "cfinding000000000000001" })).toBe(false);
	});
});

describe("reading requests", () => {
	const plan = { title: "Q4 audit", framework: "iso_42001", plannedDate: "2026-11-01" };

	it("reads a planned audit, refusing what is not a plan", () => {
		expect(parseAuditCreate(plan, NOW)).toEqual([null, expect.objectContaining({ title: "Q4 audit", controlIds: [], leadAuditorUserId: null, overrideReason: "" })]);
		expect(parseAuditCreate([], NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, title: "" }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, framework: "bogus" }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, controlIds: ["A.99.99"] }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, controlIds: "A.2.2" }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, plannedDate: "2026-02-30" }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, plannedDate: "2031-01-01" }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, leadAuditorUserId: "../x" }, NOW)[0]).toBeTruthy();
		expect(parseAuditCreate({ ...plan, scope: "x".repeat(MS_LIMITS.scope + 1) }, NOW)[0]).toBeTruthy();
		// Control characters are dropped.
		expect(parseAuditCreate({ ...plan, title: "Q4\u0000 audit" }, NOW)[1]?.title).toBe("Q4 audit");
	});

	it("reads each audit change, and nothing it does not know", () => {
		expect(parseAuditChange({ action: "start" })).toEqual([null, { action: "start" }]);
		expect(parseAuditChange({ action: "conclude", conclusions: [{ controlId: C1, conclusion: "major_nc", note: "No approver" }] })[1]).toEqual({
			action: "conclude",
			conclusions: [{ controlId: C1, conclusion: "major_nc", note: "No approver" }],
		});
		expect(parseAuditChange({ action: "conclude", conclusions: [{ controlId: C1, conclusion: "bad" }] })[0]).toBeTruthy();
		expect(parseAuditChange({ action: "conclude", conclusions: [{ controlId: "../x", conclusion: "conforms" }] })[0]).toBeTruthy();
		expect(parseAuditChange({ action: "raise_finding", controlId: C1, severity: "nope" })[0]).toBeTruthy();
		expect(parseAuditChange({ action: "raise_finding", controlId: C1, dueDate: "2020-01-01" }, NOW)[0]).toBeTruthy();
		expect(parseAuditChange({ action: "delete" })[0]).toBeTruthy();
		expect(parseAuditChange({ action: "update" })[0]).toBeTruthy();
		expect(parseAuditChange("x")[0]).toBeTruthy();
	});

	it("reads a review: a period of at most 366 days, user ids and a few short external names", () => {
		const review = { title: "2026 review", periodFrom: "2025-10-01", periodTo: "2026-09-30", meetingDate: "2026-10-05" };
		expect(parseReviewCreate(review, NOW)[0]).toBeNull();
		expect(parseReviewCreate({ ...review, periodFrom: "2026-10-01", periodTo: "2026-09-30" }, NOW)[0]).toBeTruthy();
		expect(parseReviewCreate({ ...review, periodFrom: "2025-09-01" }, NOW)[0]).toBeTruthy();
		expect(periodError("2025-10-01", "2026-09-30")).toBeNull();
		expect(parseReviewCreate({ ...review, attendeeUserIds: ["ok-id", "bad id"] }, NOW)[0]).toBeTruthy();
		expect(parseReviewCreate({ ...review, attendeeUserIds: Array.from({ length: MS_LIMITS.attendees + 1 }, (_, i) => `u${i}`) }, NOW)[0]).toBeTruthy();
		expect(parseReviewCreate({ ...review, externalAttendees: Array.from({ length: MS_LIMITS.externalAttendees + 1 }, (_, i) => `Name ${i}`) }, NOW)[0]).toBeTruthy();
		expect(parseReviewCreate({ ...review, externalAttendees: ["x".repeat(MS_LIMITS.externalName + 1)] }, NOW)[0]).toBeTruthy();
		expect(parseReviewCreate({ ...review, externalAttendees: [" Board chair ", "Board chair"] }, NOW)[1]?.externalAttendees).toEqual(["Board chair"]);
	});

	it("reads review changes, with each free-text section capped", () => {
		expect(parseReviewChange({ action: "hold" })).toEqual([null, { action: "hold" }]);
		expect(parseReviewChange({ issuesChanges: "x".repeat(MS_LIMITS.reviewText + 1) })[0]).toBeTruthy();
		expect(parseReviewChange({ issuesChanges: "New AI Act guidance" })[1]).toEqual({ action: "update", patch: { issuesChanges: "New AI Act guidance" } });
		expect(parseReviewChange({ action: "add_action", description: "Fund a second auditor", owner: "CFO", dueDate: "2026-12-31" }, NOW)[1]).toEqual({
			action: "add_action",
			item: { category: "improvement", description: "Fund a second auditor", owner: "CFO", dueDate: "2026-12-31" },
		});
		expect(parseReviewChange({ action: "add_action", description: "x", dueDate: "2026-12-31" }, NOW)[0]).toBeTruthy();
		expect(parseReviewChange({ action: "update_action", actionId: "bad", status: "done" })[0]).toBeTruthy();
		expect(parseReviewChange({ action: "update_action", actionId: "caction000000000000000001", status: "finished" })[0]).toBeTruthy();
		expect(parseReviewChange({ action: "raise_finding", actionId: "caction000000000000000001" })[0]).toBeNull();
		expect(parseReviewChange({ action: "publish" })[0]).toBeTruthy();
	});

	it("reads the settings: whole months from 1 to 36", () => {
		expect(parseSettingsChange({ reviewIntervalMonths: 6 })).toEqual([null, { reviewIntervalMonths: 6 }]);
		for (const bad of [0, 37, 1.5, "12", null]) expect(parseSettingsChange({ reviewIntervalMonths: bad })[0]).toBeTruthy();
		expect(parseSettingsChange({})[0]).toBeTruthy();
		expect(parseProgrammeFramework(new URLSearchParams(""))).toEqual([null, "iso_42001"]);
		expect(parseProgrammeFramework(new URLSearchParams("framework=bogus"))[0]).toBeTruthy();
	});

	it("takes only cuid-shaped record ids", () => {
		expect(isRecordId("clx0abc123def456ghi789jkl")).toBe(true);
		for (const bad of ["../x", "ABCDEFGHIJKLMNOPQRSTUV", "short", "settings"]) expect(isRecordId(bad)).toBe(false);
	});
});

describe("when things fall due", () => {
	it("builds the program: audits per year, each control's last audit, and those not audited within the frequency", () => {
		const audits = [
			{ framework: "iso_42001", plannedDate: "2025-03-01", status: "reported" as const, reportedAt: "2025-03-10T00:00:00.000Z", conclusions: [{ controlId: C1, conclusion: "conforms" as const }, { controlId: C2, conclusion: "major_nc" as const }] },
			{ framework: "iso_42001", plannedDate: "2026-06-01", status: "reported" as const, reportedAt: "2026-06-10T00:00:00.000Z", conclusions: [{ controlId: C1, conclusion: "minor_nc" as const }, { controlId: C3, conclusion: "not_audited" as const }] },
			{ framework: "iso_42001", plannedDate: "2026-12-01", status: "planned" as const, reportedAt: null, conclusions: [] },
		];
		const p = buildProgramme(ISO, audits, 12, NOW);
		expect(p.years).toEqual([
			{ year: 2025, planned: 1, reported: 1 },
			{ year: 2026, planned: 2, reported: 1 },
		]);
		const byId = new Map(p.controls.map((c) => [c.controlId, c]));
		expect(byId.get(C1)).toEqual(expect.objectContaining({ lastAudited: "2026-06-10T00:00:00.000Z", lastConclusion: "minor_nc", due: false }));
		// Audited 19 months ago: due.
		expect(byId.get(C2)).toEqual(expect.objectContaining({ lastConclusion: "major_nc", due: true }));
		// "Not audited" is not an audit.
		expect(byId.get(C3)).toEqual(expect.objectContaining({ lastAudited: null, due: true }));
		expect(p.due).toBe(ISO.controls.length - 1);
		expect(buildProgramme(ISO, audits, 24, NOW).controls.find((c) => c.controlId === C2)?.due).toBe(false);
	});

	it("never counts a control the Statement of Applicability excludes as due", () => {
		const p = buildProgramme(ISO, [], 12, NOW, new Set([C3]));
		expect(p.controls.find((c) => c.controlId === C3)).toEqual(expect.objectContaining({ due: false, notApplicable: true }));
		expect(p.controls.find((c) => c.controlId === C1)).toEqual(expect.objectContaining({ due: true, notApplicable: false }));
		expect(p.due).toBe(ISO.controls.length - 1);
	});

	it("falls due the interval after the last review held, or after the settings were saved, and is overdue once that day ends", () => {
		expect(nextReviewDue({ reviewIntervalMonths: 12, settingsCreatedAt: null, lastReviewDate: null })).toBeNull();
		expect(nextReviewDue({ reviewIntervalMonths: 12, settingsCreatedAt: null, lastReviewDate: new Date("2025-10-09T00:00:00Z") })?.toISOString().slice(0, 10)).toBe("2026-10-09");
		expect(nextReviewDue({ reviewIntervalMonths: 6, settingsCreatedAt: new Date("2026-03-31T15:00:00Z"), lastReviewDate: null })?.toISOString().slice(0, 10)).toBe("2026-09-30");
		expect(reviewSchedule({ reviewIntervalMonths: 12, settingsCreatedAt: null, lastReviewDate: new Date("2025-10-09T00:00:00Z") }, NOW).reviewOverdue).toBe(true);
		expect(reviewSchedule({ reviewIntervalMonths: 12, settingsCreatedAt: null, lastReviewDate: new Date("2025-10-10T00:00:00Z") }, NOW).reviewOverdue).toBe(false);
		expect(addMonths(new Date("2026-01-31T00:00:00Z"), 1).toISOString().slice(0, 10)).toBe("2026-02-28");
	});
});
