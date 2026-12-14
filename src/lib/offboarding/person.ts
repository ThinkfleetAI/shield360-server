import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { chCommand, chRows } from "@/lib/offboarding/clickhouse";
import { organisationDatabases, type OrganisationDatabase } from "@/lib/offboarding/databases";
import { erasePersonRecords, type PersonRecordsErasure } from "@/lib/offboarding/person-records";
import { classifyTable, PERSON_SOURCES, type PersonIdentity, type PersonSource } from "@/lib/offboarding/person-sources";
import { ident, listShield360Tables, type TableInfo } from "@/lib/offboarding/tables";
// SHIELD: activity provenance integrity — erased records leave tombstones.
import { tombstoneErasedProvenance } from "@/lib/platform/provenance/erasure";
import { PROVENANCE_TABLE } from "@/lib/platform/provenance/record";

// One person's data: finding it, and erasing it.
//
// For a customer answering an access or erasure request from one of their own
// people. The organisation is always the caller's; every database the
// organisation has is searched, and nothing outside it is ever touched.

/**
 * User names as the collector reports them: an OS account (DOMAIN\name, an
 * apostrophe in o'brien) or an email. Every value is escaped before it reaches
 * a query; only control characters are refused outright.
 */
// eslint-disable-next-line no-control-regex
const USER_NAME = /^[^\u0000-\u001f\u007f]{1,256}$/;

export function isValidPersonName(value: unknown): value is string {
	return typeof value === "string" && USER_NAME.test(value.trim()) && value.trim().length > 0;
}

const lit = (value: string) => `'${esc(value.toLowerCase())}'`;

/**
 * Everything the person is known as: the user name asked about, and the
 * emails and UPNs the directory ties to it in any of the organisation's
 * databases. Rows are found by any of these.
 */
export async function resolveIdentity(userName: string, databases: OrganisationDatabase[]): Promise<{ names: string[]; emails: string[] }> {
	const name = userName.trim().toLowerCase();
	const names = new Set<string>([name]);
	const emails = new Set<string>();
	// Exact identities only: an email's local part is not assumed to be the
	// same person as an OS account of that name.
	if (name.includes("@")) emails.add(name);
	for (const db of databases) {
		if (db.disposal === "skip") continue;
		const tenant = `${TENANT_COLUMN} IN (${db.configIds.map((id) => `'${esc(id)}'`).join(", ")})`;
		const rows = await chRows<{ upn: string; email: string }>(
			db.target,
			`SELECT m.upn AS upn, p.email AS email
			FROM shield360_directory_user_map AS m
			LEFT JOIN shield360_directory_people AS p ON p.${TENANT_COLUMN} = m.${TENANT_COLUMN} AND lower(p.upn) = lower(m.upn)
			WHERE m.${tenant} AND lower(m.user_name) = ${lit(name)}
			LIMIT 20`
		).catch(() => []);
		for (const row of rows) {
			if (row.upn) emails.add(row.upn.toLowerCase());
			if (row.email) emails.add(row.email.toLowerCase());
		}
	}
	return { names: Array.from(names), emails: Array.from(emails) };
}

export function quoted(identity: { names: string[]; emails: string[] }): PersonIdentity {
	return { names: identity.names.map(lit), emails: identity.emails.map(lit) };
}

/**
 * The predicate reading one table for the person in one database, or why the
 * table is not read. In a database other organisations share, only tables
 * that carry the tenant column can be narrowed to this organisation; the rest
 * are left alone.
 */
export function personPredicate(
	db: OrganisationDatabase,
	table: TableInfo,
	who: PersonIdentity
): { where: string; source: PersonSource } | { skipped: string } {
	const cls = classifyTable(table.name);
	if (cls.kind === "excluded") return { skipped: "not-person-data" };
	if (cls.kind === "unclassified") return { skipped: "unclassified" };
	const parts = [cls.source.predicate(who)];
	if (table.hasTenantColumn) {
		parts.unshift(`${TENANT_COLUMN} IN (${db.configIds.map((id) => `'${esc(id)}'`).join(", ")})`);
	} else if (!db.exclusive) {
		return { skipped: "shared-database" };
	}
	return { where: parts.join(" AND "), source: cls.source };
}

/** Active legal holds in the organisation that name any of the person's identities. */
export async function holdsNamingPerson(organisationId: string, identity: { names: string[]; emails: string[] }) {
	const holds = await prisma.legalHold.findMany({
		where: { organisationId, status: "active" },
		select: { id: true, name: true, reference: true, custodians: true },
	});
	const known = new Set([...identity.names, ...identity.emails]);
	return holds.filter((hold) =>
		(Array.isArray(hold.custodians) ? (hold.custodians as { type?: string; name?: string }[]) : []).some(
			(c) => c?.type === "person" && typeof c.name === "string" && known.has(c.name.trim().toLowerCase())
		)
	);
}

export type ErasureResult =
	| { status: "held"; holds: { id: string; name: string; reference: string | null }[] }
	| {
			status: "erased";
			identity: { names: string[]; emails: string[] };
			/** Rows removed, by database and table. */
			deleted: Record<string, number>;
			skipped: Record<string, string>;
			failed: Record<string, string>;
			/** The person's PostgreSQL records (postgres-models.ts), or null if that step failed. */
			records: PersonRecordsErasure | null;
	  };

export type ErasureOptions = {
	/**
	 * Keep the person's collection override at the lowest levels, under a
	 * neutral name, instead of deleting it. Without this, collection resumes at
	 * the organisation's level.
	 */
	stopCollecting?: boolean;
	/** The administrator asking, recorded on a kept override. */
	userId?: string | null;
};

/**
 * Deletes every row about the person in every database of the organisation,
 * and their PostgreSQL records (person-records.ts). Refused while a legal hold
 * names them. Rows are counted before they are deleted, so the audit record
 * says what went.
 */
export async function erasePerson(organisationId: string, userName: string, options: ErasureOptions = {}): Promise<ErasureResult> {
	const databases = await organisationDatabases(organisationId);
	const identity = await resolveIdentity(userName, databases);
	const holds = await holdsNamingPerson(organisationId, identity);
	if (holds.length) {
		return { status: "held", holds: holds.map(({ id, name, reference }) => ({ id, name, reference })) };
	}

	const who = quoted(identity);
	const deleted: Record<string, number> = {};
	const skipped: Record<string, string> = {};
	const failed: Record<string, string> = {};

	for (const db of databases) {
		if (db.disposal === "skip") {
			skipped[db.database] = db.reason;
			continue;
		}
		const tables = await listShield360Tables(db.target);
		const present = new Map(tables.map((t) => [t.name, t]));
		// Erase in the order the sources are declared (dependents first), then
		// note anything the database has that was not erased, and why.
		const ordered = tables
			.filter((t) => classifyTable(t.name).kind === "person")
			.sort((a, b) => order(a.name) - order(b.name));
		for (const table of ordered) {
			const key = `${db.database}.${table.name}`;
			const plan = personPredicate(db, table, who);
			if ("skipped" in plan) {
				skipped[key] = plan.skipped;
				continue;
			}
			try {
				const [{ rows }] = await chRows<{ rows: string | number }>(
					db.target,
					`SELECT count() AS rows FROM ${ident(table.name)} WHERE ${plan.where}`
				);
				const count = Number(rows) || 0;
				// SHIELD: provenance records leave a tombstone (hashes and the
				// erasure's audit event) before they go, or they are not deleted.
				if (count > 0 && table.name === PROVENANCE_TABLE) {
					await tombstoneErasedProvenance(organisationId, (sql) => chRows<Record<string, unknown>>(db.target, sql), plan.where);
				}
				if (count > 0) await deleteRows(db, table.name, plan.where);
				deleted[key] = count;
			} catch (err) {
				failed[key] = (err instanceof Error ? err.message : String(err)).slice(0, 300);
			}
		}
		for (const table of Array.from(present.values())) {
			const cls = classifyTable(table.name);
			if (cls.kind === "unclassified") skipped[`${db.database}.${table.name}`] = "unclassified";
		}
	}

	// SHIELD: background telemetry query results may hold the person's spans:
	// every stored result in the organisation goes. Reported like a table.
	try {
		const { purgeQueryJobResults } = await import("@/lib/platform/telemetry/query-jobs/run");
		deleted["postgres.telemetry_query_jobs.results"] = await purgeQueryJobResults(organisationId);
	} catch (err) {
		failed["telemetry_query_jobs.results"] = (err instanceof Error ? err.message : String(err)).slice(0, 300);
	}

	// PostgreSQL last. A failure there is reported like a failed table.
	let records: PersonRecordsErasure | null = null;
	try {
		records = await erasePersonRecords(organisationId, userName, identity, options);
	} catch (err) {
		failed.postgres = (err instanceof Error ? err.message : String(err)).slice(0, 300);
	}
	return { status: "erased", identity, deleted, skipped, failed, records };
}

function order(table: string): number {
	const index = PERSON_SOURCES.findIndex((s) => s.table === table);
	return index === -1 ? Number.MAX_SAFE_INTEGER : index;
}

/**
 * A lightweight DELETE where the table supports it (rows vanish from reads at
 * once), a mutation where it does not. Both wait for the change to apply.
 */
const SYNC = { mutations_sync: "2" };

async function deleteRows(db: OrganisationDatabase, table: string, where: string) {
	try {
		await chCommand(db.target, `DELETE FROM ${ident(table)} WHERE ${where}`, SYNC);
	} catch {
		await chCommand(db.target, `ALTER TABLE ${ident(table)} DELETE WHERE ${where}`, SYNC);
	}
}
