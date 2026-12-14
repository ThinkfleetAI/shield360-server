/**
 * @jest-environment node
 *
 * SHIELD: findings — the status workflow. Every step needs what it records,
 * steps out of order are refused, completing the action schedules the
 * effectiveness review, and a finding closes only after its action was judged
 * effective: from the control history once the review date has passed and
 * every linked control was met, or by a reviewer with a reason.
 */
import { FINDING_ACTIONS, FINDING_STATUSES, type EffectivenessCheck, type FindingAction, type FindingStatus } from "@/lib/platform/governance/findings/types";
import { TRANSITIONS, applyAction, effectivenessReviewDate, nextActions, type WorkflowState } from "@/lib/platform/governance/findings/workflow";

const NOW = new Date("2026-10-10T12:00:00.000Z");

const state = (status: FindingStatus, patch: Partial<WorkflowState> = {}): WorkflowState => ({
	status,
	owner: "Platform team",
	controlIds: ["A.6.2.7"],
	actionDoneAt: null,
	effectivenessReviewAt: null,
	...patch,
});

const FULL_INPUT = {
	containment: "Paused the agent",
	rootCause: "No second approver",
	actionPlan: "Add a second approver",
	justification: "Low impact, compensating control in place",
	approver: "CISO",
};

const effective: EffectivenessCheck = { from: "2026-09-01", to: "2026-09-30", reviewAt: "2026-10-01T00:00:00.000Z", due: true, met: true, blocked: null, controls: [] };

describe("the workflow", () => {
	it("moves open → contained → root cause → action planned → action done → verified → closed", () => {
		const path: [FindingAction, FindingStatus][] = [
			["contain", "contained"],
			["record_root_cause", "root_cause_recorded"],
			["plan_action", "action_planned"],
			["complete_action", "action_done"],
			["verify_effectiveness", "effectiveness_verified"],
			["close", "closed"],
		];
		let current: FindingStatus = "open";
		for (const [action, to] of path) {
			const [refusal, step] = applyAction(state(current), { action, ...FULL_INPUT, basis: "history" }, NOW, effective);
			expect(refusal).toBeNull();
			expect(step?.to).toBe(to);
			expect(step?.patch.status).toBe(to);
			current = to;
		}
	});

	it("refuses every step from a status it does not start from, with 409", () => {
		for (const status of FINDING_STATUSES) {
			for (const action of FINDING_ACTIONS) {
				const legal = TRANSITIONS[action].from.includes(status);
				const [refusal] = applyAction(state(status), { action, ...FULL_INPUT, basis: "manual", effective: true, reason: "Checked the logs for a month" }, NOW, effective);
				if (legal) expect(refusal).toBeNull();
				else expect(refusal).toEqual({ err: expect.any(String), status: 409 });
			}
		}
	});

	it("never closes a finding whose action was not judged effective", () => {
		for (const status of FINDING_STATUSES.filter((s) => s !== "effectiveness_verified")) {
			expect(applyAction(state(status), { action: "close" }, NOW)[0]?.status).toBe(409);
		}
		expect(applyAction(state("effectiveness_verified"), { action: "close" }, NOW)[1]?.patch.closedAt).toEqual(NOW);
	});

	it("needs the containment, root cause, action and an owner for those steps", () => {
		expect(applyAction(state("open"), { action: "contain", containment: "  " }, NOW)[0]?.status).toBe(400);
		expect(applyAction(state("contained"), { action: "record_root_cause" }, NOW)[0]?.status).toBe(400);
		expect(applyAction(state("root_cause_recorded"), { action: "plan_action" }, NOW)[0]?.status).toBe(400);
		expect(applyAction(state("root_cause_recorded", { owner: "" }), { action: "plan_action", actionPlan: "Do it" }, NOW)[0]?.status).toBe(400);
		const [, step] = applyAction(state("open"), { action: "contain", containment: "  Paused the agent  " }, NOW);
		expect(step?.patch.containment).toBe("Paused the agent");
		expect(step?.changed).toEqual(["containment"]);
	});

	it("accepts as a risk only with a justification and an approver, and reopens from there", () => {
		expect(applyAction(state("open"), { action: "accept", justification: "Low impact" }, NOW)[0]?.status).toBe(400);
		expect(applyAction(state("open"), { action: "accept", approver: "CISO" }, NOW)[0]?.status).toBe(400);
		const [, step] = applyAction(state("action_planned"), { action: "accept", justification: "Low impact", approver: "CISO" }, NOW);
		expect(step?.to).toBe("accepted");
		expect(step?.patch).toEqual(expect.objectContaining({ acceptanceJustification: "Low impact", acceptanceApprover: "CISO" }));
		expect(applyAction(state("accepted"), { action: "reopen" }, NOW)[1]?.to).toBe("open");
		// Not once the action is done: then it is judged, not accepted.
		expect(applyAction(state("action_done"), { action: "accept", justification: "x", approver: "y" }, NOW)[0]?.status).toBe(409);
	});

	it("lists the next actions of each status", () => {
		expect(nextActions("open")).toEqual(["contain", "accept"]);
		expect(nextActions("action_done")).toEqual(["verify_effectiveness"]);
		expect(nextActions("closed")).toEqual([]);
		expect(nextActions("accepted")).toEqual(["reopen"]);
	});
});

describe("the effectiveness review", () => {
	it("is scheduled 30 days after the action by default, at the start of the following UTC day", () => {
		const [, step] = applyAction(state("action_planned"), { action: "complete_action" }, NOW);
		expect(step?.patch.actionDoneAt).toEqual(NOW);
		expect(step?.patch.effectivenessReviewAt).toEqual(new Date("2026-11-10T00:00:00.000Z"));
		expect(effectivenessReviewDate(NOW, 7)).toEqual(new Date("2026-10-18T00:00:00.000Z"));
		const [, custom] = applyAction(state("action_planned"), { action: "complete_action", reviewDays: 90 }, NOW);
		expect(custom?.patch.effectivenessReviewAt).toEqual(new Date("2027-01-09T00:00:00.000Z"));
	});

	it("is settled from the history only when the history says so", () => {
		const done = state("action_done", { actionDoneAt: new Date("2026-09-01T10:00:00Z"), effectivenessReviewAt: new Date("2026-10-01T00:00:00Z") });
		for (const blocked of ["not_due", "not_met", "no_controls", "not_done"] as const) {
			const [refusal] = applyAction(done, { action: "verify_effectiveness", basis: "history" }, NOW, { ...effective, met: false, blocked });
			expect(refusal?.status).toBe(409);
		}
		expect(applyAction(done, { action: "verify_effectiveness", basis: "history" }, NOW, null)[0]?.status).toBe(409);
		const [, step] = applyAction(done, { action: "verify_effectiveness", basis: "history" }, NOW, effective);
		expect(step).toEqual(expect.objectContaining({ to: "effectiveness_verified", basis: "history" }));
	});

	it("can be judged by a reviewer with a reason, and an ineffective action goes back to be planned", () => {
		const done = state("action_done", { actionDoneAt: NOW, effectivenessReviewAt: new Date("2026-11-10T00:00:00Z") });
		expect(applyAction(done, { action: "verify_effectiveness", basis: "manual", effective: true, reason: "short" }, NOW)[0]?.status).toBe(400);
		expect(applyAction(done, { action: "verify_effectiveness", basis: "manual", reason: "Checked a month of logs" }, NOW)[0]?.status).toBe(400);
		const [, yes] = applyAction(done, { action: "verify_effectiveness", basis: "manual", effective: true, reason: "Checked a month of logs" }, NOW);
		expect(yes).toEqual(expect.objectContaining({ to: "effectiveness_verified", basis: "manual" }));
		expect(yes?.patch.effectivenessReason).toBe("Checked a month of logs");
		const [, no] = applyAction(done, { action: "verify_effectiveness", basis: "manual", effective: false, reason: "The gap came back twice" }, NOW);
		expect(no?.to).toBe("action_planned");
		expect(no?.patch).toEqual(expect.objectContaining({ actionDoneAt: null, effectivenessReviewAt: null, effectivenessBasis: "manual" }));
	});
});
