import {
	batchFreshness,
	constantTimeEqualText,
	decodeRelayToken,
	hashEnrolCode,
	licenceInForce,
	MAX_INBOUND_PER_RESPONSE,
	parseBatchPayload,
	verifyRelaySignature,
	type BatchPayload,
} from "@/lib/managed/relay/protocol";
import { readRelaySummary } from "@/lib/managed/relay/redaction";
import { syncItems } from "@/lib/ops/queue";

// SHIELD: operator console — receiving a customer relay's batch.
//
// Nothing in a batch is believed until all of this holds, in order:
//
//   1. it is a well-formed S360R1 batch naming a customer this console has
//      and has not disabled
//   2. its signature verifies against the customer's pinned key; or, the
//      first time, the batch carries the one-time enrolment code (compared
//      as a hash, without a timing signal, before its expiry) and is signed
//      by the key it offers, which is then pinned. A batch offering any other
//      key once one is pinned is refused.
//   3. it was issued in the last 15 minutes (and not ahead of this clock)
//   4. it is not a replay: a batch id seen before is answered as a duplicate
//      and changes nothing; an unseen one with a sequence number at or below
//      the last accepted is refused
//   5. self-hosted customers: it carries the registered licence (and
//      deployment) id, in force
//
// Then its summary is read through the relay's allow-list again, merged into
// the customer's snapshot, the queue is brought up to date, the month counts
// stored and the acknowledgements recorded; and the answer carries the
// messages still waiting for that customer, and only that customer.

const db = async () => (await import("@/lib/prisma")).default;
const DAY_MS = 86_400_000;
const PRUNE_AFTER_MS = 30 * DAY_MS;

export type IngestRefusal =
	| "malformed"
	| "unknown_customer"
	| "disabled"
	| "bad_signature"
	| "key_required"
	| "key_mismatch"
	| "enrol_invalid"
	| "expired"
	| "future"
	| "replayed"
	| "licence";

export type IngestOutcome =
	| { ok: true; customerId: string; duplicate: boolean; pinned: boolean; inbound: string[] }
	| { ok: false; reason: IngestRefusal; customerId?: string };

type Customer = {
	id: string;
	status: string;
	licenseId: string | null;
	deploymentId: string | null;
	enrolCodeHash: string | null;
	enrolExpiresAt: Date | null;
	publicKey: string | null;
	lastSeq: number;
	snapshot: unknown;
};

/** Steps 2 to 5 for a decoded batch and its customer. Pure. */
export function checkBatch(
	customer: Customer,
	batch: BatchPayload,
	decoded: Parameters<typeof verifyRelaySignature>[0],
	now = new Date()
): { ok: true; pin: string | null } | { ok: false; reason: IngestRefusal } {
	if (customer.status !== "active") return { ok: false, reason: "disabled" };
	let pin: string | null = null;
	if (customer.publicKey) {
		if (batch.publicKey && !constantTimeEqualText(batch.publicKey, customer.publicKey)) return { ok: false, reason: "key_mismatch" };
		if (!verifyRelaySignature(decoded, customer.publicKey)) return { ok: false, reason: "bad_signature" };
	} else {
		if (!batch.publicKey) return { ok: false, reason: "key_required" };
		if (!batch.enrol || !customer.enrolCodeHash || !customer.enrolExpiresAt || customer.enrolExpiresAt.getTime() <= now.getTime()) return { ok: false, reason: "enrol_invalid" };
		if (!constantTimeEqualText(hashEnrolCode(batch.enrol), customer.enrolCodeHash)) return { ok: false, reason: "enrol_invalid" };
		if (!verifyRelaySignature(decoded, batch.publicKey)) return { ok: false, reason: "bad_signature" };
		pin = batch.publicKey;
	}
	const fresh = batchFreshness(batch.issuedAt, now);
	if (fresh !== "fresh") return { ok: false, reason: fresh };
	if (customer.licenseId) {
		const licence = batch.licence;
		if (!licence || !constantTimeEqualText(licence.id, customer.licenseId)) return { ok: false, reason: "licence" };
		if (customer.deploymentId && licence.deploymentId !== customer.deploymentId) return { ok: false, reason: "licence" };
		if (!licenceInForce(licence, now)) return { ok: false, reason: "licence" };
	}
	return { ok: true, pin };
}

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Messages waiting for one customer: in date, not yet acknowledged, oldest first. */
async function pendingFor(customerId: string, now: Date): Promise<string[]> {
	const prisma = await db();
	const waiting = await prisma.opsOutbound.findMany({
		where: { customerId, ackedAt: null, expiresAt: { gt: now } },
		orderBy: { createdAt: "asc" },
		take: MAX_INBOUND_PER_RESPONSE,
		select: { id: true, token: true, deliveredAt: true },
	});
	const first = waiting.filter((w) => !w.deliveredAt).map((w) => w.id);
	if (first.length) await prisma.opsOutbound.updateMany({ where: { customerId, id: { in: first } }, data: { deliveredAt: now } });
	return waiting.map((w) => w.token);
}

export async function receiveBatch(token: unknown, now = new Date()): Promise<IngestOutcome> {
	const decoded = decodeRelayToken(token);
	const batch = decoded ? parseBatchPayload(decoded.raw) : null;
	if (!decoded || !batch) return { ok: false, reason: "malformed" };
	const prisma = await db();
	const customer = await prisma.opsCustomer.findUnique({
		where: { id: batch.customerId },
		select: { id: true, status: true, licenseId: true, deploymentId: true, enrolCodeHash: true, enrolExpiresAt: true, publicKey: true, lastSeq: true, snapshot: true },
	});
	if (!customer) return { ok: false, reason: "unknown_customer" };
	const checked = checkBatch(customer, batch, decoded, now);
	if (!checked.ok) return { ok: false, reason: checked.reason, customerId: customer.id };

	const seen = await prisma.opsBatch.findUnique({ where: { customerId_batchId: { customerId: customer.id, batchId: batch.batchId } }, select: { id: true } });
	if (seen) return { ok: true, customerId: customer.id, duplicate: true, pinned: false, inbound: await pendingFor(customer.id, now) };
	if (batch.seq <= customer.lastSeq) return { ok: false, reason: "replayed", customerId: customer.id };

	const summary = readRelaySummary(batch.summary);
	const snapshot = { ...(isObject(customer.snapshot) ? customer.snapshot : {}), ...summary, receivedAt: now.toISOString() };
	const grant = isObject(summary.grant) ? summary.grant : null;
	try {
		await prisma.$transaction(async (tx) => {
			await tx.opsBatch.create({ data: { customerId: customer.id, batchId: batch.batchId, seq: batch.seq, issuedAt: new Date(batch.issuedAt), receivedAt: now } });
			// Only a later sequence number moves the customer on: two racing deliveries cannot both land.
			const moved = await tx.opsCustomer.updateMany({
				where: { id: customer.id, lastSeq: { lt: batch.seq }, ...(checked.pin ? { publicKey: null } : {}) },
				data: {
					lastSeq: batch.seq,
					lastBatchAt: now,
					snapshot: snapshot as object,
					...(grant && typeof grant.tier === "string" ? { tier: grant.tier } : {}),
					...(checked.pin ? { publicKey: checked.pin, keyPinnedAt: now, enrolCodeHash: null, enrolExpiresAt: null } : {}),
				},
			});
			if (!moved.count) throw new Error("replayed");
		});
	} catch (err) {
		if ((err as { code?: string } | null)?.code === "P2002") return { ok: true, customerId: customer.id, duplicate: true, pinned: false, inbound: await pendingFor(customer.id, now) };
		if (err instanceof Error && err.message === "replayed") return { ok: false, reason: "replayed", customerId: customer.id };
		throw err;
	}

	await syncItems(customer.id, summary, now);
	if (Array.isArray(summary.months)) {
		for (const month of summary.months as Record<string, unknown>[]) {
			if (typeof month.month !== "string" || !/^\d{4}-\d{2}$/.test(month.month)) continue;
			await prisma.opsCustomerMonth.upsert({
				where: { customerId_month: { customerId: customer.id, month: month.month } },
				create: { customerId: customer.id, month: month.month, data: month as object },
				update: { data: month as object },
			});
		}
	}
	for (const ack of batch.acks) {
		await prisma.opsOutbound.updateMany({
			where: { id: ack.id, customerId: customer.id, ackedAt: null },
			data: { ackedAt: now, outcome: ack.outcome, reason: ack.reason ?? null, resultRef: ack.ref ?? null },
		});
	}
	await prisma.opsBatch.deleteMany({ where: { customerId: customer.id, receivedAt: { lt: new Date(now.getTime() - PRUNE_AFTER_MS) } } });
	return { ok: true, customerId: customer.id, duplicate: false, pinned: !!checked.pin, inbound: await pendingFor(customer.id, now) };
}
