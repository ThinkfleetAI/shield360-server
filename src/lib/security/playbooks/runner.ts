import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { withPlaybookOrigin } from "./context";
import { advanceRun, expireIfStale, initialState, type EngineDeps, type EnginePlaybook, type EngineRun, type RunState, type StepActions } from "./engine";
import type { EnqueueDeps, NewRun } from "./enqueue";
import { isDestructive, isRunStatus, PLAYBOOK_LIMITS, readSteps, readTrigger, type RunContext, type RunSubject, type StepRecord, type StepType } from "./shared";

// SHIELD: SOAR playbooks — the live engine. Queued runs are claimed (a
// conditional lease, so two workers never work one run), moved forward and
// saved; they are worked out of band as soon as they are queued or approved
// (runSoon), and on the security automation tick (cron.ts), which also
// expires approvals that waited too long. Every step acts inside the run's
// origin (context.ts), so nothing it raises starts another run.

const LEASE_MS = 2 * 60_000;
const BATCH = 20;
const HOUR_MS = 3_600_000;
const isUniqueViolation = (err: unknown) => (err as { code?: string })?.code === "P2002";

/** Whether `userId` may take this action by hand in the environment: the permission its own screen checks. */
async function mayContain(userId: string, databaseConfigId: string, type: StepType): Promise<boolean> {
	if (!isDestructive(type)) return true;
	const { principalForBoundConfig, allows } = await import("@/lib/rbac/permissions");
	const principal = await principalForBoundConfig("user", userId, databaseConfigId);
	if (!principal || principal.auditor) return false;
	if (type === "contain_agent" || type === "revoke_agent_key") {
		const { mayContain: may } = await import("@/lib/platform/detections/contain-access");
		return may(principal);
	}
	return allows(principal.permissions, "collector.manage");
}

async function fourEyes(organisationId: string): Promise<boolean> {
	const { getChangeControl } = await import("@/lib/platform/change-control/settings");
	return (await getChangeControl(organisationId)).requireApproval;
}

export async function allowAutoContain(organisationId: string): Promise<boolean> {
	const row = await prisma.securityPlaybookSettings.findUnique({ where: { organisationId }, select: { allowAutoContain: true } });
	return !!row?.allowAutoContain;
}

/** One containment of this hour's window, or a new window; false at the cap. */
async function takeContainmentSlot(playbook: EnginePlaybook, now: Date): Promise<boolean> {
	const hourAgo = new Date(now.getTime() - HOUR_MS);
	const same = await prisma.securityPlaybook.updateMany({
		where: { id: playbook.id, containmentWindowAt: { gt: hourAgo }, containmentCount: { lt: playbook.containmentsPerHour } },
		data: { containmentCount: { increment: 1 } },
	});
	if (same.count) return true;
	const fresh = await prisma.securityPlaybook.updateMany({
		where: { id: playbook.id, OR: [{ containmentWindowAt: null }, { containmentWindowAt: { lte: hourAgo } }] },
		data: { containmentWindowAt: now, containmentCount: 1 },
	});
	return fresh.count > 0;
}

export async function liveEngineDeps(actions?: StepActions): Promise<EngineDeps> {
	const { liveStepActions } = await import("./steps");
	return { actions: actions ?? liveStepActions, fourEyes, allowAutoContain, mayContain, takeContainmentSlot, now: () => new Date() };
}

type RunRow = NonNullable<Awaited<ReturnType<typeof prisma.securityPlaybookRun.findFirst>>>;

export function stateOf(row: RunRow): RunState {
	return {
		status: isRunStatus(row.status) ? row.status : "failed",
		steps: Array.isArray(row.steps) ? (row.steps as unknown as StepRecord[]) : [],
		stepIndex: row.stepIndex,
		context: row.context && typeof row.context === "object" && !Array.isArray(row.context) ? (row.context as RunContext) : {},
		approvalRequestedAt: row.approvalRequestedAt,
		finishedAt: row.finishedAt,
	};
}

const stateData = (s: RunState) => ({
	status: s.status,
	steps: s.steps as unknown as Prisma.InputJsonValue,
	stepIndex: s.stepIndex,
	context: s.context as unknown as Prisma.InputJsonValue,
	approvalRequestedAt: s.approvalRequestedAt,
	finishedAt: s.finishedAt,
});

/** Saves a run's new state, only while it is in `from` (the lease, or the state it was decided in). */
export async function saveRunState(id: string, from: string, state: RunState): Promise<boolean> {
	const r = await prisma.securityPlaybookRun.updateMany({ where: { id, status: from }, data: { ...stateData(state), lockedUntil: null } });
	return r.count > 0;
}

export const enginePlaybookOf = (pb: NonNullable<Awaited<ReturnType<typeof prisma.securityPlaybook.findFirst>>>): EnginePlaybook => ({
	id: pb.id,
	name: pb.name,
	organisationId: pb.organisationId,
	projectId: pb.projectId,
	databaseConfigId: pb.databaseConfigId,
	enabled: pb.enabled,
	containmentsPerHour: pb.containmentsPerHour,
	updatedByUserId: pb.updatedByUserId,
	createdByUserId: pb.createdByUserId,
});

async function workOne(row: RunRow, deps: EngineDeps): Promise<RunState> {
	const pb = await prisma.securityPlaybook.findFirst({ where: { id: row.playbookId, databaseConfigId: row.databaseConfigId } });
	const run: EngineRun = { id: row.id, subject: row.subject as unknown as RunSubject, dryRun: row.dryRun };
	let next: RunState;
	if (!pb) next = { ...stateOf(row), status: "cancelled", finishedAt: new Date() };
	else {
		try {
			next = await withPlaybookOrigin({ playbookId: pb.id, runId: row.id }, () => advanceRun(run, enginePlaybookOf(pb), stateOf(row), deps));
		} catch (err) {
			consoleLog(`Playbook run ${row.id} failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
			next = { ...stateOf(row), status: "failed", finishedAt: new Date() };
		}
	}
	await saveRunState(row.id, "running", next);
	if (pb && next.status === "waiting_approval") {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{ category: "change", action: "playbook.run.approval_requested", outcome: "success", targetType: "security_playbook", targetId: pb.id, metadata: { runId: row.id, step: next.stepIndex + 1 } },
			{ actorType: "system", organisationId: pb.organisationId, databaseConfigId: pb.databaseConfigId }
		).catch(() => undefined);
	}
	return next;
}

/** Claims and works due runs (or just `runIds`), and expires stale approvals. Never throws. */
export async function processPlaybookRuns(options: { runIds?: string[]; deps?: EngineDeps; limit?: number } = {}): Promise<{ worked: number; expired: number }> {
	const summary = { worked: 0, expired: 0 };
	try {
		const now = new Date();
		const deps = options.deps ?? (await liveEngineDeps());
		if (!options.runIds) {
			const stale = await prisma.securityPlaybookRun.findMany({
				where: { status: "waiting_approval", approvalRequestedAt: { lte: new Date(now.getTime() - PLAYBOOK_LIMITS.approvalHours * HOUR_MS) } },
				take: BATCH,
			});
			for (const row of stale) {
				const expired = expireIfStale(stateOf(row), now);
				if (expired && (await saveRunState(row.id, "waiting_approval", expired))) summary.expired++;
			}
		}
		const due = await prisma.securityPlaybookRun.findMany({
			where: {
				...(options.runIds ? { id: { in: options.runIds.slice(0, BATCH) } } : {}),
				OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }],
			},
			orderBy: { createdAt: "asc" },
			take: options.limit ?? BATCH,
		});
		for (const row of due) {
			const claimed = await prisma.securityPlaybookRun.updateMany({
				where: { id: row.id, status: row.status, ...(row.status === "running" ? { lockedUntil: { lt: now } } : {}) },
				data: { status: "running", lockedUntil: new Date(now.getTime() + LEASE_MS) },
			});
			if (!claimed.count) continue;
			await workOne(row, deps);
			summary.worked++;
		}
	} catch (err) {
		consoleLog(`Playbook runs not worked: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
	return summary;
}

let pending = false;

/** Works queued runs soon, without waiting. Off under Jest; the minute tick is the retry path. */
export function runSoon(env: Record<string, string | undefined> = process.env): void {
	if (env.NODE_ENV === "test" || pending) return;
	pending = true;
	setImmediate(() => {
		pending = false;
		void processPlaybookRuns().catch(() => undefined);
	});
}

export const liveEnqueueDeps: EnqueueDeps = {
	async playbooks(databaseConfigId) {
		const rows = await prisma.securityPlaybook.findMany({
			where: { databaseConfigId, enabled: true },
			select: { id: true, organisationId: true, projectId: true, databaseConfigId: true, dryRun: true, maxRunsPerHour: true, trigger: true, steps: true },
			take: PLAYBOOK_LIMITS.playbooksPerEnvironment,
		});
		return rows.map((r) => ({ ...r, trigger: readTrigger(r.trigger), steps: readSteps(r.steps) }));
	},
	runsSince: (playbookId, since) => prisma.securityPlaybookRun.count({ where: { playbookId, createdAt: { gte: since } } }),
	async createRun(run: NewRun) {
		try {
			const state = initialState(run.steps);
			await prisma.securityPlaybookRun.create({
				data: {
					playbookId: run.playbookId,
					organisationId: run.organisationId,
					projectId: run.projectId,
					databaseConfigId: run.databaseConfigId,
					triggerKey: run.triggerKey,
					triggerType: run.triggerType,
					subject: run.subject as unknown as Prisma.InputJsonValue,
					dryRun: run.dryRun,
					steps: state.steps as unknown as Prisma.InputJsonValue,
					status: "queued",
				},
			});
			await prisma.securityPlaybook.update({ where: { id: run.playbookId }, data: { lastRunAt: new Date() } }).catch(() => undefined);
			return true;
		} catch (err) {
			if (isUniqueViolation(err)) return false;
			throw err;
		}
	},
	async suppressed(playbookId) {
		await prisma.securityPlaybook.update({ where: { id: playbookId }, data: { suppressedRuns: { increment: 1 } } }).catch(() => undefined);
	},
};

/** Deletes finished runs older than retentionDays. */
export async function purgePlaybookRuns(now = new Date()): Promise<number> {
	const before = new Date(now.getTime() - PLAYBOOK_LIMITS.retentionDays * 24 * HOUR_MS);
	const r = await prisma.securityPlaybookRun.deleteMany({ where: { status: { in: ["succeeded", "failed", "denied", "expired", "cancelled"] }, createdAt: { lt: before } } });
	return r.count;
}
