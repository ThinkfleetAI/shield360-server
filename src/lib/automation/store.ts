import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { writeAuditEvent } from "@/lib/audit/record";
import { AlertError, alertScope, type AlertScope } from "@/lib/alerts/scope";
import { decideStep } from "@/lib/automation/engine";
import { processAutomationRuns, saveRunState, stateOf } from "@/lib/automation/runner";
import {
	AUTOMATION_ID,
	AUTOMATION_LIMITS,
	hasAutoRemediation,
	REMEDIATION_ACCESS,
	isRunStatus,
	parseWorkflowInput,
	readConditions,
	readSteps,
	readTrigger,
	type AutomationEvent,
	type ChannelOption,
	type RunList,
	type RunSubject,
	type RunView,
	type StepRecord,
	type WorkflowInput,
	type WorkflowList,
	type WorkflowView,
} from "@/lib/automation/shared";

// SHIELD: automation workflows — what the routes read and change. Every read
// and write names the caller's organisation, project and environment
// (database config), so an id from elsewhere is a 404. Every change, decision
// and remediation is audited; nothing secret is stored or returned (steps
// hold channel ids, never a URL or signing secret).

export type AutomationScope = AlertScope & {
	permissions: Set<string>;
	canApprove: boolean;
	canManageAutomation: boolean;
};

/** The caller placed like an alerts request, with what they may do here. Presentation and the checks below; the route checks first. */
export async function automationScope(request: Request): Promise<AutomationScope> {
	const scope = await alertScope(request);
	const { allows, currentPrincipal } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal(request);
	const permissions = principal?.permissions ?? new Set<string>();
	const auditor = !!principal?.auditor;
	return {
		...scope,
		permissions,
		canManageAutomation: !auditor && allows(permissions, "automation.manage"),
		canApprove: !auditor && allows(permissions, "automation.approve"),
	};
}

const inScope = (s: Pick<AlertScope, "organisationId" | "projectId" | "databaseConfigId">) => ({ organisationId: s.organisationId, projectId: s.projectId, databaseConfigId: s.databaseConfigId });
const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

type WorkflowRow = NonNullable<Awaited<ReturnType<typeof prisma.automationWorkflow.findFirst>>>;
type RunRow = NonNullable<Awaited<ReturnType<typeof prisma.automationRun.findFirst>>>;

export function toWorkflowView(row: WorkflowRow): WorkflowView {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		enabled: row.enabled,
		dryRun: row.dryRun,
		trigger: readTrigger(row.trigger),
		conditions: readConditions(row.conditions),
		steps: readSteps(row.steps),
		maxRunsPerHour: row.maxRunsPerHour,
		remediationsPerHour: row.remediationsPerHour,
		autoApproved: !!row.autoApprovedByUserId,
		suppressedRuns: row.suppressedRuns,
		lastRunAt: iso(row.lastRunAt),
		updatedAt: row.updatedAt.toISOString(),
	};
}

/** A step as anyone who may read workflows sees it: who decided by email, never by id. */
const publicStep = (s: StepRecord): StepRecord => {
	const { decidedByUserId: _id, ...rest } = s;
	void _id;
	return rest;
};

export function toRunView(row: RunRow, workflowName: string): RunView {
	return {
		id: row.id,
		workflowId: row.workflowId,
		workflowName,
		event: row.event as AutomationEvent,
		subject: row.subject as unknown as RunSubject,
		status: isRunStatus(row.status) ? row.status : "failed",
		dryRun: row.dryRun,
		steps: (Array.isArray(row.steps) ? (row.steps as unknown as StepRecord[]) : []).map(publicStep),
		stepIndex: row.stepIndex,
		depth: row.depth,
		approvalRequestedAt: iso(row.approvalRequestedAt),
		createdAt: row.createdAt.toISOString(),
		finishedAt: iso(row.finishedAt),
	};
}

async function audit(scope: AutomationScope, action: string, targetId: string, metadata: Record<string, unknown> = {}, targetType = "automation_workflow") {
	await writeAuditEvent(
		{ category: "change", action, outcome: "success", targetType, targetId, metadata: { projectId: scope.projectId, ...metadata } },
		{ actorType: "user", actorId: scope.userId, actorEmail: scope.email, organisationId: scope.organisationId, databaseConfigId: scope.databaseConfigId }
	).catch((err) => consoleLog(`Automation audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
}

async function channelOptions(organisationId: string): Promise<ChannelOption[]> {
	const rows = await prisma.alertChannel.findMany({ where: { organisationId }, select: { id: true, name: true, type: true, enabled: true }, orderBy: { name: "asc" }, take: 200 });
	return rows;
}

async function fourEyesOn(organisationId: string): Promise<boolean> {
	const { getChangeControl } = await import("@/lib/platform/change-control/settings");
	return (await getChangeControl(organisationId)).requireApproval;
}

export async function listWorkflows(scope: AutomationScope, now = new Date()): Promise<WorkflowList> {
	const day = new Date(now.getTime() - 24 * 3_600_000);
	const runs = { organisationId: scope.organisationId, projectId: scope.projectId, databaseConfigId: scope.databaseConfigId };
	const [rows, awaitingApproval, failed24h, runs24h, channels, fourEyes] = await Promise.all([
		prisma.automationWorkflow.findMany({ where: inScope(scope), orderBy: { createdAt: "asc" }, take: AUTOMATION_LIMITS.maxWorkflows }),
		prisma.automationRun.count({ where: { ...runs, status: "waiting_approval" } }),
		prisma.automationRun.count({ where: { ...runs, status: "failed", createdAt: { gte: day } } }),
		prisma.automationRun.count({ where: { ...runs, createdAt: { gte: day } } }),
		channelOptions(scope.organisationId),
		fourEyesOn(scope.organisationId).catch(() => false),
	]);
	return {
		items: rows.map(toWorkflowView),
		counts: { workflows: rows.length, enabled: rows.filter((r) => r.enabled).length, awaitingApproval, failed24h, runs24h },
		channels,
		canManage: scope.canManageAutomation,
		canApprove: scope.canApprove,
		fourEyes,
	};
}

async function findWorkflow(scope: AutomationScope, id: unknown): Promise<WorkflowRow> {
	if (typeof id !== "string" || !AUTOMATION_ID.test(id)) throw new AlertError(getMessage().AUTOMATION_NOT_FOUND, 404);
	const row = await prisma.automationWorkflow.findFirst({ where: { id, ...inScope(scope) } });
	if (!row) throw new AlertError(getMessage().AUTOMATION_NOT_FOUND, 404);
	return row;
}

export async function getWorkflow(scope: AutomationScope, id: unknown): Promise<WorkflowView> {
	return toWorkflowView(await findWorkflow(scope, id));
}

/**
 * The checks a parse cannot make: every channel a step names is the
 * organisation's (a webhook step's a webhook), and a remediation marked
 * automatic is set by someone who may approve, with four-eyes off.
 */
async function checkInput(scope: AutomationScope, input: WorkflowInput): Promise<void> {
	const m = getMessage();
	const ids = Array.from(new Set(input.steps.map((s) => s.channelId).filter((id): id is string => !!id)));
	const channels = ids.length ? await prisma.alertChannel.findMany({ where: { id: { in: ids }, organisationId: scope.organisationId }, select: { id: true, type: true } }) : [];
	const byId = new Map(channels.map((c) => [c.id, c.type]));
	for (const [i, step] of input.steps.entries()) {
		if (!step.channelId) continue;
		const type = byId.get(step.channelId);
		if (!type) throw new AlertError(m.AUTOMATION_INVALID_STEP_CHANNEL(i + 1), 400);
		if (step.type === "webhook" && type !== "webhook") throw new AlertError(m.AUTOMATION_INVALID_STEP_WEBHOOK(i + 1), 400);
	}
	if (hasAutoRemediation(input.steps)) {
		if (!scope.canApprove) throw new AlertError(m.AUTOMATION_AUTO_NEEDS_APPROVER, 403);
		if (await fourEyesOn(scope.organisationId)) throw new AlertError(m.AUTOMATION_AUTO_FOUR_EYES, 400);
	}
}

const rowData = (input: WorkflowInput) => ({
	name: input.name,
	description: input.description,
	enabled: input.enabled,
	dryRun: input.dryRun,
	trigger: input.trigger as unknown as Prisma.InputJsonValue,
	conditions: input.conditions as unknown as Prisma.InputJsonValue,
	steps: input.steps as unknown as Prisma.InputJsonValue,
	maxRunsPerHour: input.maxRunsPerHour,
	remediationsPerHour: input.remediationsPerHour,
});

const summaryOf = (input: WorkflowInput) => ({
	name: input.name,
	enabled: input.enabled,
	dryRun: input.dryRun,
	trigger: input.trigger.type,
	events: input.trigger.events,
	steps: input.steps.map((s) => s.type),
	autoRemediation: hasAutoRemediation(input.steps),
});

export async function createWorkflow(scope: AutomationScope, body: unknown): Promise<WorkflowView> {
	const [err, input] = parseWorkflowInput(body);
	if (err || !input) throw new AlertError(err || getMessage().MALFORMED_INPUTS, 400);
	await checkInput(scope, input);
	const count = await prisma.automationWorkflow.count({ where: inScope(scope) });
	if (count >= AUTOMATION_LIMITS.maxWorkflows) throw new AlertError(getMessage().AUTOMATION_TOO_MANY(AUTOMATION_LIMITS.maxWorkflows), 409);
	const row = await prisma.automationWorkflow.create({
		data: {
			...inScope(scope),
			...rowData(input),
			autoApprovedByUserId: hasAutoRemediation(input.steps) ? scope.userId : null,
			createdByUserId: scope.userId,
			updatedByUserId: scope.userId,
		},
	});
	await audit(scope, "automation.workflow.create", row.id, summaryOf(input));
	return toWorkflowView(row);
}

export async function updateWorkflow(scope: AutomationScope, id: unknown, body: unknown): Promise<WorkflowView> {
	const before = await findWorkflow(scope, id);
	const [err, input] = parseWorkflowInput(body);
	if (err || !input) throw new AlertError(err || getMessage().MALFORMED_INPUTS, 400);
	await checkInput(scope, input);
	// Whoever saves automatic remediations is the person they act as.
	const r = await prisma.automationWorkflow.updateMany({
		where: { id: before.id, ...inScope(scope) },
		data: { ...rowData(input), autoApprovedByUserId: hasAutoRemediation(input.steps) ? scope.userId : null, updatedByUserId: scope.userId },
	});
	if (!r.count) throw new AlertError(getMessage().AUTOMATION_NOT_FOUND, 404);
	await audit(scope, "automation.workflow.update", before.id, summaryOf(input));
	return toWorkflowView(await findWorkflow(scope, before.id));
}

export async function deleteWorkflow(scope: AutomationScope, id: unknown): Promise<{ id: string }> {
	const row = await findWorkflow(scope, id);
	await prisma.automationWorkflow.deleteMany({ where: { id: row.id, ...inScope(scope) } });
	await audit(scope, "automation.workflow.delete", row.id, { name: row.name });
	return { id: row.id };
}

// ------------------------------------------------------------------ runs

export async function listRuns(scope: AutomationScope, filters: { status?: string | null; workflowId?: string | null }): Promise<RunList> {
	const m = getMessage();
	const status = filters.status || null;
	if (status && !isRunStatus(status)) throw new AlertError(m.AUTOMATION_INVALID_STATUS, 400);
	const workflowId = filters.workflowId || null;
	if (workflowId && !AUTOMATION_ID.test(workflowId)) throw new AlertError(m.AUTOMATION_INVALID_ID, 400);
	const rows = await prisma.automationRun.findMany({
		where: { ...inScope(scope), ...(status ? { status } : {}), ...(workflowId ? { workflowId } : {}) },
		orderBy: { createdAt: "desc" },
		take: AUTOMATION_LIMITS.listedRuns,
		include: { workflow: { select: { name: true } } },
	});
	return { items: rows.map((r) => toRunView(r, r.workflow.name)), canApprove: scope.canApprove };
}

async function findRun(scope: AutomationScope, id: unknown) {
	if (typeof id !== "string" || !AUTOMATION_ID.test(id)) throw new AlertError(getMessage().AUTOMATION_RUN_NOT_FOUND, 404);
	const row = await prisma.automationRun.findFirst({ where: { id, ...inScope(scope) }, include: { workflow: { select: { name: true, updatedByUserId: true, createdByUserId: true } } } });
	if (!row) throw new AlertError(getMessage().AUTOMATION_RUN_NOT_FOUND, 404);
	return row;
}

export async function getRun(scope: AutomationScope, id: unknown): Promise<RunView & { canApprove: boolean }> {
	const row = await findRun(scope, id);
	return { ...toRunView(row, row.workflow.name), canApprove: scope.canApprove };
}

export type Decision = { decision: "approve" | "deny"; comment: string };

export function parseDecision(body: unknown): [string | null, Decision | null] {
	const m = getMessage();
	if (!body || typeof body !== "object" || Array.isArray(body)) return [m.MALFORMED_INPUTS, null];
	const raw = body as Record<string, unknown>;
	if (raw.decision !== "approve" && raw.decision !== "deny") return [m.AUTOMATION_INVALID_DECISION, null];
	const comment = raw.comment === undefined || raw.comment === null ? "" : typeof raw.comment === "string" ? raw.comment.trim() : null;
	if (comment === null || comment.length > AUTOMATION_LIMITS.maxComment) return [m.AUTOMATION_INVALID_COMMENT(AUTOMATION_LIMITS.maxComment), null];
	return [null, { decision: raw.decision, comment }];
}

/**
 * Approves or denies the remediation a run waits on. The approver needs the
 * approve permission, and to approve also the permission to take that action
 * by hand. With four-eyes on, the workflow's last editor cannot approve its
 * remediations. An approved run continues at once.
 */
export async function decideRun(scope: AutomationScope, id: unknown, body: unknown, now = new Date()): Promise<RunView> {
	const m = getMessage();
	const [err, decision] = parseDecision(body);
	if (err || !decision) throw new AlertError(err || m.MALFORMED_INPUTS, 400);
	const row = await findRun(scope, id);
	const state = stateOf(row);
	const step = state.steps[state.stepIndex];
	if (state.status !== "waiting_approval" || !step || step.status !== "waiting_approval") throw new AlertError(m.AUTOMATION_NOT_WAITING, 409);
	if (decision.decision === "approve") {
		const needed = REMEDIATION_ACCESS[step.type];
		const { allows } = await import("@/lib/rbac/permissions");
		if (!needed || !allows(scope.permissions, needed)) throw new AlertError(m.AUTOMATION_APPROVER_LACKS, 403);
		const editor = row.workflow.updatedByUserId || row.workflow.createdByUserId;
		if (editor === scope.userId && (await fourEyesOn(scope.organisationId))) throw new AlertError(m.AUTOMATION_FOUR_EYES_SELF, 403);
	}
	const next = decideStep(state, decision.decision, { userId: scope.userId, email: scope.email }, decision.comment, now);
	if (!next || !(await saveRunState(row.id, "waiting_approval", next))) throw new AlertError(m.AUTOMATION_NOT_WAITING, 409);
	await audit(scope, decision.decision === "approve" ? "automation.run.approve" : "automation.run.deny", row.id, { workflowId: row.workflowId, step: state.stepIndex + 1, stepType: step.type, comment: !!decision.comment }, "automation_run");
	if (decision.decision === "approve") await processAutomationRuns({ runIds: [row.id] });
	const after = await findRun(scope, row.id);
	return toRunView(after, after.workflow.name);
}
