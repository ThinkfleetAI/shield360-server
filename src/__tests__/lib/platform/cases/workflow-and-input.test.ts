/**
 * @jest-environment node
 *
 * SHIELD: security cases — the status workflow, SLA, queue order and tuning
 * statistics, and how requests are read: every step's rules, malformed and
 * oversized input refused, evidence never carrying content, review items never
 * linked by a request.
 */
import { applyCaseAction, caseRiskScore, nextCaseActions, severityFromLevel, slaDueAt, sortQueue, tuningStats, type TuningInput } from "@/lib/platform/cases/workflow";
import { parseCaseChange, parseCaseCreate, parseCaseFilters, parseEvidenceList, parseReviewDecision, parseRevealTarget, parseSamplingPolicy } from "@/lib/platform/cases/input";
import { CASE_LIMITS, type QueueEntry } from "@/lib/platform/cases/types";

const NOW = new Date("2026-10-14T12:00:00Z");

describe("workflow", () => {
	it("offers the next steps for each status", () => {
		expect(nextCaseActions("new")).toEqual(["start", "escalate", "resolve", "dismiss"]);
		expect(nextCaseActions("investigating")).toEqual(["escalate", "resolve", "dismiss"]);
		expect(nextCaseActions("escalated")).toEqual(["resolve", "dismiss"]);
		expect(nextCaseActions("resolved")).toEqual(["reopen"]);
		expect(nextCaseActions("dismissed")).toEqual(["reopen"]);
	});

	it("refuses an illegal step with 409", () => {
		const [refusal] = applyCaseAction("resolved", { action: "start" }, NOW);
		expect(refusal?.status).toBe(409);
	});

	it("needs a resolution to resolve and a reason to dismiss, and a note for other", () => {
		expect(applyCaseAction("investigating", { action: "resolve", resolution: "  " }, NOW)[0]?.status).toBe(400);
		expect(applyCaseAction("investigating", { action: "dismiss" }, NOW)[0]?.status).toBe(400);
		expect(applyCaseAction("investigating", { action: "dismiss", dismissReason: "other" }, NOW)[0]?.status).toBe(400);
		const [, dismissed] = applyCaseAction("investigating", { action: "dismiss", dismissReason: "false_positive" }, NOW);
		expect(dismissed).toEqual({ to: "dismissed", patch: expect.objectContaining({ dismissReason: "false_positive", closedAt: NOW }) });
		const [, resolved] = applyCaseAction("escalated", { action: "resolve", resolution: "Coached; key rotated." }, NOW);
		expect(resolved?.patch).toEqual(expect.objectContaining({ status: "resolved", resolution: "Coached; key rotated.", closedAt: NOW }));
	});

	it("reopening clears the closure and lets the SLA breach again", () => {
		const [, step] = applyCaseAction("dismissed", { action: "reopen" }, NOW);
		expect(step).toEqual({ to: "investigating", patch: { status: "investigating", closedAt: null, dismissReason: null, slaBreachAlertedAt: null } });
	});

	it("sets the SLA by severity", () => {
		expect(slaDueAt("critical", NOW).toISOString()).toBe("2026-10-15T12:00:00.000Z");
		expect(slaDueAt("low", NOW).toISOString()).toBe("2026-10-28T12:00:00.000Z");
	});

	it("maps detection and story levels to case severities, and scores risk within 0..100", () => {
		expect(severityFromLevel("critical")).toBe("critical");
		expect(severityFromLevel("warning")).toBe("high");
		expect(severityFromLevel("info")).toBe("low");
		expect(severityFromLevel(undefined)).toBe("medium");
		expect(caseRiskScore("critical", 50)).toBe(100);
		expect(caseRiskScore("low", 1)).toBe(20);
	});

	it("orders the queue: breached first, then riskiest, then soonest due", () => {
		const entry = (id: string, riskScore: number, dueAt: string, breached: boolean) => ({ type: "review", id, title: id, severity: "low", riskScore, dueAt, breached, subjectAlias: null, item: {} }) as unknown as QueueEntry;
		const sorted = sortQueue([entry("a", 90, "2026-10-20T00:00:00Z", false), entry("b", 10, "2026-10-13T00:00:00Z", true), entry("c", 90, "2026-10-15T00:00:00Z", false)]);
		expect(sorted.map((e) => e.id)).toEqual(["b", "c", "a"]);
	});

	it("suggests tuning only from enough reviews", () => {
		const many = (key: string, outcome: TuningInput["outcome"], n: number): TuningInput[] => Array.from({ length: n }, () => ({ key, kind: "sampling", label: key, outcome }));
		const rows = tuningStats([...many("noisy", "false_positive", 8), ...many("noisy", "compliant", 2), ...many("real", "violation", 4), ...many("real", "compliant", 6), ...many("few", "violation", 3)]);
		const by = Object.fromEntries(rows.map((r) => [r.key, r]));
		expect(by.noisy).toEqual(expect.objectContaining({ reviewed: 10, falsePositive: 8, falsePositiveRate: 0.8, suggestion: "loosen" }));
		expect(by.real.suggestion).toBe("tighten");
		expect(by.few).toEqual(expect.objectContaining({ suggestion: "insufficient", falsePositiveRate: null }));
	});
});

describe("reading requests", () => {
	it("reads a case to open, with its evidence named only by kind and id", () => {
		const [err, input] = parseCaseCreate({ group: "per_subject", evidence: [{ kind: "violation", ref: "guard:evt-1" }, { kind: "story", ref: "cstory000000000000000001" }] }, NOW);
		expect(err).toBeNull();
		expect(input?.group).toBe("per_subject");
		expect(input?.evidence).toEqual([
			{ kind: "violation", ref: "guard:evt-1" },
			{ kind: "story", ref: "cstory000000000000000001" },
		]);
	});

	it("refuses evidence that describes itself: facts, people and times come from the record", () => {
		for (const extra of [{ facts: { severity: "info" } }, { subject: { type: "person", name: "someone-else" } }, { occurredAt: "2026-10-14T10:00:00Z" }]) {
			expect(parseEvidenceList([{ kind: "violation", ref: "guard:evt-1", ...extra }])[0]).toBeTruthy();
		}
	});

	it("refuses malformed evidence ids", () => {
		expect(parseEvidenceList([{ kind: "violation", ref: "evt-1" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "violation", ref: "other:evt-1" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "violation", ref: "guard:x' OR 1=1" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "data_protection", ref: "sequence:abc" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "story", ref: "../x" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "data_protection", ref: "guard:abc" }, { kind: "violation", ref: "injection:def" }])[0]).toBeNull();
	});

	it("refuses a case with neither a title nor evidence, malformed bodies and bad fields", () => {
		expect(parseCaseCreate({}, NOW)[0]).toBeTruthy();
		expect(parseCaseCreate("nope", NOW)[0]).toBeTruthy();
		expect(parseCaseCreate({ title: "x", severity: "urgent" }, NOW)[0]).toBeTruthy();
		expect(parseCaseCreate({ title: "x", assigneeUserId: "a b" }, NOW)[0]).toBeTruthy();
		expect(parseCaseCreate({ title: "x", slaDueAt: "2025-01-01" }, NOW)[0]).toBeTruthy();
		expect(parseCaseCreate({ title: "x".repeat(CASE_LIMITS.title + 1) }, NOW)[0]).toBeTruthy();
		expect(parseCaseCreate({ title: "x", group: "all" }, NOW)[0]).toBeTruthy();
	});

	it("never takes review items, odd refs or too much evidence from a request", () => {
		expect(parseEvidenceList([{ kind: "review_item", ref: "cabcdefghijklmnopqrstu" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "violation", ref: "guard:a b" }])[0]).toBeTruthy();
		expect(parseEvidenceList([{ kind: "nonsense", ref: "x" }])[0]).toBeTruthy();
		expect(parseEvidenceList(Array.from({ length: CASE_LIMITS.evidencePerRequest + 1 }, (_, i) => ({ kind: "violation", ref: `guard:r${i}` })))[0]).toBeTruthy();
		expect(parseEvidenceList([], true)[0]).toBeTruthy();
		const [, deduped] = parseEvidenceList([{ kind: "story", ref: "s1" }, { kind: "story", ref: "s1" }]);
		expect(deduped).toHaveLength(1);
	});

	it("reads changes and steps, and only lets an escalation raise a finding", () => {
		expect(parseCaseChange({ action: "assign", assigneeUserId: null }, NOW)).toEqual([null, { action: "assign", assigneeUserId: null }]);
		expect(parseCaseChange({ action: "update", severity: "high" }, NOW)).toEqual([null, { action: "update", severity: "high" }]);
		expect(parseCaseChange({ action: "escalate", raiseFinding: true }, NOW)).toEqual([null, { action: "escalate", raiseFinding: true }]);
		expect(parseCaseChange({ action: "resolve", raiseFinding: true }, NOW)[0]).toBeTruthy();
		expect(parseCaseChange({ action: "explode" }, NOW)[0]).toBeTruthy();
		expect(parseCaseChange({ action: "dismiss", dismissReason: "bored" }, NOW)[0]).toBeTruthy();
		expect(parseCaseChange({ action: "update", title: "" }, NOW)[0]).toBeTruthy();
	});

	it("reads list filters", () => {
		expect(parseCaseFilters(new URLSearchParams("status=open&assignee=me&breached=1"))).toEqual([null, { status: "open", assignee: "me", breached: true }]);
		expect(parseCaseFilters(new URLSearchParams("status=closed"))[0]).toBeTruthy();
	});

	it("reads sampling policies, with filters only for their source, and keeps stored values on a change", () => {
		const [err, policy] = parseSamplingPolicy({ name: "GPT sample", source: "interactions", ratePerTenThousand: 50, filters: { model: "gpt-4o" } });
		expect(err).toBeNull();
		expect(policy).toEqual({ name: "GPT sample", enabled: true, source: "interactions", ratePerTenThousand: 50, maxPerRun: 20, slaHours: 72, filters: { model: "gpt-4o" } });
		expect(parseSamplingPolicy({ name: "x", source: "interactions", filters: { category: "sensitive_data" } })[0]).toBeTruthy();
		expect(parseSamplingPolicy({ name: "x", source: "interactions", filters: { model: "a'; DROP" } })[0]).toBeTruthy();
		expect(parseSamplingPolicy({ name: "x", source: "everything" })[0]).toBeTruthy();
		expect(parseSamplingPolicy({ name: "x", source: "guard_decisions", ratePerTenThousand: 0 })[0]).toBeTruthy();
		expect(parseSamplingPolicy({ enabled: false }, policy!)).toEqual([null, { ...policy, enabled: false }]);
	});

	it("reads a review decision; only a violation may open a case", () => {
		expect(parseReviewDecision({ outcome: "violation", openCase: true })).toEqual([null, { outcome: "violation", note: "", openCase: true }]);
		expect(parseReviewDecision({ outcome: "compliant", openCase: true })[0]).toBeTruthy();
		expect(parseReviewDecision({ outcome: "maybe" })[0]).toBeTruthy();
	});

	it("reads a reveal target", () => {
		expect(parseRevealTarget({ type: "case", id: "cabcdefghijklmnopqrstu" })[0]).toBeNull();
		expect(parseRevealTarget({ type: "user", id: "cabcdefghijklmnopqrstu" })[0]).toBeTruthy();
		expect(parseRevealTarget({ type: "case", id: "../x" })[0]).toBeTruthy();
	});
});
