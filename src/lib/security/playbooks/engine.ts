import {
	isDestructive,
	PLAYBOOK_LIMITS,
	READ_ONLY_STEPS,
	severityRank,
	type Condition,
	type PlaybookTrigger,
	type RunContext,
	type RunStatus,
	type RunSubject,
	type StepRecord,
	type StepType,
} from "./shared";

// SHIELD: SOAR playbooks — the engine. Pure: every effect is a dependency, so
// ordering, conditions, approvals, rate caps and dry runs are tested without
// a database. A run's steps were copied from the playbook when it was queued,
// so editing a playbook never changes a run under way. Steps run in order:
//
//   condition    false: the step is skipped ("condition_false"); a stop step
//                whose condition is true ends the run there, the rest skipped
//   dry run      read-only enrichment (geo, threat intel) runs so later
//                conditions see real values; every other step records what
//                it would do ("dry_run") and acts on nothing
//   approval     waits (waiting_approval) until a person decides; a denial
//                ends the run, the steps after it skipped
//   destructive  acts as the person who approved the latest approval step
//                before it — and only while that person still holds the
//                permission to take the action by hand. Without an approval
//                it acts only when marked automatic, the organisation allows
//                automatic containment and four-eyes is off, as the member
//                who last saved the playbook. Past the playbook's hourly
//                containment cap it is skipped ("rate_capped").
//   other        acts as the playbook's last editor where an action needs a
//                person (an AI investigation request), never with more
//
// A step that fails stops the run. Every step records when it started and
// finished. Never throws: an action that throws is a failed step.

export type EnginePlaybook = {
	id: string;
	name: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	enabled: boolean;
	containmentsPerHour: number;
	updatedByUserId: string | null;
	createdByUserId: string | null;
};

export type EngineRun = { id: string; subject: RunSubject; dryRun: boolean };

export type RunState = {
	status: RunStatus;
	steps: StepRecord[];
	stepIndex: number;
	context: RunContext;
	approvalRequestedAt: Date | null;
	finishedAt: Date | null;
};

export type StepOutcome = { status: "done" | "skipped" | "failed"; reason?: string; detail?: string; context?: Partial<RunContext> };

export type StepContext = {
	playbook: EnginePlaybook;
	run: EngineRun;
	step: StepRecord;
	index: number;
	context: RunContext;
	/** Whose authority the step acts on; null when none is needed or known. */
	actorUserId: string | null;
	now: Date;
};

export type StepActions = Record<Exclude<StepType, "approval" | "stop">, (ctx: StepContext) => Promise<StepOutcome>>;

export type EngineDeps = {
	actions: StepActions;
	/** Change approval (four-eyes): no destructive step runs without a person when it is on. */
	fourEyes(organisationId: string): Promise<boolean>;
	/** The organisation's "allow automatic containment" setting. */
	allowAutoContain(organisationId: string): Promise<boolean>;
	/** Whether `userId` may take this action by hand in the environment now. */
	mayContain(userId: string, databaseConfigId: string, type: StepType): Promise<boolean>;
	/** Takes one of the playbook's containments for this hour; false at the cap. */
	takeContainmentSlot(playbook: EnginePlaybook, now: Date): Promise<boolean>;
	now(): Date;
};

// ------------------------------------------------------------- conditions

const listOf = (v: Condition["value"]) => (Array.isArray(v) ? v : [String(v)]);

/** Whether a kind matches a pattern: the kind, or a prefix ending in ".*". */
export const kindMatches = (pattern: string, kind: string) => (pattern.endsWith(".*") ? kind.startsWith(pattern.slice(0, -1)) : kind === pattern);

/**
 * A condition against what the run knows. A value the run does not know
 * (no enrichment ran, nothing found) makes a comparison false, never true:
 * "country not in [US]" with no country does not run the step.
 */
export function evaluateCondition(c: Condition, subject: RunSubject, context: RunContext): boolean {
	switch (c.field) {
		case "severity": {
			const want = severityRank(String(c.value));
			const have = severityRank(subject.severity);
			return c.op === "eq" ? have === want : have >= want;
		}
		case "kind": {
			const patterns = listOf(c.value);
			const hit = patterns.some((p) => kindMatches(p, subject.kind));
			return c.op === "eq" || c.op === "in" ? hit : !hit;
		}
		case "intel_matched":
			if (!context.intel) return false;
			return context.intel.matched === (c.value === true);
		case "intel_confidence": {
			if (!context.intel?.matched) return false;
			const n = Number(c.value);
			return c.op === "gte" ? context.intel.confidence >= n : context.intel.confidence <= n;
		}
		case "country": {
			const country = context.geo?.country;
			if (!country) return false;
			const hit = listOf(c.value).includes(country);
			return c.op === "in" ? hit : !hit;
		}
		case "asn": {
			const asn = context.geo?.asn;
			if (!asn) return false;
			const hit = listOf(c.value).includes(String(asn));
			return c.op === "in" ? hit : !hit;
		}
		case "risk_score": {
			const score = context.riskScore ?? subject.entity?.score;
			if (score === undefined) return false;
			const n = Number(c.value);
			return c.op === "gte" ? score >= n : score <= n;
		}
	}
}

// ---------------------------------------------------------------- triggers

/** What a trigger is told about the event that happened. */
export type TriggerEvent = {
	type: PlaybookTrigger["type"];
	subject: RunSubject;
	/** A stable key for the event: one run per playbook and key. */
	key: string;
	/** risk_threshold: the score before this pass; a run starts only when it crosses the threshold upwards. */
	previousScore?: number;
};

/** Whether a playbook's trigger matches an event. */
export function triggerMatches(t: PlaybookTrigger, ev: TriggerEvent): boolean {
	if (t.type !== ev.type) return false;
	const s = ev.subject;
	if (t.type !== "risk_threshold" && severityRank(s.severity) < severityRank(t.minSeverity)) return false;
	switch (t.type) {
		case "detection":
			return !t.kinds.length || t.kinds.some((p) => kindMatches(p, s.kind));
		case "response_rule":
			return !t.responseTriggers.length || (!!s.responseTrigger && t.responseTriggers.includes(s.responseTrigger));
		case "ioc_match":
			return (s.confidence ?? 0) >= t.minConfidence;
		case "risk_threshold":
			return !!s.entity && s.entity.score >= t.threshold && (ev.previousScore ?? 0) < t.threshold && (!t.entityTypes.length || t.entityTypes.includes(s.entity.type));
		case "case_opened":
			return true;
	}
}

// ------------------------------------------------------------------ advance

const finish = (state: RunState, status: RunStatus, now: Date): RunState => ({ ...state, status, finishedAt: now });

/** The person who approved the latest approval step before `index`, or null. */
function approverBefore(steps: StepRecord[], index: number): string | null | undefined {
	for (let i = index - 1; i >= 0; i--) {
		if (steps[i].type !== "approval") continue;
		// An approval step skipped by its condition did not approve anything.
		if (steps[i].status === "approved" || (steps[i].status === "done" && steps[i].decidedByUserId)) return steps[i].decidedByUserId ?? null;
		if (steps[i].status === "skipped") continue;
		return null;
	}
	return undefined;
}

export async function advanceRun(run: EngineRun, playbook: EnginePlaybook, start: RunState, deps: EngineDeps): Promise<RunState> {
	let state: RunState = { ...start, steps: start.steps.map((s) => ({ ...s })), context: { ...start.context } };
	if (!playbook.enabled) {
		const now = deps.now();
		state.steps = state.steps.map((s, i) => (i >= state.stepIndex && (s.status === "pending" || s.status === "waiting_approval") ? { ...s, status: "skipped", reason: "playbook_disabled", finishedAt: now.toISOString() } : s));
		return finish(state, "cancelled", now);
	}

	for (let i = state.stepIndex; i < state.steps.length; i++) {
		const startedAt = deps.now();
		const step = state.steps[i];
		const record = (patch: Partial<StepRecord>) => {
			const finished = deps.now();
			state.steps[i] = { ...step, ...patch, startedAt: step.startedAt ?? startedAt.toISOString(), finishedAt: finished.toISOString(), durationMs: Math.max(0, finished.getTime() - startedAt.getTime()) };
		};
		const next = () => {
			state = { ...state, stepIndex: i + 1 };
		};

		// An approval already decided carries its decision; its condition was checked when it started waiting.
		const decided = step.type === "approval" && (step.status === "approved" || step.status === "denied");
		if (!decided && step.condition && !evaluateCondition(step.condition, run.subject, state.context)) {
			record({ status: "skipped", reason: "condition_false" });
			next();
			continue;
		}

		if (step.type === "stop") {
			record({ status: "stopped", reason: "stopped" });
			for (let j = i + 1; j < state.steps.length; j++) state.steps[j] = { ...state.steps[j], status: "skipped", reason: "stopped" };
			return finish({ ...state, stepIndex: state.steps.length }, "succeeded", deps.now());
		}

		if (step.type === "approval") {
			if (run.dryRun) {
				record({ status: "dry_run", reason: "approval_required" });
				next();
				continue;
			}
			if (step.status === "denied") return finish({ ...state, stepIndex: i }, "denied", deps.now());
			if (step.status === "approved") {
				next();
				continue;
			}
			state.steps[i] = { ...step, status: "waiting_approval", startedAt: startedAt.toISOString() };
			return { ...state, stepIndex: i, status: "waiting_approval", approvalRequestedAt: startedAt };
		}

		const destructive = isDestructive(step.type);
		if (run.dryRun && !(READ_ONLY_STEPS as readonly string[]).includes(step.type)) {
			const approver = destructive ? approverBefore(state.steps, i) : null;
			record({ status: "dry_run", ...(destructive && approver === undefined && !step.auto ? { reason: "approval_required" } : {}) });
			next();
			continue;
		}

		let actorUserId: string | null = playbook.updatedByUserId || playbook.createdByUserId;
		if (destructive) {
			const approver = approverBefore(state.steps, i);
			if (approver) actorUserId = approver;
			else {
				const auto =
					step.auto === true &&
					approver === undefined &&
					(await deps.allowAutoContain(playbook.organisationId).catch(() => false)) &&
					!(await deps.fourEyes(playbook.organisationId).catch(() => true));
				if (!auto) {
					record({ status: "failed", reason: "approval_required" });
					return finish({ ...state, stepIndex: i }, "failed", deps.now());
				}
			}
			const allowed = !!actorUserId && (await deps.mayContain(actorUserId, playbook.databaseConfigId, step.type).catch(() => false));
			if (!allowed) {
				record({ status: "failed", reason: "authority_lapsed" });
				return finish({ ...state, stepIndex: i }, "failed", deps.now());
			}
			if (!(await deps.takeContainmentSlot(playbook, startedAt).catch(() => false))) {
				record({ status: "skipped", reason: "rate_capped" });
				next();
				continue;
			}
		}

		let outcome: StepOutcome;
		try {
			outcome = await deps.actions[step.type as keyof StepActions]({ playbook, run, step, index: i, context: state.context, actorUserId, now: startedAt });
		} catch {
			outcome = { status: "failed", reason: "error" };
		}
		if (outcome.context) state.context = { ...state.context, ...outcome.context };
		record({ status: outcome.status, reason: outcome.reason, detail: outcome.detail });
		if (outcome.status === "failed") return finish({ ...state, stepIndex: i }, "failed", deps.now());
		next();
	}
	return finish(state, "succeeded", deps.now());
}

/** Marks the waiting approval decided. Null when the run is not waiting on an approval. */
export function decideApproval(state: RunState, decision: "approve" | "deny", by: { userId: string; email?: string | null }, comment: string, now: Date): RunState | null {
	if (state.status !== "waiting_approval") return null;
	const step = state.steps[state.stepIndex];
	if (!step || step.type !== "approval" || step.status !== "waiting_approval") return null;
	const steps = state.steps.map((s) => ({ ...s }));
	const started = step.startedAt ? new Date(step.startedAt).getTime() : now.getTime();
	steps[state.stepIndex] = {
		...step,
		status: decision === "approve" ? "approved" : "denied",
		decidedByUserId: by.userId,
		...(by.email ? { decidedByEmail: by.email } : {}),
		decidedAt: now.toISOString(),
		finishedAt: now.toISOString(),
		durationMs: Math.max(0, now.getTime() - started),
		...(comment ? { comment: comment.slice(0, PLAYBOOK_LIMITS.comment) } : {}),
	};
	if (decision === "deny") {
		for (let i = state.stepIndex + 1; i < steps.length; i++) if (steps[i].status === "pending") steps[i] = { ...steps[i], status: "skipped", reason: "denied" };
		return { ...state, steps, status: "denied", finishedAt: now, approvalRequestedAt: null };
	}
	return { ...state, steps, status: "queued", approvalRequestedAt: null };
}

/** Expires a run whose approval waited longer than approvalHours. Null when it has not. */
export function expireIfStale(state: RunState, now: Date): RunState | null {
	if (state.status !== "waiting_approval" || !state.approvalRequestedAt) return null;
	if (now.getTime() - state.approvalRequestedAt.getTime() < PLAYBOOK_LIMITS.approvalHours * 3_600_000) return null;
	const steps = state.steps.map((s, i) => (i === state.stepIndex ? { ...s, status: "expired" as const, finishedAt: now.toISOString() } : i > state.stepIndex && s.status === "pending" ? { ...s, status: "skipped" as const, reason: "expired" } : s));
	return { ...state, steps, status: "expired", finishedAt: now };
}

/** A new run's starting state. */
export const initialState = (steps: readonly StepRecord[] | readonly import("./shared").PlaybookStep[]): RunState => ({
	status: "queued",
	steps: steps.map((s) => ({ ...s, status: "pending" as const })),
	stepIndex: 0,
	context: {},
	approvalRequestedAt: null,
	finishedAt: null,
});
