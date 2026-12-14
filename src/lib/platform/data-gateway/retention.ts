import type { Prisma } from "@prisma/client";
import prisma from "@/lib/prisma";
import { organisationOfConfig, writeAuditEvent } from "@/lib/audit/record";
import { DATA_ACCESS_RECORD_RETENTION_DAYS } from "@/lib/platform/retention/periods";
import { consoleLog } from "@/utils/log";

// SHIELD: agent data gateway — how long access records are kept.
//
// An access record (DataAccessRecord) holds names and counts, never a value,
// but it still says who read what and when. Data minimisation keeps nothing
// past its horizon: records older than DATA_ACCESS_RECORD_RETENTION_DAYS are
// deleted by the daily retention job (/api/alerting/cron/retention), one
// environment at a time.
//
// Legal holds outrank deletion. A record stays while an active hold in the
// same environment names, as a person custodian, the agent that read
// (principalName) or the person who ran a Try it query (their email, the
// email's local part, or their name), and the record falls inside the hold's
// period. Releasing the hold lets the next run delete it.
//
// Each environment where anything was deleted or kept for a hold gets one
// system audit event with the counts and the cutoff.

const DAY_MS = 86_400_000;

export const DATA_ACCESS_PURGE_AUDIT_ACTION = "data_gateway.access.purge";

const norm = (value: unknown) => (typeof value === "string" ? value.trim().toLowerCase() : "");

function personCustodians(custodians: unknown): string[] {
	if (!Array.isArray(custodians)) return [];
	const names = new Set<string>();
	for (const c of custodians as { type?: unknown; name?: unknown }[]) {
		const name = norm(c?.name);
		if (c?.type === "person" && name) names.add(name);
	}
	return Array.from(names);
}

/** The identities a person can be named by in a hold. */
function identitiesOf(user: { email: string | null; name: string | null }): string[] {
	const email = norm(user.email);
	return [email, email.split("@")[0], norm(user.name)].filter(Boolean);
}

/**
 * Prisma conditions matching the records of one environment that an active
 * legal hold covers. Empty when nothing there is held.
 */
export async function heldAccessRecordConditions(tenantId: string, before: Date): Promise<Prisma.DataAccessRecordWhereInput[]> {
	const holds = await prisma.legalHold.findMany({
		where: { databaseConfigId: tenantId, status: "active" },
		select: { custodians: true, dataFrom: true, dataTo: true },
	});
	if (!holds.length) return [];
	const people = await prisma.dataAccessRecord.findMany({
		where: { databaseConfigId: tenantId, createdAt: { lt: before }, userId: { not: null } },
		distinct: ["userId"],
		select: { userId: true },
	});
	const userIds = people.map((p) => p.userId).filter((id): id is string => !!id);
	const users = userIds.length ? await prisma.user.findMany({ where: { id: { in: userIds } }, select: { id: true, email: true, name: true } }) : [];

	const conditions: Prisma.DataAccessRecordWhereInput[] = [];
	for (const hold of holds) {
		const names = personCustodians(hold.custodians);
		if (!names.length) continue;
		const named = new Set(names);
		const heldUsers = users.filter((u) => identitiesOf(u).some((id) => named.has(id))).map((u) => u.id);
		const who: Prisma.DataAccessRecordWhereInput[] = [{ principalName: { in: names, mode: "insensitive" } }];
		if (heldUsers.length) who.push({ userId: { in: heldUsers } });
		const period: Prisma.DateTimeFilter = {};
		if (hold.dataFrom) period.gte = hold.dataFrom;
		if (hold.dataTo) period.lte = hold.dataTo;
		conditions.push({ AND: [{ OR: who }, ...(Object.keys(period).length ? [{ createdAt: period }] : [])] });
	}
	return conditions;
}

export type AccessRecordPurge = { dataAccessRecordsDeleted: number; dataAccessRecordsHeld: number; dataAccessPurgeFailed: number; dataAccessCutoff: string };

/** Deletes access records past the horizon, environment by environment, except held ones. */
export async function purgeDataAccessRecords({
	now = new Date(),
	days = DATA_ACCESS_RECORD_RETENTION_DAYS,
}: { now?: Date; days?: number } = {}): Promise<AccessRecordPurge> {
	const cutoff = new Date(now.getTime() - days * DAY_MS);
	const tenants = await prisma.dataAccessRecord.findMany({
		where: { createdAt: { lt: cutoff } },
		distinct: ["databaseConfigId"],
		select: { databaseConfigId: true },
	});
	let deleted = 0;
	let held = 0;
	let failed = 0;
	for (const { databaseConfigId: tenantId } of tenants) {
		try {
			const expired: Prisma.DataAccessRecordWhereInput = { databaseConfigId: tenantId, createdAt: { lt: cutoff } };
			const holds = await heldAccessRecordConditions(tenantId, cutoff);
			const { count } = await prisma.dataAccessRecord.deleteMany({ where: holds.length ? { ...expired, NOT: { OR: holds } } : expired });
			const kept = holds.length ? await prisma.dataAccessRecord.count({ where: { ...expired, OR: holds } }) : 0;
			deleted += count;
			held += kept;
			if (count || kept) {
				await writeAuditEvent(
					{
						category: "change",
						action: DATA_ACCESS_PURGE_AUDIT_ACTION,
						outcome: "success",
						targetType: "database_config",
						targetId: tenantId,
						metadata: { deleted: count, heldByLegalHold: kept, cutoff: cutoff.toISOString(), retentionDays: days },
					},
					{ actorType: "system", databaseConfigId: tenantId, organisationId: await organisationOfConfig(tenantId).catch(() => undefined) }
				);
			}
		} catch (error) {
			failed += 1;
			consoleLog(`Data gateway retention failed for an environment: ${String(error instanceof Error ? error.message : error).slice(0, 200)}`);
		}
	}
	return { dataAccessRecordsDeleted: deleted, dataAccessRecordsHeld: held, dataAccessPurgeFailed: failed, dataAccessCutoff: cutoff.toISOString() };
}
