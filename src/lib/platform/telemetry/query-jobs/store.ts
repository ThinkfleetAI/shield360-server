import "server-only";

import prisma from "@/lib/prisma";
import type { MetricParams } from "@/lib/platform/common";

// SHIELD: background telemetry queries — the records.
//
// A job belongs to the organisation, project and data source it was asked of
// and to the person who asked; every read and change here is narrowed by all
// of those the caller holds, so an id from another person or tenant is simply
// not found.

export type QueryJobSignal = "traces" | "exceptions";
export type QueryJobStatus = "queued" | "running" | "ready" | "failed" | "cancelled" | "expired";

/** Jobs a person may have queued or running at once. */
export const MAX_ACTIVE_JOBS_PER_PERSON = 3;
/** How long a result is kept. */
export const RESULT_TTL_DAYS = 7;
/** A claim lapses after this, so a worker that died does not strand a job. */
export const LOCK_MS = 30 * 60_000;

/** Who is asking, in which organisation and project. */
export type QueryJobOwner = {
	organisationId: string;
	projectId: string | null;
	userId: string;
};

export type QueryJobSummary = {
	id: string;
	signal: string;
	status: string;
	cancelRequested: boolean;
	rowsRead: number;
	totalRows: number;
	/** 0-100 while running, from ClickHouse's rows read of rows to read. */
	progress: number;
	resultRows: number;
	truncated: boolean;
	sizeBytes: number | null;
	error: string | null;
	window: { start: string | null; end: string | null };
	createdAt: Date;
	completedAt: Date | null;
	expiresAt: Date | null;
};

type Row = {
	id: string;
	signal: string;
	status: string;
	cancelRequested: boolean;
	rowsRead: bigint;
	totalRows: bigint;
	resultRows: number;
	truncated: boolean;
	sizeBytes: bigint | null;
	error: string | null;
	params: unknown;
	createdAt: Date;
	completedAt: Date | null;
	expiresAt: Date | null;
};

export function progressPercent(status: string, rowsRead: number, totalRows: number): number {
	if (status === "ready") return 100;
	if (status !== "running" || totalRows <= 0) return 0;
	return Math.max(0, Math.min(99, Math.floor((rowsRead / totalRows) * 100)));
}

export function summary(row: Row): QueryJobSummary {
	const rowsRead = Number(row.rowsRead);
	const totalRows = Number(row.totalRows);
	const params = (row.params || {}) as { timeLimit?: { start?: unknown; end?: unknown } };
	return {
		id: row.id,
		signal: row.signal,
		status: row.status,
		cancelRequested: row.cancelRequested,
		rowsRead,
		totalRows,
		progress: progressPercent(row.status, rowsRead, totalRows),
		resultRows: row.resultRows,
		truncated: row.truncated,
		sizeBytes: row.sizeBytes === null ? null : Number(row.sizeBytes),
		error: row.error,
		window: {
			start: params.timeLimit?.start ? String(params.timeLimit.start) : null,
			end: params.timeLimit?.end ? String(params.timeLimit.end) : null,
		},
		createdAt: row.createdAt,
		completedAt: row.completedAt,
		expiresAt: row.expiresAt,
	};
}

const ID = /^[a-z0-9]{10,40}$/;
export const isJobId = (value: unknown): value is string => typeof value === "string" && ID.test(value);

function ownedBy(owner: QueryJobOwner) {
	return {
		organisationId: owner.organisationId,
		projectId: owner.projectId,
		requestedByUserId: owner.userId,
	};
}

export type CreateResult = { ok: true; job: QueryJobSummary } | { ok: false; reason: "too-many" };

/** Queue a job, unless the person already has as many running as allowed. */
export async function createQueryJob(
	owner: QueryJobOwner,
	databaseConfigId: string,
	signal: QueryJobSignal,
	params: MetricParams
): Promise<CreateResult> {
	const active = await prisma.telemetryQueryJob.count({
		where: { ...ownedBy(owner), status: { in: ["queued", "running"] } },
	});
	if (active >= MAX_ACTIVE_JOBS_PER_PERSON) return { ok: false, reason: "too-many" };
	const created = await prisma.telemetryQueryJob.create({
		data: {
			organisationId: owner.organisationId,
			projectId: owner.projectId,
			databaseConfigId,
			requestedByUserId: owner.userId,
			signal,
			params: JSON.parse(JSON.stringify(params)),
		},
	});
	return { ok: true, job: summary(created) };
}

export async function listQueryJobs(owner: QueryJobOwner): Promise<QueryJobSummary[]> {
	const rows = await prisma.telemetryQueryJob.findMany({
		where: ownedBy(owner),
		orderBy: { createdAt: "desc" },
		take: 20,
	});
	return rows.map(summary);
}

export async function getQueryJob(owner: QueryJobOwner, id: string) {
	if (!isJobId(id)) return null;
	return prisma.telemetryQueryJob.findFirst({ where: { id, ...ownedBy(owner) } });
}

/**
 * Cancel a job: a queued one stops at once; a running one is flagged and the
 * worker kills its query within a couple of seconds.
 */
export async function cancelQueryJob(owner: QueryJobOwner, id: string): Promise<QueryJobSummary | null> {
	const job = await getQueryJob(owner, id);
	if (!job) return null;
	if (job.status === "queued") {
		await prisma.telemetryQueryJob.updateMany({
			where: { id, status: "queued" },
			data: { status: "cancelled", cancelRequested: true, completedAt: new Date() },
		});
	} else if (job.status === "running") {
		await prisma.telemetryQueryJob.updateMany({ where: { id, status: "running" }, data: { cancelRequested: true } });
	}
	const after = await prisma.telemetryQueryJob.findUnique({ where: { id } });
	return after ? summary(after) : null;
}

/** A finished, unexpired result the owner may download. */
export async function downloadableQueryJob(owner: QueryJobOwner, id: string) {
	const job = await getQueryJob(owner, id);
	if (!job || job.status !== "ready" || !job.storageKey || !job.expiresAt || job.expiresAt <= new Date()) return null;
	return job;
}
