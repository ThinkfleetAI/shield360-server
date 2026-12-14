import prisma from "@/lib/prisma";
import { getCurrentUser } from "@/lib/session";
import { getDBConfigByUser } from "@/lib/db-config";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { connectorDataCollector } from "@/lib/platform/common";
import { ch, num, readCollector } from "@/lib/platform/collector/queries";
import { LEGAL_HOLD_RECORDS_TABLE } from "@/lib/platform/collector/tables";
import { HOLD_SOURCES, type HoldSource } from "@/lib/platform/compliance/hold-sources";
import { isValidTenantId, tenantPredicate } from "@/lib/platform/collector/tenant";
import { consoleLog } from "@/utils/log";

// Legal holds.
//
// A hold names people and computers (custodians) whose data must be kept for a
// legal matter, whatever its normal retention. While a hold is active, every
// collector and guard record about a custodian is copied — whole, as JSON —
// into shield360_legal_hold_records, which has no expiry. The copy runs inside
// ClickHouse (INSERT … SELECT), so held data never passes through the app.
// It runs when the hold is placed and then every hour, so nothing is lost to
// retention in between: the shortest retention on any source is 30 days.
//
// Releasing a hold removes its copies; ordinary retention then applies again.
// A hold itself is never deleted (the database refuses), and placing,
// preserving, releasing and exporting are all in the audit log.

export type Custodian = { type: "person" | "computer"; name: string };

export type HoldInput = {
	name: string;
	reference?: string;
	description?: string;
	custodians: Custodian[];
	dataFrom?: Date;
	dataTo?: Date;
};

const MAX_CUSTODIANS = 200;
const HOLD_ID = /^[a-z0-9]{10,40}$/;

export { HOLD_SOURCES } from "@/lib/platform/compliance/hold-sources";

export function parseHoldInput(body: unknown): [string | null, HoldInput | null] {
	const raw = (body || {}) as Record<string, unknown>;
	const text = (v: unknown, max: number) => (typeof v === "string" && v.trim() ? v.trim().slice(0, max) : undefined);
	const name = text(raw.name, 200);
	if (!name) return ["A hold needs a name.", null];
	const seen = new Set<string>();
	const custodians: Custodian[] = [];
	for (const c of Array.isArray(raw.custodians) ? raw.custodians : []) {
		const type = (c as Custodian)?.type;
		const who = text((c as Custodian)?.name, 256);
		if ((type !== "person" && type !== "computer") || !who || seen.has(`${type}:${who}`)) continue;
		seen.add(`${type}:${who}`);
		custodians.push({ type, name: who });
	}
	if (!custodians.length) return ["A hold needs at least one person or computer.", null];
	if (custodians.length > MAX_CUSTODIANS) return [`A hold can name at most ${MAX_CUSTODIANS} people and computers.`, null];
	const date = (v: unknown) => {
		if (typeof v !== "string" || !v) return undefined;
		const d = new Date(v);
		return Number.isNaN(d.getTime()) ? undefined : d;
	};
	const dataFrom = date(raw.dataFrom);
	const dataTo = date(raw.dataTo);
	if (dataFrom && dataTo && dataFrom > dataTo) return ["The period starts after it ends.", null];
	return [null, { name, reference: text(raw.reference, 200), description: text(raw.description, 4000), custodians, dataFrom, dataTo }];
}

export type HoldAdmin = { organisationId: string; tenantId: string; userId: string; email?: string };

/**
 * Who may manage holds: an owner or admin of their current organisation,
 * working in a database config that belongs to it.
 */
export async function holdAdmin(permission = "compliance.legalhold.view"): Promise<HoldAdmin | null> {
	const user = await getCurrentUser();
	if (!user) return null;
	const membership = await prisma.organisationUser.findFirst({
		where: { userId: user.id, isCurrent: true },
		select: { organisationId: true, role: true },
	});
	if (!membership) return null;
	const { currentPrincipal, allows } = await import("@/lib/rbac/permissions");
	const principal = await currentPrincipal();
	if (!principal?.organisationId || !allows(principal.permissions, permission)) return null;
	const config = (await getDBConfigByUser(true).catch(() => null)) as { id?: string } | null;
	if (!isValidTenantId(config?.id)) return null;
	const owned = await prisma.databaseConfig.findUnique({
		where: { id: config!.id },
		select: { project: { select: { organisationId: true } } },
	});
	if (owned?.project?.organisationId !== membership.organisationId) return null;
	return { organisationId: membership.organisationId, tenantId: config!.id as string, userId: user.id, email: user.email || undefined };
}

type HoldRow = Awaited<ReturnType<typeof prisma.legalHold.findFirst>> & object;

function custodiansOf(hold: { custodians: unknown }): Custodian[] {
	return Array.isArray(hold.custodians) ? (hold.custodians as Custodian[]) : [];
}

/**
 * The records of one source a hold covers. Collector tables carry the tenant
 * as a column; the OpenTelemetry tables are the tenant's own database, so
 * the tenant is the connection and the predicate is the custodians alone.
 */
function holdPredicate(hold: HoldRow, source: HoldSource): string {
	const people = custodiansOf(hold).filter((c) => c.type === "person").map((c) => `'${esc(c.name)}'`);
	const computers = custodiansOf(hold).filter((c) => c.type === "computer").map((c) => `'${esc(c.name)}'`);
	const parts = [source.predicate(people, computers)];
	if (source.tenant === "column") parts.unshift(tenantPredicate(hold.databaseConfigId));
	if (hold.dataFrom) parts.push(`${source.timeColumn} >= ${ch(hold.dataFrom)}`);
	if (hold.dataTo) parts.push(`${source.timeColumn} <= ${ch(hold.dataTo)}`);
	return parts.join(" AND ");
}

async function command(query: string, tenantId: string) {
	const { err } = await connectorDataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

/** How many records a hold keeps, by source. */
export async function heldCounts(tenantId: string, holdId: string): Promise<Record<string, number>> {
	if (!HOLD_ID.test(holdId)) return {};
	const rows = await readCollector<{ source: string; records: number }>(
		`SELECT source, uniqExact(record_hash) AS records FROM ${LEGAL_HOLD_RECORDS_TABLE}
		WHERE ${tenantPredicate(tenantId)} AND hold_id = '${holdId}' GROUP BY source`,
		tenantId
	);
	return Object.fromEntries(rows.map((r) => [r.source, num(r.records)]));
}

/**
 * Copies every record the hold covers that is not yet held. After the first
 * run only records ingested since the last one (with an hour's overlap) are
 * read; copying a record twice is harmless, missing one is not.
 */
export async function preserveHold(holdId: string): Promise<Record<string, number>> {
	const hold = await prisma.legalHold.findUnique({ where: { id: holdId } });
	if (!hold || hold.status !== "active" || !HOLD_ID.test(hold.id)) return {};
	const since = hold.lastPreservedAt ? new Date(hold.lastPreservedAt.getTime() - 3600_000) : null;
	const started = new Date();
	const failures: string[] = [];
	// SHIELD: eDiscovery — a source added after this hold was placed (activity
	// provenance) has never had its first, full copy; it gets one before it
	// is read incrementally. Holds from before this list existed have none
	// recorded, so every source is read in full once more: copying a record
	// twice is harmless.
	const copied = new Set(Array.isArray(hold.preservedSources) ? hold.preservedSources : []);
	const fullyCopied: string[] = [];

	for (const source of HOLD_SOURCES) {
		// Each source says how far back an incremental run must look: an hour
		// for the collector's tables, a day for spans a hook may flush late.
		const arrivedSince = since && copied.has(source.table) ? new Date(since.getTime() + 3600_000 - source.arrival.overlapMs) : null;
		const where =
			holdPredicate(hold, source) +
			(arrivedSince ? ` AND ${source.arrival.column} >= ${ch(arrivedSince)}` : "");
		const tenantExpr = source.tenant === "column" ? "database_config_id" : `'${esc(hold.databaseConfigId)}'`;
		try {
			await command(
				`INSERT INTO ${LEGAL_HOLD_RECORDS_TABLE}
					(database_config_id, hold_id, source, occurred_at, user_name, host_name, record, record_hash)
				SELECT ${tenantExpr}, '${hold.id}', '${source.table}', toDateTime64(${source.timeColumn}, 3), ${source.userName}, ${source.hostName},
					formatRowNoNewline('JSONEachRow', *) AS held_record, cityHash64(held_record)
				FROM ${source.table} WHERE ${where}`,
				hold.databaseConfigId
			);
			fullyCopied.push(source.table);
		} catch (err) {
			// A source that does not exist yet (never migrated) holds nothing.
			const message = err instanceof Error ? err.message : String(err);
			if (!/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(message)) failures.push(`${source.table}: ${message.slice(0, 200)}`);
		}
	}

	const counts = await heldCounts(hold.databaseConfigId, hold.id).catch(() => ({}));
	await prisma.legalHold.update({
		where: { id: hold.id },
		data: {
			// A failed source keeps the watermark where it was, so the next run
			// reads everything that run would have.
			lastPreservedAt: failures.length ? hold.lastPreservedAt : started,
			preservedCounts: counts,
			lastError: failures.length ? failures.join("; ").slice(0, 2000) : null,
			preservedSources: Array.from(new Set([...Array.from(copied), ...fullyCopied])),
		},
	});
	if (failures.length) consoleLog(`Legal hold ${hold.id}: ${failures.join("; ")}`);
	return counts;
}

/** Every active hold not preserved in the last hour. For the scheduled job. */
export async function preserveDueHolds(): Promise<{ preserved: number; failed: number }> {
	const due = await prisma.legalHold.findMany({
		where: {
			status: "active",
			OR: [{ lastPreservedAt: null }, { lastPreservedAt: { lt: new Date(Date.now() - 55 * 60_000) } }],
		},
		select: { id: true },
	});
	let failed = 0;
	for (const { id } of due) {
		await preserveHold(id).catch((err) => {
			failed += 1;
			consoleLog(`Legal hold ${id} not preserved: ${err instanceof Error ? err.message : String(err)}`);
		});
	}
	return { preserved: due.length - failed, failed };
}

export async function createHold(admin: HoldAdmin, input: HoldInput) {
	const hold = await prisma.legalHold.create({
		data: {
			organisationId: admin.organisationId,
			databaseConfigId: admin.tenantId,
			name: input.name,
			reference: input.reference,
			description: input.description,
			custodians: input.custodians,
			dataFrom: input.dataFrom,
			dataTo: input.dataTo,
			createdByUserId: admin.userId,
			createdByEmail: admin.email,
		},
	});
	await preserveHold(hold.id).catch((err) => consoleLog(`Legal hold ${hold.id}: first preservation failed: ${String(err)}`));
	return prisma.legalHold.findUnique({ where: { id: hold.id } });
}

export async function listHolds(tenantId: string) {
	return prisma.legalHold.findMany({ where: { databaseConfigId: tenantId }, orderBy: { createdAt: "desc" } });
}

export async function getHold(tenantId: string, id: string) {
	if (!HOLD_ID.test(id)) return null;
	return prisma.legalHold.findFirst({ where: { id, databaseConfigId: tenantId } });
}

/** Ends a hold: its copies are removed and ordinary retention applies again. */
export async function releaseHold(admin: HoldAdmin, id: string, reason: string) {
	const hold = await getHold(admin.tenantId, id);
	if (!hold || hold.status !== "active") return null;
	const released = await prisma.legalHold.update({
		where: { id: hold.id },
		data: {
			status: "released",
			releasedAt: new Date(),
			releasedByUserId: admin.userId,
			releasedByEmail: admin.email,
			releaseReason: reason.slice(0, 2000),
		},
	});
	await command(
		`ALTER TABLE ${LEGAL_HOLD_RECORDS_TABLE} DELETE WHERE ${tenantPredicate(hold.databaseConfigId)} AND hold_id = '${hold.id}'`,
		hold.databaseConfigId
	).catch((err) => consoleLog(`Legal hold ${hold.id}: copies not removed on release: ${String(err)}`));
	return released;
}

export const EXPORT_LIMIT = 250_000;

/**
 * A hold's records as JSON Lines: a manifest line (the hold, counts by source,
 * when exported), then one line per record with its source and the record as
 * it was.
 */
export async function exportHold(tenantId: string, id: string, exportedBy?: string): Promise<{ body: string; truncated: boolean } | null> {
	const hold = await getHold(tenantId, id);
	if (!hold) return null;
	const rows = await readCollector<{ source: string; occurred: string; record: string }>(
		`SELECT source, toString(occurred_at) AS occurred, any(record) AS record FROM ${LEGAL_HOLD_RECORDS_TABLE}
		WHERE ${tenantPredicate(tenantId)} AND hold_id = '${hold.id}'
		GROUP BY source, record_hash, occurred_at ORDER BY occurred_at LIMIT ${EXPORT_LIMIT + 1}`,
		tenantId
	);
	const truncated = rows.length > EXPORT_LIMIT;
	const counts = await heldCounts(tenantId, hold.id);
	const manifest = {
		manifest: {
			hold: {
				id: hold.id,
				name: hold.name,
				reference: hold.reference,
				status: hold.status,
				custodians: custodiansOf(hold),
				dataFrom: hold.dataFrom,
				dataTo: hold.dataTo,
				placedBy: hold.createdByEmail,
				placedAt: hold.createdAt,
			},
			recordsBySource: counts,
			exportedAt: new Date().toISOString(),
			exportedBy,
			truncated,
		},
	};
	const lines = [JSON.stringify(manifest)];
	for (const r of rows.slice(0, EXPORT_LIMIT)) {
		let record: unknown = r.record;
		try {
			record = JSON.parse(r.record);
		} catch {
			// Kept as text.
		}
		lines.push(JSON.stringify({ source: r.source, occurredAt: r.occurred, record }));
	}
	return { body: lines.join("\n") + "\n", truncated };
}
