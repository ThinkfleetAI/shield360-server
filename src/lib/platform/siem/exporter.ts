import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { consoleLog } from "@/utils/log";
import { decryptSecrets, redactError, type Settings } from "@/lib/platform/siem/config";
import { testEvent } from "@/lib/platform/siem/ocsf";
import { classify, DeliveryError, sendWithRetry, type ResolvedDestination, type SenderDeps } from "@/lib/platform/siem/senders";
import {
	configsInScope,
	readAudit,
	readClickHouseStream,
	streamsFor,
	validCursor,
	type ConfigRef,
	type Cursor,
	type ReadResult,
	type StreamSpec,
} from "@/lib/platform/siem/sources";
import { isSiemCategory, isSiemDestinationType, type SecurityEvent } from "@/lib/platform/siem/types";
// SHIELD: Wazuh — fewer batches a run, to stay under the manager API's request rate.
import { WAZUH_MAX_BATCHES_PER_RUN } from "@/lib/platform/siem/wazuh";

// The exporter: every minute, each due destination is claimed by one worker,
// and each of its streams is read from its cursor, sent, and only then moved
// on. A batch the destination refuses stays where it was and is sent again —
// delivery is at-least-once, and the stable event id is what lets a SIEM
// drop the duplicate.
//
// Bounded on every axis: BATCH_SIZE events per request, MAX_BATCHES per
// destination per run, RUN_BUDGET_MS of wall time per destination, and
// MAX_DESTINATIONS_PER_TICK per run. What does not fit waits for the next
// minute, and shows as lag.

export const BATCH_SIZE = 500;
export const MAX_BATCHES = 20;
export const RUN_BUDGET_MS = 40_000;
export const LEASE_MS = 5 * 60_000;
export const MAX_DESTINATIONS_PER_TICK = 50;
const CONCURRENCY = 4;
/** Backoff between runs after a failed delivery: 1, 2, 4 … 30 minutes. */
export const MAX_BACKOFF_MS = 30 * 60_000;

export type DestinationRow = {
	id: string;
	organisationId: string;
	projectId: string | null;
	name: string;
	type: string;
	settings: unknown;
	credentials: string | null;
	categories: string[];
	paused: boolean;
	startFrom: Date;
	cursors: unknown;
	consecutiveFailures: number;
	sentByHour: unknown;
};

export type ExportDeps = {
	now?: () => Date;
	/** Sends one batch (with its own retries). Defaults to sendWithRetry. */
	send?: (dest: ResolvedDestination, events: SecurityEvent[]) => Promise<unknown>;
	read?: (stream: StreamSpec, organisationId: string, scopeConfigs: ConfigRef[], categories: string[], cursor: Cursor, limit: number) => Promise<ReadResult>;
	configs?: (organisationId: string, projectId: string | null) => Promise<ConfigRef[]>;
	senderDeps?: SenderDeps;
	batchSize?: number;
	maxBatches?: number;
	budgetMs?: number;
};

export type ExportOutcome = {
	id: string;
	sent: number;
	failed: boolean;
	error?: string;
};

export function resolveDestination(row: Pick<DestinationRow, "id" | "organisationId" | "type" | "settings" | "credentials">): ResolvedDestination {
	if (!isSiemDestinationType(row.type)) throw new DeliveryError(getMessage().SIEM_ERROR_TYPE_INVALID, false);
	const settings = (row.settings && typeof row.settings === "object" ? row.settings : {}) as Settings;
	return { id: row.id, organisationId: row.organisationId, type: row.type, settings, secrets: decryptSecrets(row.credentials) };
}

/** The next wait after `failures` failed runs in a row. */
export function nextBackoffMs(failures: number, retryAfterSeconds?: number): number {
	const exp = Math.min(MAX_BACKOFF_MS, 60_000 * 2 ** Math.max(0, failures - 1));
	return Math.max(exp, Math.min(MAX_BACKOFF_MS, (retryAfterSeconds || 0) * 1000));
}

/** Adds this run's deliveries to the per-hour counts and drops hours older than a day. */
export function addSent(sentByHour: unknown, count: number, now: Date): Record<string, number> {
	const out: Record<string, number> = {};
	const cutoff = now.getTime() - 25 * 3600000;
	if (sentByHour && typeof sentByHour === "object") {
		for (const [hour, n] of Object.entries(sentByHour as Record<string, unknown>)) {
			const t = Date.parse(`${hour}:00:00Z`);
			if (Number.isFinite(t) && t >= cutoff && Number(n) > 0) out[hour] = Number(n);
		}
	}
	if (count > 0) {
		const hour = now.toISOString().slice(0, 13);
		out[hour] = (out[hour] || 0) + count;
	}
	return out;
}

async function defaultRead(
	stream: StreamSpec,
	organisationId: string,
	scopeConfigs: ConfigRef[],
	categories: string[],
	cursor: Cursor,
	limit: number,
	projectId: string | null
): Promise<ReadResult> {
	if (stream.kind === "audit") {
		return readAudit(
			{
				organisationId,
				databaseConfigIds: projectId ? scopeConfigs.map((c) => c.id) : undefined,
				categories: categories.filter(isSiemCategory),
			},
			cursor,
			limit
		);
	}
	return readClickHouseStream(stream, organisationId, cursor, limit);
}

/**
 * One run for one destination (already claimed). Moves each stream's cursor
 * only past events the destination accepted, and records health.
 */
export async function exportDestination(row: DestinationRow, deps: ExportDeps = {}): Promise<ExportOutcome> {
	const now = deps.now || (() => new Date());
	const started = now();
	const batchSize = deps.batchSize ?? BATCH_SIZE;
	const maxBatches = deps.maxBatches ?? (row.type === "wazuh" ? WAZUH_MAX_BATCHES_PER_RUN : MAX_BATCHES);
	const budgetMs = deps.budgetMs ?? RUN_BUDGET_MS;
	const send = deps.send || ((d: ResolvedDestination, e: SecurityEvent[]) => sendWithRetry(d, e, deps.senderDeps));
	const cursors: Record<string, Cursor> = { ...((row.cursors && typeof row.cursors === "object" ? row.cursors : {}) as Record<string, Cursor>) };
	const categories = row.categories.filter(isSiemCategory);

	let sent = 0;
	let batches = 0;
	let lagSeconds = 0;
	let sendFailure: DeliveryError | null = null;
	let readFailure: string | null = null;
	let dest: ResolvedDestination | null = null;

	try {
		dest = resolveDestination(row);
		const scopeConfigs = await (deps.configs || configsInScope)(row.organisationId, row.projectId);
		const read = deps.read
			? deps.read
			: (s: StreamSpec, org: string, cfgs: ConfigRef[], cats: string[], c: Cursor, n: number) => defaultRead(s, org, cfgs, cats, c, n, row.projectId);
		const lagOf = (iso: string) => Math.max(0, Math.round((now().getTime() - Date.parse(iso)) / 1000));

		for (const stream of streamsFor(categories, scopeConfigs)) {
			// How far behind this stream is left: zero once it has caught up,
			// else the age of the oldest event still waiting.
			let streamLag = 0;
			let outOfRoom = false;
			while (true) {
				if (batches >= maxBatches || now().getTime() - started.getTime() > budgetMs) {
					// Out of room this run; what is left waits for the next one.
					outOfRoom = true;
					break;
				}
				const cursor = validCursor(cursors[stream.key], row.startFrom);
				let result: ReadResult;
				try {
					result = await read(stream, row.organisationId, scopeConfigs, categories, cursor, batchSize);
				} catch (err) {
					// A source that cannot be read holds back only its own stream.
					readFailure = getMessage().SIEM_ERROR_READ_FAILED(stream.kind, redactError(err, [], 200));
					break;
				}
				if (!result.events.length || !result.next) {
					streamLag = 0;
					break;
				}
				batches++;
				try {
					await send(dest, result.events);
				} catch (err) {
					sendFailure = classify(err, Object.values(dest.secrets));
					streamLag = lagOf(result.events[0].time);
					break;
				}
				cursors[stream.key] = result.next;
				sent += result.events.length;
				if (!result.more) {
					streamLag = 0;
					break;
				}
				streamLag = lagOf(result.events[result.events.length - 1].time);
			}
			lagSeconds = Math.max(lagSeconds, streamLag);
			if (outOfRoom || sendFailure) break;
		}
	} catch (err) {
		sendFailure = classify(err, dest ? Object.values(dest.secrets) : []);
	}

	const finished = now();
	const secrets = dest ? Object.values(dest.secrets) : [];
	const failures = sendFailure ? row.consecutiveFailures + 1 : readFailure ? row.consecutiveFailures + 1 : 0;
	const error = sendFailure ? redactError(sendFailure.message, secrets) : readFailure ? redactError(readFailure, secrets) : null;

	// Conditional on startFrom: a backfill requested while this run was going
	// reset the cursors, and this run's cursors must not overwrite that.
	const written = await prisma.siemDestination.updateMany({
		where: { id: row.id, startFrom: row.startFrom },
		data: {
			cursors,
			lockedUntil: null,
			lastAttemptAt: finished,
			sentByHour: addSent(row.sentByHour, sent, finished),
			lagSeconds,
			consecutiveFailures: failures,
			...(error ? { lastError: error, lastErrorAt: finished } : { lastSuccessAt: finished }),
			// Only a refused delivery backs off; an unreadable source is tried again next minute.
			nextAttemptAt: sendFailure ? new Date(finished.getTime() + nextBackoffMs(failures, sendFailure.retryAfter)) : null,
		},
	});
	if (written.count === 0) {
		await prisma.siemDestination.updateMany({ where: { id: row.id }, data: { lockedUntil: null } });
	}

	if (error) consoleLog(`SIEM export ${row.id} (${row.type}) did not complete: ${error}`);
	return { id: row.id, sent, failed: !!error, error: error || undefined };
}

/** Takes the destination for this run, unless another run holds it. */
export async function claimDestination(id: string, now: Date): Promise<boolean> {
	const claimed = await prisma.siemDestination.updateMany({
		where: { id, paused: false, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
		data: { lockedUntil: new Date(now.getTime() + LEASE_MS) },
	});
	return claimed.count === 1;
}

const DESTINATION_SELECT = {
	id: true,
	organisationId: true,
	projectId: true,
	name: true,
	type: true,
	settings: true,
	credentials: true,
	categories: true,
	paused: true,
	startFrom: true,
	cursors: true,
	consecutiveFailures: true,
	sentByHour: true,
} as const;

/** The cron's entry point: every destination that is due, a few at a time. */
export async function runDueExports(deps: ExportDeps = {}): Promise<{ destinations: number; sent: number; failed: number }> {
	const now = (deps.now || (() => new Date()))();
	const due = await prisma.siemDestination.findMany({
		where: {
			paused: false,
			AND: [
				{ OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
				{ OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
			],
		},
		orderBy: { lastAttemptAt: { sort: "asc", nulls: "first" } },
		take: MAX_DESTINATIONS_PER_TICK,
		select: DESTINATION_SELECT,
	});

	let sent = 0;
	let failed = 0;
	let ran = 0;
	// SHIELD: product modules — SIEM export is Security's.
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	const queue = [...due];
	const worker = async () => {
		for (let row = queue.shift(); row; row = queue.shift()) {
			if (!(await gate.allows(row.organisationId))) continue;
			if (!(await claimDestination(row.id, now))) continue;
			ran++;
			try {
				const outcome = await exportDestination(row as DestinationRow, deps);
				sent += outcome.sent;
				if (outcome.failed) failed++;
			} catch (err) {
				failed++;
				consoleLog(`SIEM export ${row.id} crashed: ${redactError(err, [], 200)}`);
				await prisma.siemDestination.update({ where: { id: row.id }, data: { lockedUntil: null } }).catch(() => undefined);
			}
		}
	};
	await Promise.all(Array.from({ length: CONCURRENCY }, worker));
	return { destinations: ran, sent, failed };
}

/** "Send test event": one labelled event, no cursor involved. */
export async function sendTestEvent(
	row: Pick<DestinationRow, "id" | "organisationId" | "projectId" | "type" | "settings" | "credentials">,
	deps: { send?: ExportDeps["send"]; senderDeps?: SenderDeps; now?: () => Date } = {}
): Promise<{ ok: boolean; error?: string }> {
	let dest: ResolvedDestination | null = null;
	try {
		dest = resolveDestination(row);
		const event = testEvent({ organisationId: row.organisationId, projectId: row.projectId || undefined }, row.id, (deps.now || (() => new Date()))().getTime());
		const send = deps.send || ((d: ResolvedDestination, e: SecurityEvent[]) => sendWithRetry(d, e, deps.senderDeps, { attempts: 2 }));
		await send(dest, [event]);
		return { ok: true };
	} catch (err) {
		const secrets = dest ? Object.values(dest.secrets) : [];
		return { ok: false, error: redactError(classify(err, secrets).message, secrets) };
	}
}
