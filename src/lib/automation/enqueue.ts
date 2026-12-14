import { conditionsMatch, eventKeyOf, triggerMatches, type TriggerEvent } from "@/lib/automation/match";
import type { RunOrigin } from "@/lib/automation/context";
import getMessage from "@/constants/messages";
import { AUTOMATION_LIMITS, type RunStatus, type StepRecord, type WorkflowConditions, type WorkflowStep, type WorkflowTrigger } from "@/lib/automation/shared";

// SHIELD: automation workflows — turning an event into runs. For every enabled
// workflow of the event's project and environment whose trigger and
// conditions match, one run is queued, unless:
//
//   loop       the event was raised by this workflow's own step, or by a run
//              already maxDepth deep (its actions trigger nothing);
//   capped     the workflow already started maxRunsPerHour runs in the last
//              hour (counted on the workflow, not run);
//   duplicate  a run for this workflow and event key exists (a retried or
//              re-raised trigger): the unique key refuses the second.
//   held       a maintenance window covering the trigger is on: the run is
//              recorded as cancelled, every step skipped with the window's
//              name, and nothing runs. Held runs have their own hourly cap and
//              never count toward the workflow's.
//
// Queueing is all that happens here; the runs are worked by the engine, out
// of band and on the delivery job's minute tick.

const HOUR_MS = 3_600_000;

export type EnqueueWorkflow = {
	id: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	dryRun: boolean;
	maxRunsPerHour: number;
	trigger: WorkflowTrigger;
	conditions: WorkflowConditions;
	steps: WorkflowStep[];
};

export type NewRun = {
	workflowId: string;
	organisationId: string;
	projectId: string;
	databaseConfigId: string;
	eventKey: string;
	event: TriggerEvent["event"];
	subject: TriggerEvent["subject"];
	dryRun: boolean;
	steps: StepRecord[];
	originRunId: string | null;
	depth: number;
	/** Set only on a run held by a maintenance window: it is recorded finished. */
	status?: RunStatus;
	finishedAt?: Date | null;
	maintenanceWindowId?: string | null;
};

export type EnqueueDeps = {
	/** Enabled workflows of the event's organisation and project, in its environment (any of the project's, for a project-wide alert). */
	workflows(ev: TriggerEvent): Promise<EnqueueWorkflow[]>;
	/** Runs the workflow started since then; with `held`, the runs a maintenance window held instead. */
	runsSince(workflowId: string, since: Date, held?: boolean): Promise<number>;
	/** The maintenance window covering this event now, if any. */
	maintenanceWindow?(ev: TriggerEvent, now: Date): Promise<{ id: string; name: string } | null>;
	/** False when a run with this workflow and key already exists. */
	createRun(run: NewRun): Promise<boolean>;
	suppressed(workflowId: string, now: Date): Promise<void>;
};

export type EnqueueSummary = { matched: number; queued: number; duplicate: number; capped: number; loop: number; held: number };

export async function enqueueWorkflowRuns(ev: TriggerEvent, origin: RunOrigin | null, deps: EnqueueDeps, now: Date): Promise<EnqueueSummary> {
	const summary: EnqueueSummary = { matched: 0, queued: 0, duplicate: 0, capped: 0, loop: 0, held: 0 };
	const workflows = await deps.workflows(ev);
	const eventKey = eventKeyOf(ev);
	// Looked up once, and only when a workflow matches.
	let window: { id: string; name: string } | null | undefined;
	for (const wf of workflows) {
		if (wf.organisationId !== ev.organisationId || wf.projectId !== ev.projectId) continue;
		if (ev.databaseConfigId && wf.databaseConfigId !== ev.databaseConfigId) continue;
		if (!triggerMatches(wf.trigger, ev) || !conditionsMatch(wf.conditions, ev)) continue;
		summary.matched++;
		if (origin && (origin.workflowId === wf.id || origin.depth >= AUTOMATION_LIMITS.maxDepth)) {
			summary.loop++;
			continue;
		}
		if (window === undefined) window = deps.maintenanceWindow ? await deps.maintenanceWindow(ev, now).catch(() => null) : null;
		if (window) {
			if ((await deps.runsSince(wf.id, new Date(now.getTime() - HOUR_MS), true)) >= wf.maxRunsPerHour) {
				summary.capped++;
				await deps.suppressed(wf.id, now);
				continue;
			}
			const detail = getMessage().AUTOMATION_DETAIL_MAINTENANCE(window.name.slice(0, 120));
			const created = await deps.createRun({
				workflowId: wf.id,
				organisationId: wf.organisationId,
				projectId: wf.projectId,
				databaseConfigId: wf.databaseConfigId,
				eventKey,
				event: ev.event,
				subject: ev.subject,
				dryRun: wf.dryRun,
				steps: wf.steps.map((s) => ({ ...s, status: "skipped", reason: "maintenance_window", detail, at: now.toISOString() })),
				originRunId: origin?.runId ?? null,
				depth: origin ? origin.depth + 1 : 0,
				status: "cancelled",
				finishedAt: now,
				maintenanceWindowId: window.id,
			});
			if (created) summary.held++;
			else summary.duplicate++;
			continue;
		}
		if ((await deps.runsSince(wf.id, new Date(now.getTime() - HOUR_MS))) >= wf.maxRunsPerHour) {
			summary.capped++;
			await deps.suppressed(wf.id, now);
			continue;
		}
		const created = await deps.createRun({
			workflowId: wf.id,
			organisationId: wf.organisationId,
			projectId: wf.projectId,
			databaseConfigId: wf.databaseConfigId,
			eventKey,
			event: ev.event,
			subject: ev.subject,
			dryRun: wf.dryRun,
			steps: wf.steps.map((s) => ({ ...s, status: "pending" })),
			originRunId: origin?.runId ?? null,
			depth: origin ? origin.depth + 1 : 0,
		});
		if (created) summary.queued++;
		else summary.duplicate++;
	}
	return summary;
}
