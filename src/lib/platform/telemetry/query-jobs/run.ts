import "server-only";

import { createGzip } from "zlib";
import { createClient, type ClickHouseClient } from "@clickhouse/client";

import prisma from "@/lib/prisma";
import type { MetricParams } from "@/lib/platform/common";
import { getDBConfigByIdForBackground } from "@/lib/db-config";
import { resolveTracesTableRef } from "@/lib/platform/connectors/datasource/clickhouse/direct-read";
import { orderRowsByKeys, type ListCursor, type ListKey } from "@/lib/platform/request/list-page";
import { openStreamedResult, removeArchive, type ArchiveSink } from "@/lib/offboarding/storage";
import { openDatabaseConfigPassword } from "@/lib/tenancy/db-config-password";
import { backgroundClickHouseLimits, tenantClickHouseLimits } from "@/lib/tenancy/clickhouse-guardrails";
import { getFilterWhereCondition } from "@/helpers/server/platform";
import { constructURL, parseQueryStringToObject } from "@/utils/parser";
import { consoleLog } from "@/utils/log";
import { LOCK_MS, RESULT_TTL_DAYS } from "./store";
import { countSql, filterClauseParams, maxResultRows, PAGE_ROWS, pageKeysSql, pageRowsSql } from "./sql";

// SHIELD: background telemetry queries — the worker.
//
// Jobs are only ever queued by the web request; the scheduled job runs them
// (processQueryJobQueue), a few at a time across the fleet and per
// organisation, each claimed with a conditional update so two workers never
// run one.
//
// A job is read a page at a time in two phases (sql.ts): the page's keys,
// newest first, from the narrow columns — or the slim trace index when it
// holds the window — then those rows in full. Memory is one page, whatever
// the result. Rows go through gzip straight into storage
// (offboarding/storage.ts openStreamedResult): an S3 multipart upload, or the
// archive encryption into a local file — never a plaintext copy on disk.
// Progress is rows written of rows matched; between pages the job is checked
// for a cancel request, and a cancel aborts the page in flight.
//
// The queries run on the tenant's background login when it has one — its own
// profile and quota, apart from the quota ingest and the pages share — and
// otherwise on its SELECT-only login; always readonly=1, with a time cap no
// higher than that login allows.

const DAY_MS = 86_400_000;

type Env = Record<string, string | undefined>;

export function queryJobSettings(loginCapSeconds: number, env: Env = process.env) {
	const configured = Number(env.SHIELD360_QUERY_JOB_MAX_SECONDS);
	const seconds = Math.min(Number.isFinite(configured) && configured > 0 ? configured : 1200, loginCapSeconds);
	return {
		max_execution_time: seconds,
		max_threads: 2,
		readonly: "1",
		// A worker that goes away, or a cancel, takes the query with it.
		cancel_http_readonly_queries_on_client_close: 1,
	} as const;
}

/** Jobs running at once across the fleet, and per organisation. */
export function queryJobCaps(env: Env = process.env): { global: number; perOrganisation: number } {
	const value = (raw: string | undefined, fallback: number) => {
		const parsed = Number(raw);
		return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
	};
	return {
		global: value(env.SHIELD360_QUERY_JOB_MAX_RUNNING, 4),
		perOrganisation: value(env.SHIELD360_QUERY_JOB_MAX_RUNNING_PER_ORG, 2),
	};
}

type Login = { client: ClickHouseClient; capSeconds: number };

async function connect(databaseConfigId: string): Promise<Login> {
	const config = await getDBConfigByIdForBackground({ id: databaseConfigId });
	if (!config) throw new Error("DATABASE_CONFIG_NOT_FOUND");
	const { backgroundConfigFor } = await import("@/lib/tenancy/background-credentials");
	const background = await backgroundConfigFor(config);
	let login = background;
	let capSeconds = backgroundClickHouseLimits().maxExecutionSeconds;
	if (!login) {
		const { readerConfigFor } = await import("@/lib/tenancy/read-credentials");
		login = await readerConfigFor(config);
		capSeconds = tenantClickHouseLimits().read.maxExecutionSeconds;
	}
	const client = createClient({
		url: constructURL(login.host, login.port),
		username: login.username,
		password: openDatabaseConfigPassword(login.password),
		database: login.database,
		http_headers: parseQueryStringToObject(login.query || ""),
		request_timeout: (capSeconds + 60) * 1000,
	});
	return { client, capSeconds };
}

async function claim(id: string, now = new Date()): Promise<boolean> {
	const result = await prisma.telemetryQueryJob.updateMany({
		where: { id, cancelRequested: false, OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }] },
		data: { status: "running", lockedUntil: new Date(now.getTime() + LOCK_MS), startedAt: now, rowsRead: 0, totalRows: 0, error: null },
	});
	return result.count > 0;
}

/** What the person is told. The detail stays in the server log. */
export function publicQueryError(message: string): string {
	if (/TIMEOUT_EXCEEDED|Timeout exceeded|max_execution_time/i.test(message)) return "timeout";
	if (/TOO_MANY_ROWS|TOO_MANY_BYTES|MEMORY_LIMIT_EXCEEDED|QUOTA_EXCEEDED|limit for/i.test(message)) return "too-large";
	return "failed";
}

class Cancelled extends Error {}

/** Writes text into a stream, waiting when it asks to. */
function writer(stream: NodeJS.WritableStream) {
	return (text: string) =>
		new Promise<void>((resolve, reject) => {
			const onError = (err: Error) => reject(err);
			stream.once("error", onError);
			const ok = stream.write(text, () => undefined);
			const done = () => {
				stream.off("error", onError);
				resolve();
			};
			if (ok) done();
			else stream.once("drain", done);
		});
}

export type PageReader = {
	count(): Promise<number | null>;
	keys(cursor: ListCursor | null, offset: number, limit: number): Promise<ListKey[]>;
	rows(keys: ListKey[]): Promise<Record<string, unknown>[]>;
};

/**
 * Write the result a page at a time. `checkCancel` is asked between pages;
 * `progress` gets rows written and rows matched.
 */
export async function writePages(opts: {
	reader: PageReader;
	limit: number;
	out: NodeJS.WritableStream;
	checkCancel: () => Promise<boolean>;
	progress: (written: number, total: number) => Promise<void>;
	pageRows?: number;
}): Promise<{ rows: number; truncated: boolean; total: number }> {
	const write = writer(opts.out);
	const total = (await opts.reader.count()) ?? 0;
	await opts.progress(0, Math.min(total, opts.limit));
	let written = 0;
	let cursor: ListCursor | null = null;
	let truncated = false;
	const pageRows = opts.pageRows ?? PAGE_ROWS;
	for (;;) {
		if (await opts.checkCancel()) throw new Cancelled("CANCELLED");
		if (written >= opts.limit) {
			// One more key says whether anything was left out.
			truncated = (await opts.reader.keys(cursor, written, 1)).length > 0;
			break;
		}
		const keys = await opts.reader.keys(cursor, written, Math.min(pageRows, opts.limit - written));
		if (!keys.length) break;
		const rows = orderRowsByKeys(keys, await opts.reader.rows(keys));
		let chunk = "";
		for (const row of rows) chunk += `${JSON.stringify(row)}\n`;
		if (chunk) await write(chunk);
		written += rows.length;
		const last = keys[keys.length - 1];
		cursor = { ts: String(last.ts), spanId: String(last.SpanId) };
		await opts.progress(written, Math.max(Math.min(total, opts.limit), written));
		if (keys.length < Math.min(pageRows, opts.limit)) break;
	}
	return { rows: written, truncated, total };
}

/** Run one job. Safe to call for a job another worker holds: the claim decides. */
export async function runQueryJob(id: string): Promise<"done" | "failed" | "cancelled" | "not-claimed"> {
	if (!(await claim(id))) return "not-claimed";
	const job = await prisma.telemetryQueryJob.findUnique({ where: { id } });
	if (!job) return "failed";

	const abort = new AbortController();
	let login: Login | null = null;
	let sink: ArchiveSink | null = null;
	let cancelled = false;
	try {
		const tracesTable = await resolveTracesTableRef(job.databaseConfigId);
		const params = { ...(job.params as unknown as MetricParams), databaseConfigId: job.databaseConfigId };
		const limit = maxResultRows();
		login = await connect(job.databaseConfigId);
		const settings = queryJobSettings(login.capSeconds);
		const client = login.client;
		// SHIELD: shared filter bar — the clauses' bound values (query-jobs/sql.ts).
		const queryParams = filterClauseParams(params);
		const select = async (query: string) => {
			const result = await client.query({
				query,
				format: "JSONEachRow",
				clickhouse_settings: settings as never,
				abort_signal: abort.signal,
				...(Object.keys(queryParams).length ? { query_params: queryParams } : {}),
			});
			return (await result.json()) as Record<string, unknown>[];
		};

		// Keys from the trace index when it holds the window (and rollup reads
		// are on); otherwise from otel_traces' narrow columns.
		const { indexKeyPlan } = await import("@/lib/platform/telemetry/trace-rollups/index-keys");
		const keyPlan = await indexKeyPlan(params, {
			tracesTable,
			run: async (q) => {
				try {
					return { err: null, data: await select(q) };
				} catch (err) {
					return { err, data: [] };
				}
			},
		}).catch(() => null);
		const reader: PageReader = {
			async count() {
				try {
					const rows = await select(countSql(tracesTable, params));
					return Number(rows[0]?.total ?? 0) || 0;
				} catch {
					return null;
				}
			},
			async keys(cursor, offset, n) {
				return (await select(
					pageKeysSql({
						table: keyPlan?.table ?? tracesTable,
						where: keyPlan?.where ?? getFilterWhereCondition(params, true, {}),
						params,
						limit: n,
						offset,
						cursor,
					})
				)) as unknown as ListKey[];
			},
			async rows(keys) {
				return select(pageRowsSql({ tracesTable, params, keys }));
			},
		};

		sink = openStreamedResult(job.id);
		const gzip = createGzip();
		gzip.pipe(sink.target as NodeJS.WritableStream);
		const result = await writePages({
			reader,
			limit,
			out: gzip,
			checkCancel: async () => {
				const current = await prisma.telemetryQueryJob.findUnique({ where: { id }, select: { cancelRequested: true } }).catch(() => null);
				if (current?.cancelRequested) {
					cancelled = true;
					abort.abort();
				}
				return cancelled;
			},
			progress: async (written, total) => {
				await prisma.telemetryQueryJob
					.update({ where: { id }, data: { rowsRead: BigInt(written), totalRows: BigInt(total), lockedUntil: new Date(Date.now() + LOCK_MS) } })
					.catch(() => undefined);
			},
		});
		// Everything gzip produced has gone into the sink once its readable side ends.
		const flushed = new Promise<void>((resolve, reject) => {
			gzip.once("end", () => resolve());
			gzip.once("error", reject);
		});
		gzip.end();
		await flushed;
		const { key, size } = await sink.commit();
		sink = null;
		const now = new Date();
		await prisma.telemetryQueryJob.update({
			where: { id },
			data: {
				status: "ready",
				storageKey: key,
				sizeBytes: BigInt(size),
				resultRows: result.rows,
				truncated: result.truncated,
				rowsRead: BigInt(result.rows),
				totalRows: BigInt(Math.max(result.rows, Math.min(result.total, limit))),
				completedAt: now,
				expiresAt: new Date(now.getTime() + RESULT_TTL_DAYS * DAY_MS),
				lockedUntil: null,
			},
		});
		return "done";
	} catch (err) {
		await sink?.abort().catch(() => undefined);
		const message = err instanceof Error ? err.message : String(err);
		if (cancelled || err instanceof Cancelled) {
			await prisma.telemetryQueryJob
				.update({ where: { id }, data: { status: "cancelled", completedAt: new Date(), lockedUntil: null } })
				.catch(() => undefined);
			return "cancelled";
		}
		consoleLog(`Telemetry query job ${id} failed: ${message.slice(0, 500)}`);
		await prisma.telemetryQueryJob
			.update({ where: { id }, data: { status: "failed", error: publicQueryError(message), lockedUntil: null } })
			.catch(() => undefined);
		return "failed";
	} finally {
		abort.abort();
		await login?.client.close().catch(() => undefined);
	}
}

/** Remove results past their expiry; the record stays, marked expired. */
export async function expireQueryJobs(now = new Date()): Promise<number> {
	const due = await prisma.telemetryQueryJob.findMany({
		where: { status: "ready", expiresAt: { lt: now } },
		select: { id: true, storageKey: true },
	});
	let expired = 0;
	for (const row of due) {
		try {
			await removeArchive(row.storageKey);
		} catch (err) {
			consoleLog(`Telemetry query job ${row.id} result not removed: ${err instanceof Error ? err.message : String(err)}`);
			continue;
		}
		await prisma.telemetryQueryJob.update({ where: { id: row.id }, data: { status: "expired", storageKey: null } });
		expired += 1;
	}
	return expired;
}

/**
 * The scheduled job: run what is queued (and what a dead worker left), within
 * the fleet-wide and per-organisation caps, then expire old results.
 */
export async function processQueryJobQueue(
	limit = 2,
	caps = queryJobCaps()
): Promise<{ done: number; failed: number; cancelled: number; expired: number; deferred: number }> {
	const now = new Date();
	// A running job whose worker died with a cancel pending is simply cancelled.
	await prisma.telemetryQueryJob.updateMany({
		where: { status: "running", cancelRequested: true, lockedUntil: { lt: now } },
		data: { status: "cancelled", completedAt: now, lockedUntil: null },
	});
	const due = await prisma.telemetryQueryJob.findMany({
		where: { cancelRequested: false, OR: [{ status: "queued" }, { status: "running", lockedUntil: { lt: now } }] },
		orderBy: { createdAt: "asc" },
		take: 50,
		select: { id: true, organisationId: true },
	});
	const counts = { done: 0, failed: 0, cancelled: 0, deferred: 0 };
	let started = 0;
	for (const { id, organisationId } of due) {
		if (started >= limit) break;
		// Counted afresh before each job: other workers may be running some.
		const running = await prisma.telemetryQueryJob.findMany({
			where: { status: "running", lockedUntil: { gte: new Date() } },
			select: { organisationId: true },
		});
		if (running.length >= caps.global) {
			counts.deferred += due.length - started;
			break;
		}
		if (running.filter((r) => r.organisationId === organisationId).length >= caps.perOrganisation) {
			counts.deferred += 1;
			continue;
		}
		started += 1;
		const outcome = await runQueryJob(id);
		if (outcome === "done") counts.done += 1;
		if (outcome === "failed") counts.failed += 1;
		if (outcome === "cancelled") counts.cancelled += 1;
	}
	return { ...counts, expired: await expireQueryJobs(now) };
}

/**
 * Remove every stored result of an organisation's background queries, and
 * mark them expired: when its data is deleted, or a person's erased (a
 * result may hold their spans). Returns how many were removed; an archive
 * that cannot be removed now is thrown, so the caller can retry.
 */
export async function purgeQueryJobResults(organisationId: string): Promise<number> {
	const rows = await prisma.telemetryQueryJob.findMany({
		where: { organisationId, storageKey: { not: null } },
		select: { id: true, storageKey: true },
	});
	for (const row of rows) {
		await removeArchive(row.storageKey);
		await prisma.telemetryQueryJob.update({ where: { id: row.id }, data: { status: "expired", storageKey: null } });
	}
	// Anything still queued or running would write a result after this.
	await prisma.telemetryQueryJob.updateMany({
		where: { organisationId, status: { in: ["queued", "running"] } },
		data: { cancelRequested: true },
	});
	return rows.length;
}
