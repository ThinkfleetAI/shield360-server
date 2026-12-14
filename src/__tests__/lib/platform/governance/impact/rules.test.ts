/**
 * @jest-environment node
 *
 * SHIELD: AI system impact assessments — the pure rules: which assets need
 * one, whether each has a current one, the ISO/IEC 42001 A.5.2–A.5.5 check
 * built on that (and how the daily history classifies it), and the
 * workflow: what each status allows, what must be recorded before
 * submitting, and that nobody approves their own assessment.
 */
import { assetCoverage, coverage, inScope, linkedSystem, scopeAssets } from "@/lib/platform/governance/impact/scope";
import { applyStep, mayApprove, missingSections, nextActions } from "@/lib/platform/governance/impact/workflow";
import { isControlRef, parseAssessmentChange, parseNextReview } from "@/lib/platform/governance/impact/input";
import { EMPTY_SECTIONS, isOverdue, type HumanSections } from "@/lib/platform/governance/impact/types";
import { CHECKS } from "@/lib/platform/governance/controls/checks";
import { CHECK_WINDOWS } from "@/lib/platform/governance/controls/history-model";
import { evaluateFramework, evidenceChecksOf } from "@/lib/platform/governance/controls/evaluate";
import { POLICY_PACKS } from "@/lib/platform/governance/policy-packs";
import { NOW, goodEvidence } from "../../../../../../test-support/controls-evidence";

const DAY = 86_400_000;
const dayOf = (offset: number) => new Date(NOW.getTime() + offset * DAY).toISOString().slice(0, 10);

describe("scope", () => {
	const asset = (type: string, patch: Record<string, unknown> = {}) => ({ type, active: true, status: "approved", record: null, ...patch }) as never;

	it("needs an assessment for applications and agents in use, and tools rated high risk; not for rejected or retired ones, components, or what is not in use", () => {
		expect(inScope(asset("application"))).toBe(true);
		expect(inScope(asset("agent"))).toBe(true);
		expect(inScope(asset("tool", { record: { riskRating: "high" } }))).toBe(true);
		expect(inScope(asset("tool", { record: { riskRating: "medium" } }))).toBe(false);
		for (const type of ["model", "vendor", "api_key", "mcp_server"]) expect(inScope(asset(type))).toBe(false);
		expect(inScope(asset("application", { active: false }))).toBe(false);
		expect(inScope(asset("application", { status: "rejected" }))).toBe(false);
		expect(inScope(asset("agent", { status: "retired" }))).toBe(false);
		expect(inScope(asset("application", { status: "not_approved" }))).toBe(true);
	});

	it("counts an asset assessed only with an approved version not past its review day", () => {
		expect(assetCoverage([], NOW)).toBe("missing");
		expect(assetCoverage([{ assetKey: "a", status: "in_review", nextReviewDate: null }], NOW)).toBe("missing");
		expect(assetCoverage([{ assetKey: "a", status: "approved", nextReviewDate: dayOf(0) }], NOW)).toBe("assessed");
		expect(assetCoverage([{ assetKey: "a", status: "approved", nextReviewDate: dayOf(-1) }], NOW)).toBe("overdue");
		expect(isOverdue("superseded", dayOf(-10), NOW)).toBe(false);
		const c = coverage(
			["a", "b", "c", "d", "a"],
			[
				{ assetKey: "a", status: "approved", nextReviewDate: dayOf(30) },
				{ assetKey: "b", status: "approved", nextReviewDate: dayOf(-2) },
				{ assetKey: "c", status: "in_review", nextReviewDate: null },
				{ assetKey: "z", status: "approved", nextReviewDate: dayOf(30) },
			],
			NOW
		);
		expect(c).toEqual({ inScope: 4, assessed: 1, overdue: 1, missing: 2, inReview: 1, uncovered: ["b", "c", "d"] });
	});

	it("counts a gateway agent linked to the traces of an in-scope system once, as that system", () => {
		const sys = (key: string, type: string, patch: Record<string, unknown> = {}) => ({ key, type, active: true, status: "approved", record: null, attributes: {}, ...patch });
		const assets = [
			sys("otel:app1", "application"),
			sys("gateway:a1", "agent", { attributes: { linked: ["otel:app1"] } }),
			// Linked to traces the inventory no longer sees, or out of scope: still its own system.
			sys("gateway:a2", "agent", { attributes: { linked: ["otel:gone"] } }),
			sys("otel:old", "application", { status: "retired" }),
			sys("gateway:a3", "agent", { attributes: { linked: ["otel:old"] } }),
			sys("gateway:a4", "agent"),
		];
		expect(scopeAssets(assets as never[]).map((a: { key: string }) => a.key)).toEqual(["otel:app1", "gateway:a2", "gateway:a3", "gateway:a4"]);
		expect(linkedSystem(assets[1] as never, new Set(["otel:app1"]))).toBe("otel:app1");
		expect(linkedSystem(sys("otel:x", "agent", { attributes: { linked: ["otel:app1"] } }) as never, new Set(["otel:app1"]))).toBeNull();
	});
});

describe("the impact.assessed check", () => {
	const run = (impactScope: string[], rows: { assetKey: string; status: "approved" | "in_review"; nextReviewDate: string | null }[]) =>
		CHECKS["impact.assessed"]({ ...goodEvidence(), inventory: { ...goodEvidence().inventory!, impactScope }, impactAssessments: rows });

	it("is met when every in-scope system has a current approved assessment, a gap when one is overdue or missing, and does not apply with none in scope", () => {
		const met = run(["x"], [{ assetKey: "x", status: "approved", nextReviewDate: dayOf(10) }]);
		expect(met).toEqual(expect.objectContaining({ status: "met", counts: { inScope: 1, assessed: 1, overdue: 0, missing: 0, inReview: 0 } }));
		expect(met.evidence[0].href).toBe("/compliance/impact-assessments");
		const gap = run(["x", "y"], [{ assetKey: "x", status: "approved", nextReviewDate: dayOf(-3) }]);
		expect(gap.status).toBe("gap");
		expect(gap.reason).toBe("0 of 2 in-scope AI systems have a current approved impact assessment; 1 past its review date; 1 never approved.");
		expect(run([], []).status).toBe("not_applicable");
	});

	it("says no evidence when the assessments or the inventory could not be read", () => {
		expect(CHECKS["impact.assessed"]({ ...goodEvidence(), impactAssessments: null }).status).toBe("no_evidence");
		expect(CHECKS["impact.assessed"]({ ...goodEvidence(), inventory: null }).status).toBe("no_evidence");
	});

	it("backs ISO/IEC 42001 A.5.2–A.5.5, reads stored state as a presence check, and an overdue assessment makes those controls a gap", () => {
		const iso = POLICY_PACKS.find((p) => p.framework === "iso_42001")!;
		for (const id of ["A.5.2", "A.5.3", "A.5.4", "A.5.5"]) expect(evidenceChecksOf(iso, iso.controls.find((c) => c.control_id === id)!)).toContain("impact.assessed");
		expect(CHECK_WINDOWS["impact.assessed"]).toBe("presence");
		const evidence = { ...goodEvidence(), inventory: { ...goodEvidence().inventory!, impactScope: ["x"] }, impactAssessments: [{ assetKey: "x", status: "approved" as const, nextReviewDate: dayOf(-1) }] };
		const result = evaluateFramework(iso, evidence);
		const status = (id: string) => result.controls.find((c) => c.controlId === id)!.status;
		for (const id of ["A.5.2", "A.5.3", "A.5.4", "A.5.5"]) expect([id, status(id)]).toEqual([id, "gap"]);
		expect(status("A.2.2")).toBe("met");
	});
});

describe("workflow", () => {
	const complete: HumanSections = {
		...EMPTY_SECTIONS(),
		purpose: "Drafts replies",
		affectedGroups: ["customers"],
		harms: [{ category: "privacy", likelihood: 2, severity: 3, residual: "low", notes: "" }],
		residualRisk: "low",
		oversight: "human_in_the_loop",
		societalImpact: "none",
		decision: "proceed",
	};
	const state = (status: "draft" | "in_review" | "approved" | "superseded", patch: Record<string, unknown> = {}) => ({ status, createdByUserId: "author", submittedByUserId: null, sections: complete, ...patch });

	it("opens edits and submission to a draft, return and approval to one in review, and nothing to an approved or superseded one", () => {
		expect(nextActions("draft")).toEqual(["update", "refresh_facts", "submit"]);
		expect(nextActions("in_review")).toEqual(["return", "approve"]);
		expect(nextActions("approved")).toEqual([]);
		expect(nextActions("superseded")).toEqual([]);
		expect(applyStep(state("approved"), "return", "x", NOW)[0]?.status).toBe(409);
		expect(applyStep(state("draft"), "approve", "x", NOW, { nextReviewDate: dayOf(10) })[0]?.status).toBe(409);
	});

	it("needs every judgment before submitting, and stamps the submitter", () => {
		expect(missingSections(EMPTY_SECTIONS())).toEqual(["purpose", "affectedGroups", "harms", "residualRisk", "oversight", "societalImpact", "decision"]);
		const [refusal] = applyStep(state("draft", { sections: { ...complete, decision: null } }), "submit", "author", NOW);
		expect(refusal).toEqual({ err: "Before it can be submitted, record: Decision.", status: 400 });
		const [, step] = applyStep(state("draft"), "submit", "author", NOW);
		expect(step).toEqual({ to: "in_review", patch: { status: "in_review", submittedByUserId: "author", submittedAt: NOW }, changed: ["submittedAt"] });
	});

	it("refuses approval by the author or the submitter, and freezes the facts with the next review date for anyone else", () => {
		const inReview = state("in_review", { submittedByUserId: "submitter" });
		expect(mayApprove(inReview, "author")).toBe(false);
		expect(mayApprove(inReview, "submitter")).toBe(false);
		expect(mayApprove(inReview, "reviewer")).toBe(true);
		expect(applyStep(inReview, "approve", "author", NOW, { nextReviewDate: dayOf(10) })[0]?.status).toBe(403);
		expect(applyStep(inReview, "approve", "submitter", NOW, { nextReviewDate: dayOf(10) })[0]?.status).toBe(403);
		const [, step] = applyStep(inReview, "approve", "reviewer", NOW, { nextReviewDate: "2027-10-12" });
		expect(step!.to).toBe("approved");
		expect(step!.patch).toEqual(expect.objectContaining({ approvedByUserId: "reviewer", approvedAt: NOW, factsFrozenAt: NOW, nextReviewDate: new Date("2027-10-12T00:00:00.000Z") }));
	});

	it("reads approve only with a next review after today and within three years", () => {
		expect(parseNextReview(dayOf(1), NOW)).toBe(dayOf(1));
		expect(parseNextReview(dayOf(0), NOW)).toBeNull();
		expect(parseNextReview(dayOf(3 * 366 + 1), NOW)).toBeNull();
		expect(parseNextReview("2026-02-30", NOW)).toBeNull();
		expect(parseAssessmentChange({ action: "approve", nextReviewDate: dayOf(30), createRisks: "yes" }, NOW)[0]).not.toBeNull();
		expect(parseAssessmentChange({ action: "approve", nextReviewDate: dayOf(30) }, NOW)[1]).toEqual({ action: "approve", nextReviewDate: dayOf(30), createRisks: false });
		expect(parseAssessmentChange([], NOW)[0]).not.toBeNull();
	});

	it("links mitigations only to controls a policy pack knows", () => {
		expect(isControlRef("iso_42001/A.9.2")).toBe(true);
		expect(isControlRef("iso_42001/A.99")).toBe(false);
		expect(isControlRef("A.9.2")).toBe(false);
	});
});
