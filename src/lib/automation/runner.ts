import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { advanceRun, expireIfStale, type EngineDeps, type EngineRun, type EngineWorkflow, type RunState } from "@/lib/automation/engine";
import type { EnqueueDeps, EnqueueWorkflow, NewRun } from "@/lib/automation/enqueue";
import type { TriggerEvent } from "@/lib/automation/match";
import { liveApprovalNoticeDeps, sendApprovalNotice, type ApprovalNoticeDeps } from "@/lib/automation/approval-notice";
import { AUTOMATION_LIMITS, isRunStatus, readConditions, readSteps, readTrigger, type AutomationStepType, type RunSubject, type StepRecord } from "@/lib/automation/shared";

// SHIELD: automation workflows — the live engine: queued runs are claimed
// (a conditional lease, so two workers never work one run), moved forward and
// saved. Runs are worked out of band as soon as they are queued or approved
// (runSoon) and on the delivery job's minute tick, which is the retry path.
// A run that starts waiting for approval tells the people who may approve it
// (approval-notice.ts); the minute tick sends any notice that was missed and
// the reminder shortly before an approval expires.

const LEASE_MS = 2 * 60_000;
const BATCH = 20;
const HOUR_MS = 3_600_000;
const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";
const errorText = (err: unknown) => (err instanceof Error ? err.message.slice(0, 200) : "error");

/** Whether `userId` may take this remediation by hand in the environment: the same permission its own screen checks. */
async function mayRemediate(userId: string, databaseConfigId: string, type: AutomationStepType): Promise<boolean> {
	const { principalForBoundConfig, allows } = await import("@/lib/rbac/permissions");
	const principal = await principalForBoundConfig("user", userId, databaseConfigId);
	if (!principal || principal.auditor) return false;
	if (type === "contain_agent") {
		const { mayContain } = await import("@/lib/platform/detections/contain-access");
		return mayContain(principal);
	}
	if (type === "edge_block") return allows(principal.permissions, "collector.manage");
	return false;
}

async function fourEyes(organisationId: string): Promise<boolean> {
	const { getChangeControl } = await import("@/lib/platform/change-control/settings");
	return (await getChangeControl(organisationId)).requireApproval;
}

/** One remediation of this hour's window, or a new window; false at the cap. */
async function takeRemediationSlot(workflow: EngineWorkflow, now: Date): Promise<boolean> {
	const hourAgo = new Date(now.getTime() - HOUR_MS);
	const same = await prisma.automationWorkflow.updateMany({
		where: { id: workflow.id, remediationWindowAt: { gt: hourAgo }, remediationCount: { lt: workflow.remediationsPerHour } },
		data: { remediationCount: { increment: 1 } },
	});
	if (same.count) return true;
	const fresh = await prisma.automationWorkflow.updateMany({
		where: { id: workflow.id, OR: [{ remediationWindowAt: null }, { remediationWindowAt: { lte: hourAgo } }] },
		data: { remediationWindowAt: now, remediationCount: 1 },
	});
	return fresh.count > 0;
}

/**
 * The enabled maintenance window of the project covering a trigger (its alert's
 * rule and kind, or "problem"), as the alert inbox applies them; null when none.
 */
async function windowCovering(organisationId: string, projectId: string, target: { ruleId: string | null; kind: string; severity: string }, now: Date) {
	const { loadWindows } = await import("@/lib/alerts/holds");
	const { holdingWindow } = await import("@/lib/alerts/maintenance");
	const window = holdingWindow(await loadWindows(organisationId, [projectId]), target, now);
	return window ? { id: window.id, name: window.name } : null;
}

async function runMaintenanceWindow(workflow: EngineWorkflow, run: EngineRun, now: Date) {
	let ruleId: string | null = null;
	if (run.subject.type === "alert") {
		const alert = await prisma.alertEvent.findFirst({ where: { id: run.subject.id, organisationId: workflow.organisationId }, select: { ruleId: true } });
		ruleId = alert?.ruleId ?? null;
	}
	return windowCovering(workflow.organisationId, workflow.projectId, { ruleId, kind: run.subject.kind, severity: run.subject.severity }, now);
}

export async function liveEngineDeps(): Promise<EngineDeps> {
	const { liveStepActions } = await import("@/lib/automation/steps");
	return { actions: liveStepActions, fourEyes, mayRemediate, takeRemediationSlot, maintenanceWindow: runMaintenanceWindow, now: () => new Date() };
}

type RunRow = NonNullable<Awaited<ReturnType<typeof prisma.automationRun.findFirst>>>;

export function stateOf(row: RunRow): RunState {
	return {
		status: isRunStatus(row.status) ? row.status : "failed",
		steps: Array.isArray(row.steps) ? (row.steps as unknown as StepRecord[]) : [],
		stepIndex: row.stepIndex,
		attempts: row.attempts,
		nextAttemptAt: row.nextAttemptAt,
		approvalRequestedAt: row.approvalRequestedAt,
		finishedAt: row.finishedAt,
	};
}

const stateData = (s: RunState) => ({
	status: s.status,
	steps: s.steps as unknown as Prisma.InputJsonValue,
	stepIndex: s.stepIndex,
	attempts: s.attempts,
	nextAttemptAt: s.nextAttemptAt,
	approvalRequestedAt: s.approvalRequestedAt,
	finishedAt: s.finishedAt,
});

/** Saves a run's new state, only while it is in `from` (the lease, or the state it was decided in). */
export async function saveRunState(id: string, from: string, state: RunState): Promise<boolean> {
	// A run that starts waiting on a step is announced afresh (approval-notice.ts).
	const notice = state.status === "waiting_approval" && from !== "waiting_approval" ? { approvalNoticeAt: null, approvalReminderAt: null } : {};
	const r = await prisma.automationRun.updateMany({ where: { id, status: from }, data: { ...stateData(state), ...notice, lockedUntil: null } });
	return r.count > 0;
}

async function auditRun(workflow: EngineWorkflow, runId: string, action: string, metadata: Record<string, unknown> = {}) {
	const { writeAuditEvent } = await import("@/lib/audit/record");
	await writeAuditEvent(
		{ category: "change", action, outcome: "success", targetType: "automation_workflow", targetId: workflow.id, metadata: { projectId: workflow.projectId, runId, ...metadata } },
		{ actorType: "system", organisationId: workflow.organisationId, databaseConfigId: workflow.databaseConfigId }
	).catch(() => undefined);
}

async function workOne(row: RunRow, deps: EngineDeps, notices: ApprovalNoticeDeps): Promise<void> {
	const wf = await prisma.automationWorkflow.findFirst({ where: { id: row.workflowId, organisationId: row.organisationId } });
	if (!wf) return;
	const workflow: EngineWorkflow = {
		id: wf.id,
		name: wf.name,
		organisationId: wf.organisationId,
		projectId: wf.projectId,
		databaseConfigId: wf.databaseConfigId,
		enabled: wf.enabled,
		remediationsPerHour: wf.remediationsPerHour,
		autoApprovedByUserId: wf.autoApprovedByUserId,
		updatedByUserId: wf.updatedByUserId,
		createdByUserId: wf.createdByUserId,
	};
	const run: EngineRun = { id: row.id, event: row.event, subject: row.subject as unknown as RunSubject, dryRun: row.dryRun, depth: row.depth };
	let next: RunState;
	try {
		next = await advanceRun(run, workflow, stateOf(row), deps);
	} catch (err) {
		consoleLog(`Automation run ${row.id} failed: ${errorText(err)}`);
		next = { ...stateOf(row), status: "failed", finishedAt: new Date() };
	}
	const saved = await saveRunState(row.id, "running", next);
	if (next.status === "waiting_approval") {
		await auditRun(workflow, row.id, "automation.run.approval_requested", { step: next.stepIndex + 1 });
		if (saved) await sendApprovalNotice(row.id, "request", notices);
	}
}

/**
 * Notices the immediate send missed (a worker that stopped between saving and
 * sending, or runs waiting before notices existed), and reminders for
 * approvals that expire within reminderHours. Each is claimed, so never twice.
 */
async function sweepApprovalNotices(now: Date, notices: ApprovalNoticeDeps): Promise<number> {
	const L = AUTOMATION_LIMITS;
	const live = { gt: new Date(now.getTime() - L.approvalHours * HOUR_MS) };
	const missed = await prisma.automationRun.findMany({
		where: { status: "waiting_approval", approvalNoticeAt: null, approvalRequestedAt: live },
		select: { id: true },
		orderBy: { approvalRequestedAt: "asc" },
		take: BATCH,
	});
	const due = await prisma.automationRun.findMany({
		where: {
			status: "waiting_approval",
			approvalNoticeAt: { not: null },
			approvalReminderAt: null,
			approvalRequestedAt: { ...live, lte: new Date(now.getTime() - (L.approvalHours - L.reminderHours) * HOUR_MS) },
		},
		select: { id: true },
		orderBy: { approvalRequestedAt: "asc" },
		take: BATCH,
	});
	let sent = 0;
	for (const r of missed) if ((await sendApprovalNotice(r.id, "request", notices)).sent) sent++;
	for (const r of due) if ((await sendApprovalNotice(r.id, "reminder", notices)).sent) sent++;
	return sent;
}

/** Claims and works due runs (or just `runIds`), and expires stale approvals. Never throws. */
export async function processAutomationRuns(
	options: { runIds?: string[]; limit?: number; deps?: EngineDeps; notices?: ApprovalNoticeDeps } = {}
): Promise<{ worked: number; expired: number; notices: number }> {
	const summary = { worked: 0, expired: 0, notices: 0 };
	try {
		const now = new Date();
		const deps = options.deps ?? (await liveEngineDeps());
		const notices = options.notices ?? liveApprovalNoticeDeps;

		if (!options.runIds) {
			const stale = await prisma.automationRun.findMany({
				where: { status: "waiting_approval", approvalRequestedAt: { lte: new Date(now.getTime() - AUTOMATION_LIMITS.approvalHours * HOUR_MS) } },
				take: BATCH,
			});
			for (const row of stale) {
				const expired = expireIfStale(stateOf(row), now);
				if (expired && (await saveRunState(row.id, "waiting_approval", expired))) summary.expired++;
			}
			summary.notices = await sweepApprovalNotices(now, notices);
		}

		const due = await prisma.automationRun.findMany({
			where: {
				...(options.runIds ? { id: { in: options.runIds.slice(0, BATCH) } } : {}),
				OR: [
					{ status: "queued", OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
					// A worker that died mid-run: its lease ran out.
					{ status: "running", lockedUntil: { lt: now } },
				],
			},
			orderBy: { createdAt: "asc" },
			take: options.limit ?? BATCH,
		});
		for (const row of due) {
			const claimed = await prisma.automationRun.updateMany({
				where: { id: row.id, status: row.status, ...(row.status === "running" ? { lockedUntil: { lt: now } } : {}) },
				data: { status: "running", lockedUntil: new Date(now.getTime() + LEASE_MS) },
			});
			if (!claimed.count) continue;
			await workOne(row, deps, notices);
			summary.worked++;
		}
	} catch (err) {
		consoleLog(`Automation runs not worked: ${errorText(err)}`);
	}
	return summary;
}

// ----------------------------------------------------------- out of band

let pending = false;

/** Works queued runs soon, without waiting. Off under Jest; the minute job is the retry path. */
export function runSoon(env: Record<string, string | undefined> = process.env): void {
	if (env.NODE_ENV === "test" || pending) return;
	pending = true;
	setImmediate(() => {
		pending = false;
		void processAutomationRuns().catch(() => undefined);
	});
}

// --------------------------------------------------------------- enqueue

export const liveEnqueueDeps: EnqueueDeps = {
	async workflows(ev: TriggerEvent): Promise<EnqueueWorkflow[]> {
		const rows = await prisma.automationWorkflow.findMany({
			where: {
				organisationId: ev.organisationId,
				projectId: ev.projectId,
				enabled: true,
				...(ev.databaseConfigId ? { databaseConfigId: ev.databaseConfigId } : {}),
			},
			select: { id: true, organisationId: true, projectId: true, databaseConfigId: true, dryRun: true, maxRunsPerHour: true, trigger: true, conditions: true, steps: true },
			take: AUTOMATION_LIMITS.maxWorkflows * 4,
		});
		return rows.map((r) => ({ ...r, trigger: readTrigger(r.trigger), conditions: readConditions(r.conditions), steps: readSteps(r.steps) }));
	},
	runsSince: (workflowId, since, held = false) =>
		prisma.automationRun.count({ where: { workflowId, createdAt: { gte: since }, maintenanceWindowId: held ? { not: null } : null } }),
	maintenanceWindow: (ev, now) =>
		windowCovering(ev.organisationId, ev.projectId, { ruleId: ev.ruleId ?? null, kind: ev.subject.kind, severity: ev.subject.severity }, now),
	async createRun(run: NewRun) {
		try {
			await prisma.automationRun.create({
				data: {
					...run,
					subject: run.subject as unknown as Prisma.InputJsonValue,
					steps: run.steps as unknown as Prisma.InputJsonValue,
					status: run.status ?? "queued",
				},
			});
			await prisma.automationWorkflow.update({ where: { id: run.workflowId }, data: { lastRunAt: new Date() } }).catch(() => undefined);
			return true;
		} catch (err) {
			if (isUniqueViolation(err)) return false;
			throw err;
		}
	},
	async suppressed(workflowId, now) {
		await prisma.automationWorkflow.update({ where: { id: workflowId }, data: { suppressedRuns: { increment: 1 }, lastSuppressedAt: now } });
	},
};

/** Deletes finished runs older than retentionDays. */
export async function purgeAutomationRuns(now = new Date()): Promise<number> {
	const before = new Date(now.getTime() - AUTOMATION_LIMITS.retentionDays * 24 * HOUR_MS);
	const r = await prisma.automationRun.deleteMany({ where: { status: { in: ["succeeded", "failed", "denied", "expired", "cancelled"] }, createdAt: { lt: before } } });
	return r.count;
}
