import getMessage from "@/constants/messages";
import prisma from "@/lib/prisma";
import { registrableDomain } from "../domains";
import { analyzeForConnector, getSettings } from "../service";
import type { EmailInput, EmailSafetySettingsView, EmailVerdict, Signal } from "../types";
import { ConnectorHttpError } from "./http";
import { toEmailInput } from "./parse";
import { liveProvider, type MailboxRef, type MailProvider, type ProviderFactory } from "./provider";
import { open, type ConnectorRow } from "./store";
import { CONNECTOR_LIMITS, type EmailConnectorMode } from "./types";

// SHIELD: email connectors — judging what a notification or the fallback
// announced. One message at a time: read it from the provider, turn it into
// the engine's input in memory (masked body), judge it with the shared
// engine (service.ts analyzeForConnector), record that the mailbox was
// checked (billing counts it), and carry out the connector's mode on what is
// suspicious or worse. Nothing of a safe message is kept but the mailbox's
// "last checked" time and the sender's keyed hash.

export const HISTORY_MARKER = "@history";
const DONE_KEEP_MS = 3 * 86_400_000;

export const MAILBOX_SELECT = { id: true, providerUserId: true, sealedAddress: true, subscriptionId: true, subscriptionExpiresAt: true, cursor: true, quarantineRef: true, tagRef: true, mailboxKey: true, state: true } as const;
export type MailboxRow = MailboxRef & { mailboxKey: string; state: string };

/** The connector's own finding: mail from a domain the organization blocked. */
export function blockedSignal(email: EmailInput, blocked: string[]): Signal[] {
	const domain = registrableDomain(email.from.address.split("@").pop() || "");
	if (!domain || !blocked.includes(domain)) return [];
	return [{ code: "sender_blocked", severity: "critical", points: 100, text: getMessage().ECN_SIGNAL_SENDER_BLOCKED(domain), action: "dont_reply" }];
}

/** What the mode does to a message with this verdict. Quarantine needs the organization's opt-in and write access; otherwise it falls back to a tag, or nothing. */
export function plannedAction(verdict: EmailVerdict, mode: EmailConnectorMode, writeAccess: boolean, settings: Pick<EmailSafetySettingsView, "quarantineAllowed">): "quarantine" | "tag" | null {
	if (verdict === "safe" || mode === "monitor" || !writeAccess) return null;
	if (verdict === "likely_social_engineering" && mode === "quarantine" && settings.quarantineAllowed) return "quarantine";
	return "tag";
}

export type ProcessResult = { verdict: EmailVerdict; threatId: string | null; action: "quarantine" | "tag" | null } | null;

/** Judges one message. Returns null when it is gone, or was judged before (never acted on twice — a released message stays released). */
export async function processMessage(row: ConnectorRow, mailbox: MailboxRow, messageId: string, provider: MailProvider, now = new Date()): Promise<ProcessResult> {
	const already = await prisma.emailThreat.findFirst({ where: { connectorId: row.id, providerMessageId: messageId }, select: { id: true } });
	if (already) return null;
	const raw = await provider.read(mailbox, messageId);
	if (!raw) return null;
	const recipient = open<string>(mailbox.sealedAddress) ?? "";
	const settings = await getSettings(row.organisationId);
	const email = toEmailInput(raw);
	const scope = { organisationId: row.organisationId, databaseConfigId: row.databaseConfigId, userId: row.createdByUserId ?? "" };
	const outcome = await analyzeForConnector(scope, email, recipient, { connectorId: row.id, mailboxId: mailbox.id, providerMessageId: raw.id, body: email.body }, { extraSignals: (e) => blockedSignal(e, settings.blockedSenderDomains) }, now);
	await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { lastCheckedAt: now, lastError: null } }).catch(() => undefined);
	const verdict = outcome.analysis.verdict;
	const action = outcome.threatId ? plannedAction(verdict, row.mode as EmailConnectorMode, row.writeAccess, settings) : null;
	if (outcome.threatId && action) {
		try {
			if (action === "quarantine") {
				const { quarantineRef } = await provider.quarantine(mailbox, raw.id);
				if (quarantineRef !== mailbox.quarantineRef) await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { quarantineRef } }).catch(() => undefined);
				await prisma.emailThreat.update({ where: { id: outcome.threatId }, data: { status: "quarantined", connectorAction: "quarantined" } });
			} else {
				const { tagRef } = await provider.tag(mailbox, raw.id, true);
				if (tagRef && tagRef !== mailbox.tagRef) await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { tagRef } }).catch(() => undefined);
				await prisma.emailThreat.update({ where: { id: outcome.threatId }, data: { connectorAction: "tagged" } });
			}
			const { recordAuditEvent } = await import("@/lib/audit/route");
			await recordAuditEvent({
				action: action === "quarantine" ? "email_safety.connector.quarantine" : "email_safety.connector.tag",
				targetType: "email_threat",
				targetId: outcome.threatId,
				metadata: { tenantId: row.databaseConfigId, connectorId: row.id, provider: row.provider, automatic: true, verdict },
			}).catch(() => undefined);
		} catch {
			// The verdict and alert stand; the action is retried by a person from the console.
			return { verdict, threatId: outcome.threatId, action: null };
		}
	}
	return { verdict, threatId: outcome.threatId, action };
}

/** Queues message ids for a mailbox; ids already queued (or judged in the last three days) are skipped. */
export async function enqueue(connectorId: string, mailboxId: string, messageIds: string[], now = new Date()): Promise<number> {
	const ids = Array.from(new Set(messageIds.filter((id) => typeof id === "string" && id.length > 0 && id.length <= 512))).slice(0, 1000);
	if (!ids.length) return 0;
	const res = await prisma.emailConnectorQueue.createMany({ data: ids.map((messageId) => ({ connectorId, mailboxId, messageId, notBefore: now })), skipDuplicates: true });
	return res.count;
}

/** A Gmail push: the mailbox has new history. Re-armed when a previous marker was already worked off. */
export async function enqueueHistory(connectorId: string, mailboxId: string, now = new Date()): Promise<void> {
	await prisma.emailConnectorQueue.upsert({
		where: { mailboxId_messageId: { mailboxId, messageId: HISTORY_MARKER } },
		create: { connectorId, mailboxId, messageId: HISTORY_MARKER, notBefore: now },
		update: { doneAt: null, attempts: 0, notBefore: now },
	});
}

export type DrainResult = { processed: number; flagged: number; failed: number; rateLimited: boolean; consentRevoked: boolean };

/** Works off the connector's queue, at most `limit` messages. Stops early when the provider throttles or refuses. */
export async function drainQueue(row: ConnectorRow, factory: ProviderFactory = liveProvider, limit: number = CONNECTOR_LIMITS.messagesPerRun, now = new Date()): Promise<DrainResult> {
	const result: DrainResult = { processed: 0, flagged: 0, failed: 0, rateLimited: false, consentRevoked: false };
	await prisma.emailConnectorQueue.deleteMany({ where: { connectorId: row.id, doneAt: { lt: new Date(now.getTime() - DONE_KEEP_MS) } } }).catch(() => undefined);
	const items = await prisma.emailConnectorQueue.findMany({ where: { connectorId: row.id, doneAt: null, notBefore: { lte: now } }, orderBy: { createdAt: "asc" }, take: limit });
	if (!items.length) return result;
	const provider = factory(row);
	const mailboxes = new Map(
		((await prisma.emailConnectorMailbox.findMany({ where: { id: { in: Array.from(new Set(items.map((i) => i.mailboxId))) }, connectorId: row.id }, select: MAILBOX_SELECT })) as MailboxRow[]).map((m) => [m.id, m])
	);
	for (const item of items) {
		const mailbox = mailboxes.get(item.mailboxId);
		if (!mailbox || mailbox.state !== "active") {
			await prisma.emailConnectorQueue.delete({ where: { id: item.id } }).catch(() => undefined);
			continue;
		}
		try {
			if (item.messageId === HISTORY_MARKER) {
				const next = await provider.newMessages(mailbox, CONNECTOR_LIMITS.fallbackPages);
				await enqueue(row.id, mailbox.id, next.ids, now);
				if (next.cursor !== mailbox.cursor) {
					await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { cursor: next.cursor } });
					mailbox.cursor = next.cursor;
				}
				// The marker is worked off: the next push re-arms it.
				await prisma.emailConnectorQueue.update({ where: { id: item.id }, data: { doneAt: now } });
				continue;
			}
			const r = await processMessage(row, mailbox, item.messageId, provider, now);
			result.processed++;
			if (r?.threatId) result.flagged++;
			await prisma.emailConnectorQueue.update({ where: { id: item.id }, data: { doneAt: now } });
		} catch (e) {
			result.failed++;
			const health = e instanceof ConnectorHttpError ? e.health : null;
			const attempts = item.attempts + 1;
			if (attempts >= CONNECTOR_LIMITS.queueAttempts) await prisma.emailConnectorQueue.update({ where: { id: item.id }, data: { doneAt: now, attempts } }).catch(() => undefined);
			else await prisma.emailConnectorQueue.update({ where: { id: item.id }, data: { attempts, notBefore: new Date(now.getTime() + 60_000 * 2 ** attempts) } }).catch(() => undefined);
			await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { lastError: e instanceof Error ? e.message.slice(0, 200) : "error" } }).catch(() => undefined);
			if (health === "rate_limited") {
				result.rateLimited = true;
				break;
			}
			if (health === "consent_revoked" && e instanceof ConnectorHttpError && /token|sign-in/i.test(e.message)) {
				result.consentRevoked = true;
				break;
			}
		}
	}
	return result;
}

const running = new Set<string>();

/** Right after a notification: works off this connector's queue in the background, once at a time per process. Never throws. */
export function kickConnector(connectorId: string, factory: ProviderFactory = liveProvider): void {
	if (running.has(connectorId)) return;
	running.add(connectorId);
	void (async () => {
		try {
			const { connectorByIdAny } = await import("./store");
			const row = await connectorByIdAny(connectorId);
			if (row && row.status !== "disconnected" && row.status !== "pending") await drainQueue(row, factory, 100);
		} catch {
			/* the scheduled run picks it up */
		} finally {
			running.delete(connectorId);
		}
	})();
}
