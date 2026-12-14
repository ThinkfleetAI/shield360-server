import prisma from "@/lib/prisma";
import { mailboxKey } from "../mailbox-key";
import { ConnectorHttpError } from "./http";
import { drainQueue, enqueue, MAILBOX_SELECT, type DrainResult, type MailboxRow } from "./process";
import { liveProvider, type MailProvider, type ProviderFactory } from "./provider";
import { getSettings } from "../service";
import { CONNECTOR_SELECT, credentialsKind, seal, updateHealth, type ConnectorRow } from "./store";
import { CONNECTOR_LIMITS, type EmailConnectorHealthCode } from "./types";

// SHIELD: email connectors — the scheduled run (POST /api/security/email-connectors/cron,
// every minute) and "Sync now". For each connected connector, bounded:
//
//   1. every six hours, or when asked: check what the consent grants, list
//      the mailboxes, start watching new ones and stop watching departed ones;
//   2. renew subscriptions (Graph) and watches (Gmail) before they expire;
//   3. every fifteen minutes: the fallback read (Graph delta, Gmail history)
//      for mailboxes, so mail is judged even when notifications are lost;
//   4. work off the queue.
//
// What goes wrong becomes a health code the console says in a plain
// sentence; nothing about mail is logged.

const RECONCILE_MS = 6 * 3600 * 1000;
const FALLBACK_MS = 15 * 60 * 1000;
const RENEW_PER_RUN = 200;
const FALLBACK_PER_RUN = 100;

export type SyncSummary = { connectorId: string; mailboxes: number; watched: number; renewed: number; renewFailed: number; enqueued: number; drain: DrainResult | null; health: EmailConnectorHealthCode[] };

async function mailboxesOf(connectorId: string, take: number, where: Record<string, unknown> = {}): Promise<MailboxRow[]> {
	return (await prisma.emailConnectorMailbox.findMany({ where: { connectorId, state: "active", ...where }, select: MAILBOX_SELECT, take })) as MailboxRow[];
}

/** Lists the mailboxes and brings the connector's set in line: new ones added (keyed and sealed), departed ones removed and unwatched. */
export async function reconcileMailboxes(row: ConnectorRow, provider: MailProvider, now = new Date()): Promise<{ total: number; added: number; removed: number }> {
	const listed = await provider.listMailboxes(CONNECTOR_LIMITS.mailboxes);
	const existing = await prisma.emailConnectorMailbox.findMany({ where: { connectorId: row.id }, select: { id: true, providerUserId: true, state: true, subscriptionId: true, sealedAddress: true, subscriptionExpiresAt: true, cursor: true, quarantineRef: true, tagRef: true }, take: CONNECTOR_LIMITS.mailboxes * 2 });
	const byUser = new Map(existing.map((m) => [m.providerUserId, m]));
	const listedIds = new Set(listed.map((u) => u.id));
	let added = 0;
	for (const user of listed) {
		const found = byUser.get(user.id);
		if (found && found.state === "active") continue;
		const data = { mailboxKey: mailboxKey(row.organisationId, user.address), sealedAddress: seal(user.address), state: "active" };
		if (found) await prisma.emailConnectorMailbox.update({ where: { id: found.id }, data: { ...data, subscriptionId: null, subscriptionExpiresAt: null } });
		else await prisma.emailConnectorMailbox.create({ data: { connectorId: row.id, providerUserId: user.id, ...data } });
		added++;
	}
	let removed = 0;
	for (const m of existing) {
		if (m.state !== "active" || listedIds.has(m.providerUserId)) continue;
		await provider.unwatch(m as MailboxRow).catch(() => undefined);
		await prisma.emailConnectorMailbox.update({ where: { id: m.id }, data: { state: "removed", subscriptionId: null, subscriptionExpiresAt: null } });
		removed++;
	}
	await prisma.emailConnector.update({ where: { id: row.id }, data: { mailboxCount: listed.length, lastReconcileAt: now } });
	return { total: listed.length, added, removed };
}

/** Starts or renews the watches that are due. */
export async function renewWatches(row: ConnectorRow, provider: MailProvider, now = new Date()): Promise<{ renewed: number; failed: number; health: EmailConnectorHealthCode | null }> {
	const candidates = await mailboxesOf(row.id, RENEW_PER_RUN * 5, { OR: [{ subscriptionExpiresAt: null }, { subscriptionExpiresAt: { lt: new Date(now.getTime() + 2 * 86_400_000) } }] });
	let renewed = 0;
	let failed = 0;
	let health: EmailConnectorHealthCode | null = null;
	for (const mb of candidates.filter((m) => provider.dueForRenewal(m, now)).slice(0, RENEW_PER_RUN)) {
		try {
			const w = mb.subscriptionId ? await provider.renew(mb) : await provider.watch(mb);
			await prisma.emailConnectorMailbox.update({ where: { id: mb.id }, data: { subscriptionId: w.subscriptionId, subscriptionExpiresAt: w.expiresAt, ...(w.cursor !== undefined && w.cursor !== mb.cursor ? { cursor: w.cursor } : {}), lastError: null } });
			renewed++;
		} catch (e) {
			failed++;
			const h = e instanceof ConnectorHttpError ? e.health : null;
			await prisma.emailConnectorMailbox.update({ where: { id: mb.id }, data: { lastError: e instanceof Error ? e.message.slice(0, 200) : "error" } }).catch(() => undefined);
			if (h === "rate_limited" || h === "consent_revoked" || h === "not_configured" || h === "push_not_configured" || h === "delegation_missing") {
				health = h;
				break;
			}
			health = health ?? (mb.subscriptionExpiresAt && mb.subscriptionExpiresAt < now ? "subscription_expired" : "subscription_failed");
		}
	}
	return { renewed, failed, health };
}

/** The fallback read for mailboxes not checked in the last fifteen minutes. */
export async function fallbackRead(row: ConnectorRow, provider: MailProvider, now = new Date()): Promise<number> {
	const stale = await mailboxesOf(row.id, FALLBACK_PER_RUN, { OR: [{ lastCheckedAt: null }, { lastCheckedAt: { lt: new Date(now.getTime() - FALLBACK_MS) } }] });
	let enqueued = 0;
	for (const mb of stale) {
		const next = await provider.newMessages(mb, CONNECTOR_LIMITS.fallbackPages);
		enqueued += await enqueue(row.id, mb.id, next.ids, now);
		await prisma.emailConnectorMailbox.update({ where: { id: mb.id }, data: { cursor: next.cursor, lastCheckedAt: now } });
	}
	return enqueued;
}

/**
 * Graph subscriptions belong to the app that made them. When a Microsoft
 * connector on Shield360's apps moves between the read and protect app, the
 * old app's subscriptions are removed (best effort) and new ones are made.
 */
export async function resetWatches(row: ConnectorRow, provider: MailProvider | null): Promise<void> {
	const mbs = await mailboxesOf(row.id, CONNECTOR_LIMITS.mailboxes, { subscriptionId: { not: null } });
	for (const mb of mbs) {
		if (provider) await provider.unwatch(mb).catch(() => undefined);
		await prisma.emailConnectorMailbox.update({ where: { id: mb.id }, data: { subscriptionId: null, subscriptionExpiresAt: null } });
	}
}

/** One connector's run. `force` reconciles now (Connect, Sync now, a mode change). */
export async function syncConnector(row: ConnectorRow, factory: ProviderFactory = liveProvider, now = new Date(), force = false): Promise<SyncSummary> {
	const summary: SyncSummary = { connectorId: row.id, mailboxes: row.mailboxCount, watched: 0, renewed: 0, renewFailed: 0, enqueued: 0, drain: null, health: [] };
	const set: EmailConnectorHealthCode[] = [];
	const clear: EmailConnectorHealthCode[] = [];
	const counts: Partial<Record<EmailConnectorHealthCode, number>> = {};
	const extra: Record<string, unknown> = { lastSyncAt: now };
	let provider: MailProvider;
	try {
		provider = factory(row);
	} catch (e) {
		const h = (e instanceof ConnectorHttpError && e.health) || "not_configured";
		summary.health = await updateHealth(row, [h], [], extra, now).then((list) => list.map((x) => x.code));
		return summary;
	}
	try {
		if (force || !row.lastReconcileAt || now.getTime() - row.lastReconcileAt.getTime() > RECONCILE_MS) {
			const access = await provider.access();
			if (access.write !== row.writeAccess) {
				extra.writeAccess = access.write;
				const switchesApp = row.provider === "microsoft" && credentialsKind(row) === "shared";
				if (switchesApp) await resetWatches(row, provider);
				row = { ...row, writeAccess: access.write };
				provider = factory(row);
			}
			if (row.mode !== "monitor" && !access.write) set.push("write_consent_missing");
			else clear.push("write_consent_missing");
			clear.push("consent_revoked", "delegation_missing", "not_configured");
			const r = await reconcileMailboxes(row, provider, now);
			summary.mailboxes = r.total;
			(r.total ? clear : set).push("no_mailboxes");
			if (row.status === "pending") extra.status = "connected";
		}
		if (row.mode === "quarantine" && !(await getSettings(row.organisationId)).quarantineAllowed) set.push("quarantine_not_allowed");
		else clear.push("quarantine_not_allowed");
		const renew = await renewWatches(row, provider, now);
		summary.renewed = renew.renewed;
		summary.renewFailed = renew.failed;
		if (renew.health) {
			set.push(renew.health);
			if (renew.health === "subscription_failed" || renew.health === "subscription_expired") counts[renew.health] = renew.failed;
		} else if (renew.renewed) clear.push("subscription_failed", "subscription_expired", "push_not_configured");
		if (!renew.health || renew.health === "subscription_failed" || renew.health === "subscription_expired") {
			summary.enqueued = await fallbackRead(row, provider, now);
			summary.drain = await drainQueue(row, factory, CONNECTOR_LIMITS.messagesPerRun, now);
			if (summary.drain.rateLimited) set.push("rate_limited");
			else clear.push("rate_limited", "provider_unavailable");
			if (summary.drain.consentRevoked) set.push("consent_revoked");
		}
	} catch (e) {
		const h = (e instanceof ConnectorHttpError && e.health) || "provider_unavailable";
		set.push(h);
	}
	summary.health = (await updateHealth(row, Array.from(new Set(set)), clear.filter((c) => !set.includes(c)), extra, now, counts)).map((h) => h.code);
	return summary;
}

/** The scheduled run over every connected connector, skipping organizations without the Security module. */
export async function runConnectorSync(factory: ProviderFactory = liveProvider, now = new Date()): Promise<{ connectors: number; skipped: number; summaries: SyncSummary[] }> {
	const { moduleJobGate } = await import("@/lib/modules/jobs");
	const gate = moduleJobGate("security");
	const rows = (await prisma.emailConnector.findMany({ where: { status: { in: ["connected", "needs_attention"] } }, select: CONNECTOR_SELECT, take: 500 })) as ConnectorRow[];
	const summaries: SyncSummary[] = [];
	for (const row of rows) {
		if (!(await gate.allows(row.organisationId))) continue;
		summaries.push(await syncConnector(row, factory, now).catch(() => ({ connectorId: row.id, mailboxes: 0, watched: 0, renewed: 0, renewFailed: 0, enqueued: 0, drain: null, health: ["provider_unavailable" as const] })));
	}
	return { connectors: summaries.length, skipped: gate.skipped(), summaries };
}

/** Disconnect: stop every watch (best effort), forget credentials and mailboxes. Kept emails stay. */
export async function disconnectConnector(row: ConnectorRow, factory: ProviderFactory = liveProvider): Promise<void> {
	let provider: MailProvider | null = null;
	try {
		provider = factory(row);
	} catch {
		provider = null;
	}
	if (provider) {
		const mbs = await mailboxesOf(row.id, CONNECTOR_LIMITS.mailboxes, { subscriptionId: { not: null } });
		for (const mb of mbs) await provider.unwatch(mb).catch(() => undefined);
	}
	await prisma.emailConnector.delete({ where: { id: row.id } });
}
