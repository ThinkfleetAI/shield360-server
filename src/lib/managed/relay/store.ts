import getMessage from "@/constants/messages";
import { ManagedError } from "@/lib/managed/grants";
import { generateRelayKeyPair, relayKeyFingerprint, type ConnectionInfo, type RelayLicence } from "@/lib/managed/relay/protocol";
import { isRelayOptIn, type RelayOptIn } from "@/lib/managed/relay/redaction";
import { consoleLog } from "@/utils/log";

// SHIELD: managed relay — the relay's settings for one organisation: connect
// it to an operator console (from a connection string), turn it on and off,
// choose the opt-in fields, disconnect. Off by default: connecting does not
// turn it on, and nothing is sent while the organisation's provider has no
// current grant. Every change is audited.
//
// The install-wide kill switch, SHIELD360_MANAGED_RELAY=off, stops every
// organisation's relay at once: nothing is sent and nothing that comes back
// is applied, whatever the settings say.

const db = async () => (await import("@/lib/prisma")).default;
type Env = Record<string, string | undefined>;

export function relaySwitchedOff(env: Env = process.env): boolean {
	return ["off", "false", "0", "no", "disabled"].includes((env.SHIELD360_MANAGED_RELAY || "").trim().toLowerCase());
}

export type LicenceCheck = { ok: true; licence: RelayLicence | null } | { ok: false; reason: "licence" };

/**
 * The licence a batch carries. On the hosted service none is needed; on a
 * self-hosted install only one in force (valid, expiring or in its grace)
 * lets the relay send, and the console checks it again against the customer.
 */
export async function relayLicence(env: Env = process.env): Promise<LicenceCheck> {
	try {
		const { licenseRequired } = await import("@/lib/licensing/required");
		if (!licenseRequired(env)) return { ok: true, licence: null };
		const { getLicenseStatus } = await import("@/lib/licensing/status");
		const status = await getLicenseStatus();
		const license = status.license;
		if (!license || !["valid", "expiring", "grace"].includes(status.state)) return { ok: false, reason: "licence" };
		return { ok: true, licence: { id: license.licenseId, deploymentId: status.deploymentId ?? license.deploymentId ?? null, expiresAt: license.expiresAt, graceDays: license.graceDays } };
	} catch {
		return { ok: false, reason: "licence" };
	}
}

type Actor = { userId: string; organisationId: string };

export async function auditRelay(actor: { userId: string | null; organisationId: string; providerKey?: string }, action: string, metadata: Record<string, unknown>, outcome: "success" | "failed" | "denied" = "success") {
	try {
		const { writeAuditEvent } = await import("@/lib/audit/record");
		await writeAuditEvent(
			{ category: "change", action, outcome, targetType: "managed_relay", targetId: actor.organisationId, metadata },
			{
				actorType: actor.userId ? "user" : "system",
				...(actor.userId ? { actorId: actor.userId } : {}),
				organisationId: actor.organisationId,
				...(!actor.userId && actor.providerKey ? { onBehalfOf: `provider:${actor.providerKey}` } : {}),
			}
		);
	} catch (err) {
		consoleLog(`Managed relay audit failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`);
	}
}

export type RelayStatus = {
	connected: boolean;
	enabled: boolean;
	switchedOff: boolean;
	consoleHost: string | null;
	customerId: string | null;
	keyFingerprint: string | null;
	consoleKeyFingerprint: string | null;
	keyPinned: boolean;
	optIns: RelayOptIn[];
	lastSentAt: string | null;
	lastAttemptAt: string | null;
	lastError: string | null;
	nextAttemptAt: string | null;
	inbound: { applied: number; refused: number; last: { type: string; outcome: string; reason: string | null; at: string }[] };
};

const hostOf = (url: string) => {
	try {
		return new URL(url).host;
	} catch {
		return null;
	}
};

export async function relayStatus(organisationId: string, env: Env = process.env): Promise<RelayStatus> {
	const prisma = await db();
	const row = await prisma.managedRelay.findUnique({ where: { organisationId } });
	const [applied, refused, last] = row
		? await Promise.all([
				prisma.managedRelayInbound.count({ where: { organisationId, outcome: "applied" } }),
				prisma.managedRelayInbound.count({ where: { organisationId, outcome: "refused" } }),
				prisma.managedRelayInbound.findMany({ where: { organisationId }, orderBy: { createdAt: "desc" }, take: 10, select: { type: true, outcome: true, reason: true, createdAt: true } }),
			])
		: [0, 0, []];
	return {
		connected: !!row,
		enabled: !!row?.enabled,
		switchedOff: relaySwitchedOff(env),
		consoleHost: row ? hostOf(row.consoleUrl) : null,
		customerId: row?.customerId ?? null,
		keyFingerprint: row ? relayKeyFingerprint(row.publicKey) : null,
		consoleKeyFingerprint: row ? relayKeyFingerprint(row.consoleKey) : null,
		keyPinned: !!row?.keyPinnedAt,
		optIns: (row?.optIns ?? []).filter(isRelayOptIn),
		lastSentAt: row?.lastSentAt?.toISOString() ?? null,
		lastAttemptAt: row?.lastAttemptAt?.toISOString() ?? null,
		lastError: row?.lastError ?? null,
		nextAttemptAt: row?.nextAttemptAt?.toISOString() ?? null,
		inbound: { applied, refused, last: last.map((l) => ({ type: l.type, outcome: l.outcome, reason: l.reason, at: l.createdAt.toISOString() })) },
	};
}

/**
 * Connects the organisation to a console: pins the console's key from the
 * connection string and makes this install a fresh key pair for it. A new
 * connection replaces the old one and starts switched off.
 */
export async function connectRelay(actor: Actor, info: ConnectionInfo, providerKey: string): Promise<RelayStatus> {
	const prisma = await db();
	const { encryptValue } = await import("@/utils/crypto");
	const pair = generateRelayKeyPair();
	const data = {
		providerKey,
		consoleUrl: info.url,
		customerId: info.customerId,
		consoleKey: info.consoleKey,
		enrolCode: encryptValue(info.code),
		publicKey: pair.publicKey,
		privateKey: encryptValue(pair.privateKey),
		keyPinnedAt: null,
		enabled: false,
		seq: 0,
		pendingAcks: [],
		fullSentAt: null,
		lastSentAt: null,
		lastAttemptAt: null,
		lastError: null,
		failures: 0,
		nextAttemptAt: null,
		lockedUntil: null,
		enabledByUserId: null,
		createdByUserId: actor.userId,
	};
	await prisma.managedRelay.upsert({ where: { organisationId: actor.organisationId }, create: { organisationId: actor.organisationId, ...data }, update: data });
	await auditRelay(actor, "managed.relay.connect", { consoleHost: hostOf(info.url), customerId: info.customerId, keyFingerprint: relayKeyFingerprint(pair.publicKey), consoleKeyFingerprint: relayKeyFingerprint(info.consoleKey) });
	return relayStatus(actor.organisationId);
}

export type RelayChange = { enabled?: boolean; optIns?: RelayOptIn[] };

/** Reads `{ enabled?, optIns? }`; null when malformed or empty. */
export function parseRelayChange(body: unknown): RelayChange | null {
	if (!body || typeof body !== "object" || Array.isArray(body)) return null;
	const raw = body as Record<string, unknown>;
	const out: RelayChange = {};
	if (raw.enabled !== undefined) {
		if (typeof raw.enabled !== "boolean") return null;
		out.enabled = raw.enabled;
	}
	if (raw.optIns !== undefined) {
		if (!Array.isArray(raw.optIns) || raw.optIns.length > 10 || !raw.optIns.every(isRelayOptIn)) return null;
		out.optIns = Array.from(new Set(raw.optIns as RelayOptIn[]));
	}
	return Object.keys(out).length ? out : null;
}

/**
 * Turns the relay on or off and sets its opt-ins. Turning it on needs a
 * connection, the kill switch not set, a current grant for the provider and,
 * self-hosted, a licence in force. Turning it off always works, at once.
 */
export async function updateRelay(actor: Actor, change: RelayChange, env: Env = process.env): Promise<RelayStatus> {
	const m = getMessage();
	const prisma = await db();
	const row = await prisma.managedRelay.findUnique({ where: { organisationId: actor.organisationId }, select: { id: true, enabled: true, optIns: true, providerKey: true } });
	if (!row) throw new ManagedError(m.MANAGED_RELAY_NOT_CONNECTED, 409);
	if (change.enabled === true && !row.enabled) {
		if (relaySwitchedOff(env)) throw new ManagedError(m.MANAGED_RELAY_SWITCHED_OFF, 409);
		const { currentGrantTier } = await import("@/lib/managed/targets");
		const grant = await currentGrantTier(actor.organisationId);
		if (!grant || grant.providerKey !== row.providerKey) throw new ManagedError(m.MANAGED_RELAY_NEEDS_GRANT, 409);
		const licence = await relayLicence(env);
		if (!licence.ok) throw new ManagedError(m.MANAGED_RELAY_NEEDS_LICENCE, 409);
	}
	await prisma.managedRelay.update({
		where: { organisationId: actor.organisationId },
		data: {
			...(change.enabled !== undefined ? { enabled: change.enabled, ...(change.enabled ? { enabledByUserId: actor.userId, nextAttemptAt: null, failures: 0 } : { lockedUntil: null }) } : {}),
			...(change.optIns ? { optIns: change.optIns } : {}),
		},
	});
	if (change.enabled !== undefined && change.enabled !== row.enabled) await auditRelay(actor, change.enabled ? "managed.relay.enable" : "managed.relay.disable", {});
	if (change.optIns) await auditRelay(actor, "managed.relay.opt_ins", { before: row.optIns.join(",") || "none", after: change.optIns.join(",") || "none" });
	return relayStatus(actor.organisationId, env);
}

/** Forgets the connection and this install's key: nothing more is sent or applied. */
export async function disconnectRelay(actor: Actor): Promise<void> {
	const m = getMessage();
	const prisma = await db();
	const removed = await prisma.managedRelay.deleteMany({ where: { organisationId: actor.organisationId } });
	if (!removed.count) throw new ManagedError(m.MANAGED_RELAY_NOT_CONNECTED, 409);
	await auditRelay(actor, "managed.relay.disconnect", {});
}
