import prisma from "@/lib/prisma";
import { isValidTenantId, TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { PROVENANCE_TABLE, type ProvenanceRecord } from "@/lib/platform/provenance/record";
import { WRITE_FAILED_REASON } from "@/lib/platform/provenance/constants";

// SHIELD: activity provenance integrity — lawful removal is not tampering.
//
// Before a person's erasure deletes their provenance records, each chained
// record leaves a tombstone in PostgreSQL: its seq, record hash and chain
// hashes (no content, nothing about the person) and the id of an audit event
// recording the erasure. Verification reads a tombstoned seq as erased,
// links the chain through the tombstone's hashes, and reports the audit
// references; a tombstone whose audit event is not there is reported as
// tampering. Tombstones are append-only (a trigger refuses update and delete).
//
// If the tombstones cannot be written the records are not deleted: an erasure
// never leaves a gap verification would read as tampering.
//
// The same table records seqs that were reserved on the chain but whose
// records could not be written to ClickHouse (reason write_failed, with a
// provenance.write_failed audit event; ledger.ts). Verification reads those
// as lost on write: a data-loss warning, not tampering.

export const ERASURE_AUDIT_ACTION = "provenance.erasure";
export const TOMBSTONE_REASON = "erasure";
export const WRITE_FAILED_AUDIT_ACTION = "provenance.write_failed";

const AUDIT_ACTION_FOR: Record<string, string> = { [TOMBSTONE_REASON]: ERASURE_AUDIT_ACTION, [WRITE_FAILED_REASON]: WRITE_FAILED_AUDIT_ACTION };

type Read = (sql: string) => Promise<Record<string, unknown>[]>;

export type Tombstone = {
	seq: string;
	recordHash: string;
	prevChainHash: string;
	chainHash: string;
	reason: string;
	auditEventId: string;
};

/**
 * Tombstones every chained provenance record `where` selects, one audit event
 * per environment. `read` runs a query against the database the records are in.
 */
export async function tombstoneErasedProvenance(organisationId: string, read: Read, where: string): Promise<{ tombstones: number; auditEventIds: string[] }> {
	const rows = await read(
		`SELECT ${TENANT_COLUMN} AS tenant, toString(seq) AS seq, record_hash, prev_chain_hash, chain_hash FROM ${PROVENANCE_TABLE} WHERE (${where}) AND chain_hash != ''`
	);
	const byTenant = new Map<string, Record<string, unknown>[]>();
	for (const row of rows) {
		const tenant = String(row.tenant || "");
		if (!isValidTenantId(tenant) || !/^\d+$/.test(String(row.seq))) continue;
		byTenant.set(tenant, [...(byTenant.get(tenant) || []), row]);
	}
	const auditEventIds: string[] = [];
	let tombstones = 0;
	for (const [tenant, records] of Array.from(byTenant.entries())) {
		const id = await prisma.$transaction(async (tx) => {
			const event = await tx.auditEvent.create({
				data: {
					organisationId,
					databaseConfigId: tenant,
					category: "change",
					action: ERASURE_AUDIT_ACTION,
					outcome: "success",
					actorType: "system",
					targetType: "database_config",
					targetId: tenant,
					metadata: { reason: TOMBSTONE_REASON, records: records.length },
				},
				select: { id: true },
			});
			await tx.provenanceTombstone.createMany({
				data: records.map((r) => ({
					databaseConfigId: tenant,
					seq: BigInt(String(r.seq)),
					recordHash: String(r.record_hash),
					prevChainHash: String(r.prev_chain_hash),
					chainHash: String(r.chain_hash),
					reason: TOMBSTONE_REASON,
					auditEventId: event.id,
				})),
				skipDuplicates: true,
			});
			return event.id;
		});
		auditEventIds.push(id);
		tombstones += records.length;
	}
	return { tombstones, auditEventIds };
}

/**
 * Tombstones chained records that were reserved but could not be written, so
 * the chain still links through them. One short transaction: an audit event
 * and the tombstones (hashes only, no content).
 */
export async function tombstoneWriteFailed(tenantId: string, records: ProvenanceRecord[], error: string): Promise<number> {
	const chained = records.filter((r) => /^\d+$/.test(r.seq) && r.chainHash && r.prevChainHash);
	if (!isValidTenantId(tenantId) || !chained.length) return 0;
	await prisma.$transaction(async (tx) => {
		const event = await tx.auditEvent.create({
			data: {
				databaseConfigId: tenantId,
				category: "change",
				action: WRITE_FAILED_AUDIT_ACTION,
				outcome: "failed",
				actorType: "system",
				targetType: "database_config",
				targetId: tenantId,
				metadata: { reason: WRITE_FAILED_REASON, records: chained.length, fromSeq: chained[0].seq, toSeq: chained[chained.length - 1].seq, error: error.slice(0, 200) },
			},
			select: { id: true },
		});
		await tx.provenanceTombstone.createMany({
			data: chained.map((r) => ({
				databaseConfigId: tenantId,
				seq: BigInt(r.seq),
				recordHash: r.recordHash,
				prevChainHash: String(r.prevChainHash),
				chainHash: String(r.chainHash),
				reason: WRITE_FAILED_REASON,
				auditEventId: event.id,
			})),
			skipDuplicates: true,
		});
	});
	return chained.length;
}

/** A tenant's tombstones in from..to, and whether each one's audit event exists. */
export async function tombstonesFor(tenantId: string, from: bigint, to: bigint): Promise<(Tombstone & { audited: boolean })[]> {
	const rows = await prisma.provenanceTombstone.findMany({
		where: { databaseConfigId: tenantId, seq: { gte: from, lte: to } },
		orderBy: { seq: "asc" },
		take: 200_000,
	});
	if (!rows.length) return [];
	const ids = Array.from(new Set(rows.map((r) => r.auditEventId)));
	const events = await prisma.auditEvent.findMany({
		where: { id: { in: ids }, action: { in: [ERASURE_AUDIT_ACTION, WRITE_FAILED_AUDIT_ACTION] }, databaseConfigId: tenantId },
		select: { id: true, action: true },
	});
	// A tombstone's audit event must be the kind its reason names.
	const known = new Set(events.map((e) => `${e.id}|${e.action}`));
	return rows.map((r) => ({
		seq: r.seq.toString(),
		recordHash: r.recordHash,
		prevChainHash: r.prevChainHash,
		chainHash: r.chainHash,
		reason: r.reason,
		auditEventId: r.auditEventId,
		audited: known.has(`${r.auditEventId}|${AUDIT_ACTION_FOR[r.reason] ?? ERASURE_AUDIT_ACTION}`),
	}));
}
