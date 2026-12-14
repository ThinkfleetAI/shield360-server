import { randomUUID } from "node:crypto";
import { applyInbound } from "@/lib/managed/relay/inbound";
import { ingestUrl, MAX_ACKS, RELAY_VERSION, signRelayToken, type BatchPayload, type RelayAck } from "@/lib/managed/relay/protocol";
import { redactSummary } from "@/lib/managed/relay/redaction";
import { auditRelay, relayLicence, relaySwitchedOff } from "@/lib/managed/relay/store";
import { buildRawSummary } from "@/lib/managed/relay/summary";
import { consoleLog } from "@/utils/log";

// SHIELD: managed relay — the sender. Every few minutes (cron.ts) each
// enabled relay posts one signed batch to its console:
//
//   - claimed first (lockedUntil), so two workers never send for the same
//     organisation; skipped while backing off after a failure
//   - only while the provider has a current grant and, self-hosted, a licence
//     is in force; the kill switch stops everything
//   - a fresh batch id and the next sequence number each time; the same
//     signed batch is retried up to three times within the tick, so a resend
//     after a lost response is recognised by the console as the same batch
//   - the slow sections at most hourly; the fast ones every time
//   - the response's messages are verified and applied (inbound.ts) and
//     acknowledged in the next batch
//
// A failure leaves a short code, never a response body, and the next try waits
// 1, 2, 4 … up to 60 minutes. Nothing here throws.

const db = async () => (await import("@/lib/prisma")).default;

type Env = Record<string, string | undefined>;
type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const FULL_INTERVAL_MS = 60 * 60_000;
const LOCK_MS = 2 * 60_000;
const REQUEST_TIMEOUT_MS = 15_000;
const ATTEMPTS = 3;
const RETRY_DELAYS_MS = [2_000, 5_000];
const BATCH_PER_TICK = 50;

export const relayBackoffMinutes = (failures: number) => Math.min(60, 2 ** Math.max(0, failures - 1));

type RelayRow = {
	id: string;
	organisationId: string;
	providerKey: string;
	consoleUrl: string;
	customerId: string;
	consoleKey: string;
	enrolCode: string | null;
	publicKey: string;
	privateKey: string;
	keyPinnedAt: Date | null;
	enabled: boolean;
	optIns: string[];
	seq: number;
	pendingAcks: unknown;
	fullSentAt: Date | null;
	failures: number;
};

export type RelayDeps = { now?: Date; env?: Env; fetchImpl?: FetchLike; sleep?: (ms: number) => Promise<void> };

function acksOf(value: unknown): RelayAck[] {
	return Array.isArray(value) ? (value.filter((a) => a && typeof a === "object" && typeof (a as RelayAck).id === "string") as RelayAck[]).slice(-MAX_ACKS) : [];
}

/** The batch this relay would send now, redacted, and whether it carries the slow sections. Also what Settings previews. */
export async function buildBatchSummary(row: Pick<RelayRow, "organisationId" | "providerKey" | "optIns" | "fullSentAt">, now: Date, forceFull = false) {
	const full = forceFull || !row.fullSentAt || now.getTime() - row.fullSentAt.getTime() >= FULL_INTERVAL_MS;
	const raw = await buildRawSummary(row.organisationId, { providerKey: row.providerKey, full, now });
	return { full, summary: redactSummary(raw, row.optIns) };
}

type PostOutcome = { ok: true; keyPinned: boolean; inbound: unknown } | { ok: false; error: string; retry: boolean };

async function post(url: string, token: string, fetchImpl: FetchLike): Promise<PostOutcome> {
	let response: Response;
	try {
		response = await fetchImpl(url, {
			method: "POST",
			redirect: "manual",
			headers: { "content-type": "application/json", "user-agent": "Shield360-managed-relay/1" },
			body: JSON.stringify({ batch: token }),
			signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
		});
	} catch (err) {
		const name = err instanceof Error ? err.name : "";
		return { ok: false, error: name === "TimeoutError" || name === "AbortError" ? "timeout" : "network", retry: true };
	}
	const body = (await response.json().catch(() => null)) as { data?: { keyPinned?: unknown; inbound?: unknown }; code?: unknown } | null;
	if (response.status < 200 || response.status >= 300) {
		const code = typeof body?.code === "string" && /^[a-z_]{1,32}$/.test(body.code) ? body.code : `http_${response.status}`;
		return { ok: false, error: code, retry: response.status >= 500 || response.status === 429 };
	}
	return { ok: true, keyPinned: body?.data?.keyPinned === true, inbound: body?.data?.inbound };
}

async function recordFailure(row: RelayRow, error: string, now: Date) {
	const prisma = await db();
	const failures = row.failures + 1;
	await prisma.managedRelay
		.update({ where: { id: row.id }, data: { lastAttemptAt: now, lastError: error.slice(0, 64), failures, nextAttemptAt: new Date(now.getTime() + relayBackoffMinutes(failures) * 60_000), lockedUntil: null } })
		.catch(() => undefined);
	// The first failure after a working spell is worth a record; the retries after it are not.
	if (failures === 1) await auditRelay({ userId: null, organisationId: row.organisationId }, "managed.relay.send", { error }, "failed");
	return { ok: false as const, error };
}

/** Sends one batch for a relay this worker has claimed. */
export async function sendRelayBatch(row: RelayRow, deps: RelayDeps = {}): Promise<{ ok: true; applied: number } | { ok: false; error: string }> {
	const now = deps.now ?? new Date();
	const env = deps.env ?? process.env;
	const fetchImpl: FetchLike = deps.fetchImpl ?? ((input, init) => fetch(input, init));
	const sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
	const prisma = await db();
	if (relaySwitchedOff(env)) return { ok: false, error: "switched_off" };
	const licence = await relayLicence(env);
	if (!licence.ok) return recordFailure(row, "licence", now);
	const { currentGrantTier } = await import("@/lib/managed/targets");
	const grant = await currentGrantTier(row.organisationId, now).catch(() => null);
	// No current grant: the provider is not let in, so nothing about the organisation leaves.
	if (!grant || grant.providerKey !== row.providerKey) return recordFailure(row, "no_grant", now);

	const { decryptValue, isEncrypted } = await import("@/utils/crypto");
	const privateKey = decryptValue(row.privateKey, { logErrors: false });
	if (!privateKey || isEncrypted(privateKey)) return recordFailure(row, "key_unavailable", now);
	const enrol = !row.keyPinnedAt && row.enrolCode ? decryptValue(row.enrolCode, { logErrors: false }) : null;

	const { full, summary } = await buildBatchSummary(row, now);
	const advanced = await prisma.managedRelay.update({ where: { id: row.id }, data: { seq: { increment: 1 } }, select: { seq: true } });
	const acks = acksOf(row.pendingAcks);
	const payload: BatchPayload = {
		v: RELAY_VERSION,
		kind: "batch",
		customerId: row.customerId,
		batchId: randomUUID().replace(/-/g, ""),
		seq: advanced.seq,
		issuedAt: now.toISOString(),
		...(row.keyPinnedAt ? {} : { publicKey: row.publicKey }),
		...(enrol && !isEncrypted(enrol) ? { enrol } : {}),
		licence: licence.licence,
		acks,
		summary,
	};
	const token = signRelayToken(payload, privateKey);
	let outcome: PostOutcome = { ok: false, error: "network", retry: true };
	for (let attempt = 0; attempt < ATTEMPTS; attempt++) {
		outcome = await post(ingestUrl(row.consoleUrl), token, fetchImpl);
		if (outcome.ok || !outcome.retry) break;
		if (attempt < ATTEMPTS - 1) await sleep(RETRY_DELAYS_MS[attempt] ?? 5_000);
	}
	if (!outcome.ok) return recordFailure(row, outcome.error, now);

	const newAcks = await applyInbound({ organisationId: row.organisationId, customerId: row.customerId, consoleKey: row.consoleKey, providerKey: row.providerKey }, outcome.inbound, now);
	const pinned = outcome.keyPinned && !row.keyPinnedAt;
	await prisma.managedRelay.update({
		where: { id: row.id },
		data: {
			lastSentAt: now,
			lastAttemptAt: now,
			lastError: null,
			failures: 0,
			nextAttemptAt: null,
			lockedUntil: null,
			// The acknowledgements sent were accepted with the batch; only the new ones wait.
			pendingAcks: newAcks as unknown as object,
			...(full ? { fullSentAt: now } : {}),
			...(pinned ? { keyPinnedAt: now, enrolCode: null } : {}),
		},
	});
	if (pinned) await auditRelay({ userId: null, organisationId: row.organisationId }, "managed.relay.key_pinned", {});
	// What left, once an hour: section names and row counts, never the rows.
	if (full) {
		const counts = Object.fromEntries(Object.entries(summary).map(([k, v]) => [k, Array.isArray(v) ? v.length : 1]));
		await auditRelay({ userId: null, organisationId: row.organisationId }, "managed.relay.send", { seq: advanced.seq, sections: counts, optIns: row.optIns.join(",") || "none", acks: acks.length, applied: newAcks.length });
	}
	return { ok: true, applied: newAcks.length };
}

/** One tick: every enabled relay that is due, each claimed before it sends. Never throws. */
export async function runRelayTick(deps: RelayDeps = {}): Promise<{ sent: number; failed: number }> {
	const now = deps.now ?? new Date();
	if (relaySwitchedOff(deps.env ?? process.env)) return { sent: 0, failed: 0 };
	let sent = 0;
	let failed = 0;
	try {
		const prisma = await db();
		const due = await prisma.managedRelay.findMany({
			where: { enabled: true, OR: [{ nextAttemptAt: null }, { nextAttemptAt: { lte: now } }] },
			select: { id: true },
			take: BATCH_PER_TICK,
		});
		for (const { id } of due) {
			const claimed = await prisma.managedRelay.updateMany({
				where: { id, enabled: true, OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }] },
				data: { lockedUntil: new Date(now.getTime() + LOCK_MS) },
			});
			if (!claimed.count) continue;
			const row = (await prisma.managedRelay.findUnique({ where: { id } })) as RelayRow | null;
			if (!row?.enabled) continue;
			try {
				const result = await sendRelayBatch(row, { ...deps, now });
				if (result.ok) sent += 1;
				else failed += 1;
			} catch (err) {
				failed += 1;
				consoleLog(`Managed relay send failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
				await prisma.managedRelay.update({ where: { id }, data: { lockedUntil: null } }).catch(() => undefined);
			}
		}
	} catch (err) {
		consoleLog(`Managed relay tick failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
	return { sent, failed };
}
