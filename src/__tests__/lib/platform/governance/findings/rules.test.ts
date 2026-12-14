/**
 * @jest-environment node
 *
 * SHIELD: findings — the pure rules: reading requests (malformed input,
 * unknown controls, due dates, filters), the effectiveness check over the
 * control history, suggestions and their dedupe, and the period summary and
 * CSV the evidence package carries.
 */
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import type { ControlHistory } from "@/lib/platform/governance/controls/history-model";
import type { SoaEntry } from "@/lib/platform/governance/controls/types";
import { parseFindingChange, parseFindingCreate, parseFindingFilters } from "@/lib/platform/governance/findings/input";
import { effectivenessCheck, historyRangeToRead } from "@/lib/platform/governance/findings/effectiveness";
import { buildSuggestions, currentGap } from "@/lib/platform/governance/findings/suggestions";
import { findingsCsv, findingsForPeriod, statusAt, type FindingWithEvents } from "@/lib/platform/governance/findings/period";
import { isFindingId } from "@/lib/platform/governance/findings/types";
import getMessage from "@/constants/messages";

const NOW = new Date("2026-10-10T12:00:00.000Z");
const ISO = POLICY_PACKS.find((p) => p.framework === "iso_42001")!;
const [C1, C2, C3] = ISO.controls.map((c) => c.control_id);

const history = (controlId: string, days: [string, "met" | "gap" | "no_evidence"][]): ControlHistory => ({
	controlId,
	summary: {} as never,
	days: days.map(([day, status]) => ({ day, status, checks: { met: 0, gap: 0, no_evidence: 0, not_applicable: 0 }, reasons: status === "gap" ? ["audit.active"] : [] })),
});

const range = (from: string, to: string) => {
	const out: string[] = [];
	for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) out.push(new Date(t).toISOString().slice(0, 10));
	return out;
};

describe("reading a new finding", () => {
	const valid = { title: "Agent approvals bypassed", dueDate: "2026-11-01", framework: "iso_42001", controlIds: [C1] };

	it("refuses a body that is not an object, and needs a title and a due date", () => {
		const m = getMessage();
		expect(parseFindingCreate(null, NOW)[0]).toBe(m.MALFORMED_INPUTS);
		expect(parseFindingCreate([valid], NOW)[0]).toBe(m.MALFORMED_INPUTS);
		expect(parseFindingCreate({ ...valid, title: "  " }, NOW)[0]).toBe(m.FINDING_TITLE_REQUIRED);
		expect(parseFindingCreate({ ...valid, dueDate: undefined }, NOW)[0]).toBeTruthy();
	});

	it("checks control ids against the framework's pack, never trusting them", () => {
		const m = getMessage();
		expect(parseFindingCreate({ ...valid, controlIds: ["A.99.9"] }, NOW)[0]).toBe(m.FINDING_INVALID_CONTROL);
		expect(parseFindingCreate({ ...valid, framework: "made_up" }, NOW)[0]).toBe(m.FINDING_INVALID_FRAMEWORK);
		expect(parseFindingCreate({ ...valid, controlIds: "A.5.2" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, controlIds: Array.from({ length: 21 }, () => C1) }, NOW)[0]).toBeTruthy();
		const [, ok] = parseFindingCreate({ ...valid, controlIds: [C1, C1, ` ${C2} `] }, NOW);
		expect(ok?.controlIds).toEqual([C1, C2]);
	});

	it("needs a control for a finding raised from a suggestion, and a well-formed suggestion key", () => {
		const m = getMessage();
		expect(parseFindingCreate({ ...valid, source: "control_gap", controlIds: [] }, NOW)[0]).toBe(m.FINDING_CONTROLS_REQUIRED);
		expect(parseFindingCreate({ ...valid, source: "made_up" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, suggestionKey: "control_gap:iso_42001:A.1;drop" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, source: "control_gap", suggestionKey: `control_gap:iso_42001:${C1}` }, NOW)[1]?.suggestionKey).toBe(`control_gap:iso_42001:${C1}`);
	});

	it("bounds due dates and free text, and strips control characters", () => {
		expect(parseFindingCreate({ ...valid, dueDate: "2026-10-08" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, dueDate: "2026-02-30" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, dueDate: "2031-01-01" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, title: "x".repeat(161) }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, riskId: "not a risk id!" }, NOW)[0]).toBeTruthy();
		expect(parseFindingCreate({ ...valid, title: "Bad\u0000 title\u0007" }, NOW)[1]?.title).toBe("Bad title");
	});

	it("reads changes: details, or a step with only what it records", () => {
		const m = getMessage();
		expect(parseFindingChange("nope", NOW)[0]).toBe(m.MALFORMED_INPUTS);
		expect(parseFindingChange({ action: "delete" }, NOW)[0]).toBe(m.FINDING_INVALID_ACTION);
		expect(parseFindingChange({}, NOW)[0]).toBe(m.FINDING_NOTHING_TO_CHANGE);
		expect(parseFindingChange({ severity: "catastrophic" }, NOW)[0]).toBeTruthy();
		expect(parseFindingChange({ action: "complete_action", reviewDays: 3 }, NOW)[0]).toBeTruthy();
		expect(parseFindingChange({ action: "complete_action", reviewDays: 400 }, NOW)[0]).toBeTruthy();
		expect(parseFindingChange({ action: "verify_effectiveness", basis: "vibes" }, NOW)[0]).toBeTruthy();
		expect(parseFindingChange({ action: "verify_effectiveness", basis: "manual", effective: "yes" }, NOW)[0]).toBeTruthy();
		expect(parseFindingChange({ action: "contain", containment: "Paused", rootCause: "ignored" }, NOW)[1]).toEqual({ action: "contain", containment: "Paused" });
		expect(parseFindingChange({ owner: "Platform team", dueDate: "2026-12-01" }, NOW)[1]).toEqual({ action: "update", patch: { owner: "Platform team", dueDate: "2026-12-01" } });
	});

	it("refuses filters it does not know, and finding ids that are not cuids", () => {
		expect(parseFindingFilters(new URLSearchParams("status=done"))[0]).toBeTruthy();
		expect(parseFindingFilters(new URLSearchParams("severity=huge"))[0]).toBeTruthy();
		expect(parseFindingFilters(new URLSearchParams("framework=x"))[0]).toBeTruthy();
		expect(parseFindingFilters(new URLSearchParams("control=A.1'%20or%201=1"))[0]).toBeTruthy();
		expect(parseFindingFilters(new URLSearchParams("status=open&overdue=1&control=A.6.2.7"))[1]).toEqual(expect.objectContaining({ status: "open", overdue: true, control: "A.6.2.7" }));
		expect(isFindingId("clx0abc123def456ghi789jkl")).toBe(true);
		for (const bad of ["suggestions", "../x", "CLX0ABC123DEF456GHI789JKL", "a".repeat(41), "", 42]) expect(isFindingId(bad)).toBe(false);
	});
});

describe("the effectiveness check", () => {
	const done = { status: "action_done" as const, controlIds: [C1, C2], actionDoneAt: new Date("2026-09-05T15:00:00Z"), effectivenessReviewAt: new Date("2026-10-06T00:00:00Z") };
	const period = range("2026-09-06", "2026-10-05");

	it("judges the days from the one after the action to the one before the review", () => {
		const check = effectivenessCheck(done, [history(C1, period.map((d) => [d, "met"])), history(C2, period.map((d) => [d, "met"]))], NOW);
		expect(check).toEqual(expect.objectContaining({ from: "2026-09-06", to: "2026-10-05", due: true, met: true, blocked: null }));
		expect(check.controls[0]).toEqual({ controlId: C1, days: 30, met: 30, gap: 0, notRecorded: 0, other: 0 });
		expect(historyRangeToRead(done, NOW)).toEqual({ from: "2026-09-06", to: "2026-10-05" });
	});

	it("is not met when a linked control had a gap or a day not recorded", () => {
		const gap = effectivenessCheck(done, [history(C1, period.map((d, i) => [d, i === 10 ? "gap" : "met"])), history(C2, period.map((d) => [d, "met"]))], NOW);
		expect(gap).toEqual(expect.objectContaining({ met: false, blocked: "not_met" }));
		expect(gap.controls[0].gap).toBe(1);
		const missing = effectivenessCheck(done, [history(C1, period.slice(1).map((d) => [d, "met"])), history(C2, period.map((d) => [d, "met"]))], NOW);
		expect(missing.blocked).toBe("not_met");
		expect(missing.controls[0].notRecorded).toBe(1);
	});

	it("waits for the review date, counting only days that have ended", () => {
		const early = new Date("2026-09-20T12:00:00Z");
		const check = effectivenessCheck(done, [history(C1, period.map((d) => [d, "met"])), history(C2, period.map((d) => [d, "met"]))], early);
		expect(check).toEqual(expect.objectContaining({ due: false, met: false, blocked: "not_due" }));
		expect(check.controls[0].days).toBe(14);
		expect(historyRangeToRead(done, early)).toEqual({ from: "2026-09-06", to: "2026-09-19" });
	});

	it("cannot be settled from the history without linked controls, or before the action is done", () => {
		expect(effectivenessCheck({ ...done, controlIds: [] }, [], NOW).blocked).toBe("no_controls");
		expect(effectivenessCheck({ ...done, status: "action_planned" }, [], NOW).blocked).toBe("not_done");
		expect(historyRangeToRead({ ...done, controlIds: [] }, NOW)).toBeNull();
	});
});

describe("suggestions", () => {
	const recent = range("2026-10-01", "2026-10-09");
	const soa = (controlId: string, patch: Partial<SoaEntry> = {}): SoaEntry => ({
		framework: "iso_42001",
		controlId,
		applicability: "applicable",
		justification: "",
		owner: "Owner",
		evidenceRef: "https://wiki.example.com",
		reviewCadenceDays: 365,
		lastReviewedAt: "2025-09-01T00:00:00.000Z",
		reviewedBy: "",
		reviewDueAt: "2026-09-01T00:00:00.000Z",
		updatedAt: null,
		...patch,
	});

	it("suggests a control whose latest recorded day is a gap, from the first day of that gap", () => {
		const h = history(C1, recent.map((d) => [d, d >= "2026-10-05" ? "gap" : "met"]));
		expect(currentGap(h, NOW)).toEqual({ since: "2026-10-05", reasons: ["audit.active"] });
		const [s] = buildSuggestions({ pack: ISO, history: [h], soa: [], covered: new Set(), now: NOW });
		expect(s).toEqual(expect.objectContaining({ key: `control_gap:iso_42001:${C1}`, source: "control_gap", controlId: C1, since: "2026-10-05" }));
		expect(s.prefill).toEqual(
			expect.objectContaining({ source: "control_gap", framework: "iso_42001", controlIds: [C1], severity: "medium", dueDate: "2026-11-09", suggestionKey: s.key })
		);
		expect(s.prefill.title).toContain(C1);
	});

	it("does not suggest a control that is met now, or whose last gap is stale", () => {
		expect(currentGap(history(C1, recent.map((d) => [d, d === "2026-10-09" ? "met" : "gap"])), NOW)).toBeNull();
		expect(currentGap(history(C1, [["2026-09-20", "gap"]]), NOW)).toBeNull();
		expect(currentGap(undefined, NOW)).toBeNull();
	});

	it("suggests an applicable control whose attested review is overdue, and nothing for one that is not", () => {
		const out = buildSuggestions({ pack: ISO, history: [], soa: [soa(C1), soa(C2, { reviewDueAt: "2027-01-01T00:00:00.000Z" }), soa(C3, { applicability: "not_applicable" })], covered: new Set(), now: NOW });
		expect(out.map((s) => [s.controlId, s.source, s.since])).toEqual([[C1, "attestation_overdue", "2026-09-01"]]);
		expect(out[0].prefill.severity).toBe("low");
	});

	it("makes one suggestion per control, a gap first", () => {
		const out = buildSuggestions({ pack: ISO, history: [history(C1, [["2026-10-09", "gap"]])], soa: [soa(C1)], covered: new Set(), now: NOW });
		expect(out.map((s) => s.source)).toEqual(["control_gap"]);
	});

	it("suggests nothing for a control a finding that is not closed covers", () => {
		const out = buildSuggestions({ pack: ISO, history: [history(C1, [["2026-10-09", "gap"]])], soa: [soa(C2)], covered: new Set([`iso_42001:${C1}`, `iso_42001:${C2}`]), now: NOW });
		expect(out).toEqual([]);
	});
});

describe("findings over a period", () => {
	const finding = (id: string, created: string, events: [string, string][], patch: Partial<FindingWithEvents> = {}): FindingWithEvents =>
		({
			id,
			source: "manual",
			framework: "iso_42001",
			controlIds: [C1],
			riskId: null,
			title: `Finding ${id}`,
			description: "",
			severity: "high",
			owner: "Team",
			dueDate: "2026-08-15",
			status: events[events.length - 1][1],
			containment: "",
			rootCause: "",
			actionPlan: "",
			actionDoneAt: null,
			effectivenessReviewAt: null,
			effectivenessBasis: null,
			effectivenessReason: "",
			acceptanceJustification: "",
			acceptanceApprover: "",
			suggestionKey: null,
			createdByUserId: "u1",
			createdAt: created,
			updatedAt: created,
			closedAt: null,
			overdue: false,
			reviewDue: false,
			events: events.map(([at, toStatus], i) => ({ id: `${id}e${i}`, action: i ? "contain" : "create", fromStatus: null, toStatus, changed: [], basis: null, actorUserId: "u1", at })),
			...patch,
		}) as FindingWithEvents;

	it("reads each finding's status at a moment from its steps", () => {
		const f = finding("a", "2026-07-01T10:00:00.000Z", [["2026-07-01T10:00:00.000Z", "open"], ["2026-09-15T10:00:00.000Z", "closed"]]);
		expect(statusAt(f, Date.parse("2026-07-01T00:00:00Z"))).toBeNull();
		expect(statusAt(f, Date.parse("2026-08-01T00:00:00Z"))).toBe("open");
		expect(statusAt(f, Date.parse("2026-10-01T00:00:00Z"))).toBe("closed");
	});

	it("counts opened, closed, open, overdue and accepted as at the end of the period", () => {
		const rows = [
			finding("before", "2026-06-01T00:00:00.000Z", [["2026-06-01T00:00:00.000Z", "open"], ["2026-06-20T00:00:00.000Z", "closed"]]),
			finding("closedIn", "2026-06-15T00:00:00.000Z", [["2026-06-15T00:00:00.000Z", "open"], ["2026-08-10T00:00:00.000Z", "closed"]], { closedAt: "2026-08-10T00:00:00.000Z" }),
			finding("overdue", "2026-07-05T00:00:00.000Z", [["2026-07-05T00:00:00.000Z", "open"], ["2026-07-06T00:00:00.000Z", "contained"]]),
			finding("accepted", "2026-07-10T00:00:00.000Z", [["2026-07-10T00:00:00.000Z", "open"], ["2026-07-11T00:00:00.000Z", "accepted"]]),
			finding("closedLater", "2026-08-20T00:00:00.000Z", [["2026-08-20T00:00:00.000Z", "open"], ["2026-10-02T00:00:00.000Z", "closed"]], { dueDate: "2026-12-01" }),
			finding("after", "2026-10-05T00:00:00.000Z", [["2026-10-05T00:00:00.000Z", "open"]]),
		];
		const p = findingsForPeriod(rows, "2026-07-01", "2026-09-30");
		expect(p.summary).toEqual({ opened: 3, closed: 1, openAtEnd: 2, acceptedAtEnd: 1, overdueAtEnd: 1 });
		expect(p.findings.map((f) => [f.id, f.statusAtEnd])).toEqual([
			["closedIn", "closed"],
			["overdue", "contained"],
			["accepted", "accepted"],
			["closedLater", "open"],
		]);
		// Steps after the period are not part of it.
		expect(p.findings.find((f) => f.id === "closedLater")!.events.map((e) => e.toStatus)).toEqual(["open"]);
	});

	it("writes a CSV that defuses formulas people typed", () => {
		const p = findingsForPeriod([finding("x", "2026-07-02T00:00:00.000Z", [["2026-07-02T00:00:00.000Z", "open"]], { title: "=HYPERLINK(\"http://evil\")", owner: "+Team, ops" })], "2026-07-01", "2026-09-30");
		const csv = findingsCsv(p);
		expect(csv.startsWith("﻿finding_id,")).toBe(true);
		expect(csv).toContain(`"'=HYPERLINK(""http://evil"")"`);
		expect(csv).toContain(`"'+Team, ops"`);
		expect(csv).not.toMatch(/,=HYPERLINK/);
	});
});
