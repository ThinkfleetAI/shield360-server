import { randomUUID } from "crypto";
import prisma from "@/lib/prisma";
import { writeAuditEvent } from "@/lib/audit/record";
import { isValidTenantId, TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { purgeCapturedCredentials, type CredentialPurge } from "@/lib/platform/capture/credentials";
import { readCapturePolicy } from "@/lib/platform/capture/store";
import { EDGE_CAPTURES_TABLE } from "@/lib/platform/capture/table";
import { consoleLog } from "@/utils/log";

// SHIELD: content capture — retention of what was captured.
//
//   - The credential store: every run (the data retention purge cron, every
//     15 minutes) deletes each environment's rows not seen within its period,
//     and every row of an environment that no longer keeps credentials.
//   - Captured contents: each row expires with its environment's trace
//     period (the table's TTL). Turning capture off in an environment also
//     queues a purge (a retention_purge_job, claimed like the AI security
//     purges) that deletes its rows at once.

export const PURGE_TARGET_CAPTURES = EDGE_CAPTURES_TABLE;
const MAX_ATTEMPTS = 3;
const STALE_CLAIM_MS = 30 * 60_000;

/** The mutation that removes one environment's captured contents. */
export function capturePurgeQuery(tenantId: string): string {
	if (!isValidTenantId(tenantId)) throw new Error("Refusing a capture purge without a tenant.");
	return `ALTER TABLE ${EDGE_CAPTURES_TABLE} DELETE WHERE ${TENANT_COLUMN} = '${tenantId}'`;
}

/** Queues a purge of the captured contents of each environment that stopped capturing. */
export async function queueCapturePurges(databaseConfigIds: string[], userId: string | null): Promise<number> {
	for (const databaseConfigId of databaseConfigIds) {
		await prisma.retentionPurgeJob.create({ data: { databaseConfigId, target: PURGE_TARGET_CAPTURES, days: 0, requestedByUserId: userId } });
	}
	return databaseConfigIds.length;
}

type Exec = (query: string, databaseConfigId: string) => Promise<void>;

async function clickhouseExec(query: string, databaseConfigId: string): Promise<void> {
	const { dataCollector } = await import("@/lib/platform/common");
	const { err } = await (dataCollector as (p: { query: string }, t: "exec", id?: string) => Promise<{ err?: unknown }>)({ query }, "exec", databaseConfigId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse mutation failed");
}

async function audit(job: { id: string; databaseConfigId: string }, outcome: "success" | "failed", error?: string) {
	const config = await prisma.databaseConfig.findUnique({ where: { id: job.databaseConfigId }, select: { project: { select: { organisationId: true } } } }).catch(() => null);
	await writeAuditEvent(
		{
			category: "change",
			action: "data_retention.content_capture.purge",
			outcome,
			targetType: "retention_purge_job",
			targetId: job.id,
			metadata: { table: PURGE_TARGET_CAPTURES, ...(error ? { error: error.slice(0, 200) } : {}) },
		},
		{ actorType: "system", organisationId: config?.project?.organisationId, databaseConfigId: job.databaseConfigId }
	).catch(() => undefined);
}

export type CapturePurgeRun = { claimed: number; done: number; failed: number; credentials: CredentialPurge };

/** Runs due capture purges and the credential store's retention. Safe on several workers at once. */
export async function runCapturePurges(limit = 20, exec: Exec = clickhouseExec, worker: string = randomUUID()): Promise<CapturePurgeRun> {
	const run: CapturePurgeRun = { claimed: 0, done: 0, failed: 0, credentials: { environments: 0, deleted: 0 } };
	const stale = new Date(Date.now() - STALE_CLAIM_MS);
	const due = await prisma.retentionPurgeJob.findMany({
		where: { target: PURGE_TARGET_CAPTURES, OR: [{ status: "pending" }, { status: "running", claimedAt: { lt: stale } }, { status: "failed", attempts: { lt: MAX_ATTEMPTS } }] },
		orderBy: { createdAt: "asc" },
		take: limit,
		select: { id: true, status: true, claimedAt: true, databaseConfigId: true },
	});
	for (const job of due) {
		const claim = await prisma.retentionPurgeJob.updateMany({
			where: { id: job.id, status: job.status, claimedAt: job.claimedAt },
			data: { status: "running", claimedBy: worker, claimedAt: new Date(), attempts: { increment: 1 } },
		});
		if (claim.count !== 1) continue;
		run.claimed++;
		try {
			await exec(capturePurgeQuery(job.databaseConfigId), job.databaseConfigId);
			await prisma.retentionPurgeJob.update({ where: { id: job.id }, data: { status: "done", finishedAt: new Date(), error: null } });
			await audit(job, "success");
			run.done++;
		} catch (err) {
			const message = err instanceof Error ? err.message : "failed";
			await prisma.retentionPurgeJob.update({ where: { id: job.id }, data: { status: "failed", error: message.slice(0, 500) } }).catch(() => undefined);
			await audit(job, "failed", message);
			consoleLog(`Content capture purge ${job.id} failed: ${message.slice(0, 200)}`);
			run.failed++;
		}
	}
	try {
		run.credentials = await purgeCapturedCredentials(readCapturePolicy);
	} catch (err) {
		consoleLog(`Captured credential purge failed: ${err instanceof Error ? err.name : "error"}`);
	}
	return run;
}
