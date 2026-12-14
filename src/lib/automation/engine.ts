import getMessage from "@/constants/messages";
import { withRunOrigin } from "@/lib/automation/context";
import { AUTOMATION_LIMITS, isRemediation, type AutomationStepType, type RunStatus, type RunSubject, type StepRecord } from "@/lib/automation/shared";

// SHIELD: automation workflows — moving one run forward. The run's steps were
// copied from the workflow when it was queued, so editing a workflow never
// changes a run already under way. Steps run in order:
//
//   dry run      the run (the workflow was in dry run) or a remediation step
//                marked dry run records what it would do and moves on.
//   remediation  waits for approval (status waiting_approval) unless a person
//                approved it, or it is marked automatic and four-eyes is off.
//                It acts as the approver, or for an automatic step as the
//                person who marked it so, and only while that person still
//                holds the permission to take the action by hand. Past the
//                workflow's hourly remediation cap it is skipped as capped.
//                Inside a maintenance window that covers the run's trigger a
//                remediation never acts: it is skipped, approved or not.
//   other        acts as the workflow's last editor where an action needs a
//                person (Rex's request), never with more than that.
//
// A step that is skipped (nothing to act on) lets the run go on; a failure
// stops it, except a send that may pass (a timeout, a 5xx), which is tried
// again later up to maxAttempts. Every action runs inside the run's origin
// (context.ts), so what it raises cannot trigger the same workflow again.
// Never throws: an action that throws is a failed step.

export type EngineWorkflow = {
	id: string;
	name: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	enabled: boolean;
	remediationsPerHour: number;
	autoApprovedByUserId: string | null;
	updatedByUserId: string | null;
	createdByUserId: string | null;
};

export type EngineRun = {
	id: string;
	event: string;
	subject: RunSubject;
	dryRun: boolean;
	depth: number;
};

export type RunState = {
	status: RunStatus;
	steps: StepRecord[];
	stepIndex: number;
	attempts: number;
	nextAttemptAt: Date | null;
	approvalRequestedAt: Date | null;
	finishedAt: Date | null;
};

export type StepOutcome = { status: "done" | "skipped" | "failed"; reason?: string; detail?: string; retry?: boolean };

export type StepContext = {
	workflow: EngineWorkflow;
	run: EngineRun;
	step: StepRecord;
	index: number;
	/** Whose authority the step acts on; null when none is needed or known. */
	actorUserId: string | null;
	now: Date;
};

export type StepActions = Record<AutomationStepType, (ctx: StepContext) => Promise<StepOutcome>>;

export type EngineDeps = {
	actions: StepActions;
	/** Whether the organisation's change approval (four-eyes) is on. */
	fourEyes(organisationId: string): Promise<boolean>;
	/** Whether `userId` may take this remediation by hand in the environment now. */
	mayRemediate(userId: string, databaseConfigId: string, type: AutomationStepType): Promise<boolean>;
	/** Takes one of the workflow's remediations for this hour; false when the cap is reached. */
	takeRemediationSlot(workflow: EngineWorkflow, now: Date): Promise<boolean>;
	/** The maintenance window covering the run's trigger now, if any (alerts → Maintenance windows). */
	maintenanceWindow?(workflow: EngineWorkflow, run: EngineRun, now: Date): Promise<{ id: string; name: string } | null>;
	now(): Date;
};

/** Seconds before trying a send again: 1, 5, then 15 minutes. */
const RETRY_MS = [60_000, 5 * 60_000, 15 * 60_000];

const finish = (state: RunState, status: RunStatus, now: Date): RunState => ({ ...state, status, finishedAt: now, nextAttemptAt: null });

export async function advanceRun(run: EngineRun, workflow: EngineWorkflow, start: RunState, deps: EngineDeps): Promise<RunState> {
	let state: RunState = { ...start, steps: start.steps.map((s) => ({ ...s })) };
	if (!workflow.enabled) {
		const now = deps.now();
		state.steps = state.steps.map((s, i) => (i >= state.stepIndex && (s.status === "pending" || s.status === "waiting_approval") ? { ...s, status: "skipped", reason: "workflow_disabled", at: now.toISOString() } : s));
		return finish(state, "cancelled", now);
	}
	let fourEyes: boolean | null = null;

	for (let i = state.stepIndex; i < state.steps.length; i++) {
		const now = deps.now();
		const step = state.steps[i];
		const record = (patch: Partial<StepRecord>) => {
			state.steps[i] = { ...step, ...patch, at: now.toISOString() };
		};
		const remediation = isRemediation(step.type);
		const label = getMessage().AUTOMATION_STEP_LABELS[step.type] || step.type;

		if (run.dryRun || (remediation && step.dryRun)) {
			const wouldWait = remediation && step.status !== "approved" && !step.auto;
			record({ status: "dry_run", detail: getMessage().AUTOMATION_DETAIL_WOULD(label), ...(wouldWait ? { reason: "approval_required" } : {}) });
			state.stepIndex = i + 1;
			continue;
		}

		let actorUserId: string | null = workflow.updatedByUserId || workflow.createdByUserId;
		if (remediation) {
			if (step.status === "denied") return finish({ ...state, stepIndex: i }, "denied", now);
			const window = deps.maintenanceWindow ? await deps.maintenanceWindow(workflow, run, now).catch(() => null) : null;
			if (window) {
				record({ status: "skipped", reason: "maintenance_window", detail: getMessage().AUTOMATION_DETAIL_MAINTENANCE(window.name.slice(0, 120)) });
				state.stepIndex = i + 1;
				continue;
			}
			if (step.status !== "approved") {
				if (fourEyes === null) fourEyes = await deps.fourEyes(workflow.organisationId).catch(() => true);
				const auto = step.auto === true && !fourEyes && !!workflow.autoApprovedByUserId;
				if (!auto) {
					state.steps[i] = { ...step, status: "waiting_approval", at: now.toISOString() };
					return { ...state, stepIndex: i, status: "waiting_approval", approvalRequestedAt: now, nextAttemptAt: null };
				}
				actorUserId = workflow.autoApprovedByUserId;
			} else {
				actorUserId = step.decidedByUserId || null;
			}
			const allowed = !!actorUserId && (await deps.mayRemediate(actorUserId, workflow.databaseConfigId, step.type).catch(() => false));
			if (!allowed) {
				record({ status: "failed", reason: "authority_lapsed" });
				return finish({ ...state, stepIndex: i }, "failed", now);
			}
			if (!(await deps.takeRemediationSlot(workflow, now).catch(() => false))) {
				record({ status: "skipped", reason: "rate_capped" });
				state.stepIndex = i + 1;
				continue;
			}
		}

		let outcome: StepOutcome;
		try {
			outcome = await withRunOrigin({ workflowId: workflow.id, runId: run.id, depth: run.depth }, () =>
				deps.actions[step.type]({ workflow, run, step, index: i, actorUserId, now })
			);
		} catch {
			outcome = { status: "failed", reason: "error" };
		}

		if (outcome.status === "failed") {
			if (outcome.retry && !remediation && state.attempts + 1 < AUTOMATION_LIMITS.maxAttempts) {
				const delay = RETRY_MS[Math.min(state.attempts, RETRY_MS.length - 1)];
				record({ status: "pending", reason: outcome.reason, detail: outcome.detail });
				return { ...state, stepIndex: i, status: "queued", attempts: state.attempts + 1, nextAttemptAt: new Date(now.getTime() + delay) };
			}
			record({ status: "failed", reason: outcome.reason, detail: outcome.detail });
			return finish({ ...state, stepIndex: i }, "failed", now);
		}
		// An approval stays on the record beside the outcome.
		record({ status: outcome.status, reason: outcome.reason, detail: outcome.detail });
		state = { ...state, stepIndex: i + 1, attempts: 0 };
	}
	return finish(state, "succeeded", deps.now());
}

/** Marks a waiting run's step decided. Null when the run is not waiting on that step. */
export function decideStep(state: RunState, decision: "approve" | "deny", by: { userId: string; email?: string | null }, comment: string, now: Date): RunState | null {
	if (state.status !== "waiting_approval") return null;
	const step = state.steps[state.stepIndex];
	if (!step || step.status !== "waiting_approval") return null;
	const steps = state.steps.map((s) => ({ ...s }));
	steps[state.stepIndex] = {
		...step,
		status: decision === "approve" ? "approved" : "denied",
		decidedByUserId: by.userId,
		...(by.email ? { decidedByEmail: by.email } : {}),
		decidedAt: now.toISOString(),
		...(comment ? { comment } : {}),
	};
	if (decision === "deny") {
		// The steps after it never run.
		for (let i = state.stepIndex + 1; i < steps.length; i++) if (steps[i].status === "pending") steps[i] = { ...steps[i], status: "skipped" };
		return { ...state, steps, status: "denied", finishedAt: now, approvalRequestedAt: null };
	}
	return { ...state, steps, status: "queued", nextAttemptAt: null, approvalRequestedAt: null };
}

/** Expires a run whose approval has waited longer than approvalHours. Null when it has not. */
export function expireIfStale(state: RunState, now: Date): RunState | null {
	if (state.status !== "waiting_approval" || !state.approvalRequestedAt) return null;
	if (now.getTime() - state.approvalRequestedAt.getTime() < AUTOMATION_LIMITS.approvalHours * 3_600_000) return null;
	const steps = state.steps.map((s, i) => (i === state.stepIndex ? { ...s, status: "expired" as const, at: now.toISOString() } : s));
	return { ...state, steps, status: "expired", finishedAt: now };
}
