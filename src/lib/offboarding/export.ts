import "server-only";

import { createWriteStream, rmSync } from "node:fs";
import path from "node:path";

import prisma from "@/lib/prisma";
import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { TENANT_COLUMN } from "@/lib/platform/collector/tenant";
import { TarGzWriter } from "@/lib/offboarding/archive";
import { chStreamToFile } from "@/lib/offboarding/clickhouse";
import { organisationDatabases } from "@/lib/offboarding/databases";
import { personPredicate, quoted, resolveIdentity } from "@/lib/offboarding/person";
import { personRecordSets } from "@/lib/offboarding/person-records";
import { organisationRecordSets } from "@/lib/offboarding/postgres-records";
import {
	type ArchiveSink,
	freeBytes,
	isArchiveKey,
	maxExportBytes,
	openArchive,
	removeArchive,
	removeWorkDir,
	workDirFor,
} from "@/lib/offboarding/storage";
import { exportColumns, ident, isSecretColumn, listShield360Tables } from "@/lib/offboarding/tables";
import { consoleLog } from "@/utils/log";

// Exporting an organisation's data, or one person's.
//
// "You may export your data at any time." An owner asks; a job builds a
// .tar.gz of JSON Lines — one file per ClickHouse table of every database the
// organisation has, and one per set of PostgreSQL records — and the owner
// downloads it. The archive expires after seven days.
//
// Built by a background job because an organisation's telemetry can be large:
// every table is streamed from ClickHouse to disk and from disk into the
// archive, and the archive straight into storage (a file, or an S3 multipart
// upload; storage.ts), so memory use does not grow with the data. The job claims its
// export with a conditional update, so two workers never build the same one,
// and a claim lapses so a worker that died mid-export does not strand it.
//
// Secrets never leave: secret columns are dropped from every table
// (tables.ts), and PostgreSQL records are chosen field by field
// (postgres-records.ts, person-records.ts). Which PostgreSQL models are
// exported at all is decided in postgres-models.ts.

export const EXPORT_TTL_DAYS = 7;
const DAY_MS = 24 * 3600_000;
const LOCK_MS = 30 * 60_000;
/** Refuse to start with less than this free where archives are written. */
const MIN_FREE_BYTES = 1024 ** 3;

export type ExportKind = "organisation" | "person";

export type ExportSummary = {
	id: string;
	kind: string;
	subject: string | null;
	status: string;
	progress: number;
	stage: string | null;
	sizeBytes: number | null;
	error: string | null;
	createdAt: Date;
	completedAt: Date | null;
	expiresAt: Date | null;
	downloadCount: number;
};

function summary(row: {
	id: string;
	kind: string;
	subject: string | null;
	status: string;
	progress: number;
	stage: string | null;
	sizeBytes: bigint | null;
	error: string | null;
	createdAt: Date;
	completedAt: Date | null;
	expiresAt: Date | null;
	downloadCount: number;
}): ExportSummary {
	return {
		id: row.id,
		kind: row.kind,
		subject: row.subject,
		status: row.status,
		progress: row.progress,
		stage: row.stage,
		sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
		error: row.error,
		createdAt: row.createdAt,
		completedAt: row.completedAt,
		expiresAt: row.expiresAt,
		downloadCount: row.downloadCount,
	};
}

/**
 * Queue an export, or hand back the one already queued or running for the
 * same thing: pressing the button twice does not build two archives.
 */
export async function requestExport(input: {
	organisationId: string;
	userId: string;
	kind: ExportKind;
	subject?: string;
}): Promise<{ created: boolean; export: ExportSummary }> {
	const existing = await prisma.dataExport.findFirst({
		where: {
			organisationId: input.organisationId,
			kind: input.kind,
			subject: input.subject ?? null,
			status: { in: ["queued", "running"] },
		},
		orderBy: { createdAt: "desc" },
	});
	if (existing) return { created: false, export: summary(existing) };
	const created = await prisma.dataExport.create({
		data: {
			organisationId: input.organisationId,
			requestedByUserId: input.userId,
			kind: input.kind,
			subject: input.subject ?? null,
			stage: "queued",
		},
	});
	return { created: true, export: summary(created) };
}

export async function listExports(organisationId: string, kind: ExportKind, subject?: string): Promise<ExportSummary[]> {
	const rows = await prisma.dataExport.findMany({
		where: { organisationId, kind, ...(subject !== undefined ? { subject } : {}) },
		orderBy: { createdAt: "desc" },
		take: 20,
	});
	return rows.map(summary);
}

/** Claims one export for this worker, or returns false if another has it. */
async function claim(id: string, now = new Date()): Promise<boolean> {
	const result = await prisma.dataExport.updateMany({
		where: {
			id,
			OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }],
		},
		data: { status: "running", lockedUntil: new Date(now.getTime() + LOCK_MS), startedAt: now, progress: 0, error: null },
	});
	return result.count > 0;
}

async function progress(id: string, percent: number, stage: string) {
	await prisma.dataExport
		.update({
			where: { id },
			data: { progress: Math.max(0, Math.min(99, Math.round(percent))), stage: stage.slice(0, 200), lockedUntil: new Date(Date.now() + LOCK_MS) },
		})
		.catch(() => undefined);
}

function safeEntry(value: string): string {
	return value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 90) || "_";
}

type Manifest = {
	format: "shield360-export";
	version: 1;
	kind: ExportKind;
	organisationId: string;
	subject?: string;
	identity?: { names: string[]; emails: string[] };
	createdAt: string;
	entries: { path: string; source: string; rows: number }[];
	skipped: { source: string; reason: string }[];
	excludedColumns: Record<string, string[]>;
	note: string;
};

/**
 * Build one export. Safe to call for an export another worker holds: the
 * claim decides, and the loser returns without doing anything.
 */
export async function runExport(id: string): Promise<"done" | "failed" | "not-claimed"> {
	if (!(await claim(id))) return "not-claimed";
	const job = await prisma.dataExport.findUnique({ where: { id } });
	if (!job) return "failed";
	const kind = job.kind === "person" ? "person" : "organisation";

	let tar: TarGzWriter | null = null;
	let sink: ArchiveSink | null = null;
	try {
		const free = freeBytes();
		if (free !== null && free < MIN_FREE_BYTES) throw new Error("NOT_ENOUGH_SPACE");

		const work = workDirFor(job.id);
		sink = openArchive(job.id);
		tar = new TarGzWriter(sink.target);
		const budget = maxExportBytes();
		let written = 0;

		const manifest: Manifest = {
			format: "shield360-export",
			version: 1,
			kind,
			organisationId: job.organisationId,
			...(job.subject ? { subject: job.subject } : {}),
			createdAt: new Date().toISOString(),
			entries: [],
			skipped: [],
			excludedColumns: {},
			note:
				"JSON Lines, one file per table. Secret values (vault values, passwords, tokens, keys, credentials) are not included; their names and metadata are.",
		};

		await progress(job.id, 1, "Finding databases");
		const databases = await organisationDatabases(job.organisationId);
		const identity = kind === "person" && job.subject ? await resolveIdentity(job.subject, databases) : null;
		if (identity) manifest.identity = identity;
		const who = identity ? quoted(identity) : null;

		const plans = [] as { db: (typeof databases)[number]; tables: Awaited<ReturnType<typeof listShield360Tables>> }[];
		for (const db of databases) {
			if (db.disposal === "skip") {
				manifest.skipped.push({ source: db.key, reason: db.reason });
				continue;
			}
			plans.push({ db, tables: await listShield360Tables(db.target) });
		}
		const recordSets =
			kind === "organisation"
				? organisationRecordSets(job.organisationId)
				: identity
					? personRecordSets(job.organisationId, identity)
					: [];
		const totalSteps = plans.reduce((n, p) => n + p.tables.length, 0) + recordSets.length + 1;
		let step = 0;
		const usedNames = new Set<string>();

		for (const { db, tables } of plans) {
			let folder = safeEntry(db.database);
			while (usedNames.has(folder)) folder = `${folder}_`;
			usedNames.add(folder);
			const tenant = `${TENANT_COLUMN} IN (${db.configIds.map((c) => `'${esc(c)}'`).join(", ")})`;

			for (const table of tables) {
				step += 1;
				await progress(job.id, (step / totalSteps) * 100, `${db.database}.${table.name}`);
				const source = `${db.database}.${table.name}`;

				let where: string | null = null;
				if (who) {
					const plan = personPredicate(db, table, who);
					if ("skipped" in plan) {
						manifest.skipped.push({ source, reason: plan.skipped });
						continue;
					}
					where = plan.where;
				} else if (!db.exclusive) {
					if (!table.hasTenantColumn) {
						manifest.skipped.push({ source, reason: "shared-database" });
						continue;
					}
					where = tenant;
				}

				const columns = exportColumns(table);
				const dropped = table.columns.filter((c) => isSecretColumn(table.name, c));
				if (dropped.length) manifest.excludedColumns[source] = dropped;
				if (!columns.length) {
					manifest.skipped.push({ source, reason: "only-secret-columns" });
					continue;
				}

				const file = path.join(work, `${step}.ndjson`);
				const { rows, bytes } = await chStreamToFile(
					db.target,
					`SELECT ${columns.map(ident).join(", ")} FROM ${ident(table.name)}${where ? ` WHERE ${where}` : ""}`,
					file,
					budget - written
				);
				written += bytes;
				const entry = `clickhouse/${folder}/${safeEntry(table.name)}.ndjson`;
				await tar.addFile(entry, file);
				rmSync(file, { force: true });
				manifest.entries.push({ path: entry, source, rows });
			}
		}

		for (const set of recordSets) {
			step += 1;
			await progress(job.id, (step / totalSteps) * 100, `postgres.${set.name}`);
			const file = path.join(work, `pg-${set.name}.ndjson`);
			const rows = await writeRecords(file, set.rows());
			const entry = `postgres/${safeEntry(set.name)}.ndjson`;
			await tar.addFile(entry, file);
			rmSync(file, { force: true });
			manifest.entries.push({ path: entry, source: `postgres.${set.name}`, rows });
		}

		await tar.addBuffer("manifest.json", JSON.stringify(manifest, null, 2));
		await tar.finish();
		tar = null;

		const { key, size } = await sink.commit();
		sink = null;
		const counts = Object.fromEntries(manifest.entries.map((e) => [e.path, e.rows]));
		const now = new Date();
		await prisma.dataExport.update({
			where: { id: job.id },
			data: {
				status: "ready",
				progress: 100,
				stage: null,
				storageKey: key,
				sizeBytes: BigInt(size),
				counts,
				completedAt: now,
				expiresAt: new Date(now.getTime() + EXPORT_TTL_DAYS * DAY_MS),
				lockedUntil: null,
			},
		});
		return "done";
	} catch (err) {
		tar?.abort();
		await sink?.abort().catch(() => undefined);
		const message = err instanceof Error ? err.message : String(err);
		consoleLog(`Export ${job.id} failed: ${message}`);
		await prisma.dataExport
			.update({
				where: { id: job.id },
				data: { status: "failed", error: publicError(message), lockedUntil: null, stage: null },
			})
			.catch(() => undefined);
		return "failed";
	} finally {
		removeWorkDir(job.id);
	}
}

/** What the owner is told. The detail stays in the server log. */
function publicError(message: string): string {
	if (message === "EXPORT_TOO_LARGE") return "too-large";
	if (message === "NOT_ENOUGH_SPACE") return "no-space";
	return "failed";
}

async function writeRecords(file: string, rows: AsyncIterable<Record<string, unknown>>): Promise<number> {
	const out = createWriteStream(file);
	let count = 0;
	const write = (line: string) =>
		new Promise<void>((resolve) => (out.write(line) ? resolve() : out.once("drain", () => resolve())));
	for await (const row of rows) {
		await write(JSON.stringify(row, (_k, v) => (typeof v === "bigint" ? v.toString() : v)) + "\n");
		count += 1;
	}
	await new Promise<void>((resolve, reject) => {
		out.on("error", reject);
		out.end(() => resolve());
	});
	return count;
}

/**
 * Remove archives past their expiry. The export's record is kept, marked
 * expired. An archive that cannot be removed now stays "ready" so the next
 * run tries again; it can no longer be downloaded either way, because a
 * download checks the expiry itself.
 */
export async function expireExports(now = new Date()): Promise<number> {
	const due = await prisma.dataExport.findMany({
		where: { status: "ready", expiresAt: { lt: now } },
		select: { id: true, storageKey: true },
	});
	let expired = 0;
	for (const row of due) {
		try {
			await removeArchive(row.storageKey);
		} catch (err) {
			consoleLog(`Export ${row.id} archive not removed: ${err instanceof Error ? err.message : String(err)}`);
			continue;
		}
		await prisma.dataExport.update({ where: { id: row.id }, data: { status: "expired", storageKey: null } });
		expired += 1;
	}
	return expired;
}

/**
 * The scheduled job: build what is queued (and anything a dead worker left
 * running), then expire what is old.
 */
export async function processExportQueue(limit = 3): Promise<{ built: number; failed: number; expired: number }> {
	const now = new Date();
	const due = await prisma.dataExport.findMany({
		where: { OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }] },
		orderBy: { createdAt: "asc" },
		take: limit,
		select: { id: true },
	});
	let built = 0;
	let failed = 0;
	for (const { id } of due) {
		const outcome = await runExport(id);
		if (outcome === "done") built += 1;
		if (outcome === "failed") failed += 1;
	}
	return { built, failed, expired: await expireExports(now) };
}

/**
 * The export for a download, only if it belongs to the organisation, is ready
 * and has not expired. Where its bytes are is asked separately
 * (archiveDownload), once the caller is authorised.
 */
export async function downloadableExport(organisationId: string, id: string) {
	if (!/^[a-z0-9]{10,40}$/.test(id)) return null;
	const row = await prisma.dataExport.findFirst({ where: { id, organisationId } });
	if (!row || row.status !== "ready" || !row.expiresAt || row.expiresAt <= new Date()) return null;
	if (!isArchiveKey(row.storageKey)) return null;
	return { row, key: row.storageKey };
}

export async function recordDownload(id: string) {
	await prisma.dataExport.update({ where: { id }, data: { downloadCount: { increment: 1 } } }).catch(() => undefined);
}
