import prisma from "@/lib/prisma";
import { FREEMAIL_DOMAINS, registrableDomain } from "../domains";
import { getSettings, organisationDomains, saveSettings } from "../service";
import { MAX_BLOCKED_DOMAINS } from "../settings";
import { MAILBOX_SELECT, type MailboxRow } from "./process";
import { liveProvider, type ProviderFactory } from "./provider";
import { connectorById } from "./store";
import { CONNECTOR_LIMITS, type CampaignAction, type ThreatAction } from "./types";

// SHIELD: email connectors — what a person does to a kept email or a campaign
// from the Email safety screen. Every action is reversible: quarantine ↔
// release, tag ↔ mark safe (which also releases), block a sender domain ↔
// remove it from the blocked list in Settings. The routes check
// collector.manage and audit; quarantine also needs the organization's opt-in.

export type Caller = { organisationId: string; databaseConfigId: string; userId: string };
export type ActionRefusal = "not_found" | "not_connector" | "connector_gone" | "quarantine_not_allowed" | "write_missing" | "provider_failed" | "no_domain";
export type ActionResult = { ok: true; status: string; connectorAction: string | null } | { ok: false; refusal: ActionRefusal };

const THREAT_SELECT = { id: true, status: true, connectorId: true, mailboxId: true, providerMessageId: true, connectorAction: true, organisationId: true } as const;

/** The status a kept email takes after an action. */
const NEXT: Record<ThreatAction, { status?: string; connectorAction?: string | null }> = {
	quarantine: { status: "quarantined", connectorAction: "quarantined" },
	release: { status: "released", connectorAction: "released" },
	tag: { connectorAction: "tagged" },
	mark_safe: { status: "marked_safe", connectorAction: null },
};

type ThreatRow = { id: string; status: string; connectorId: string | null; mailboxId: string | null; providerMessageId: string | null; connectorAction: string | null; organisationId: string };

async function carryOut(caller: Caller, t: ThreatRow, action: ThreatAction, quarantineAllowed: boolean, factory: ProviderFactory): Promise<ActionResult> {
	// mark_safe on an add-in report is a status change only.
	if (!t.connectorId || !t.mailboxId || !t.providerMessageId) {
		if (action !== "mark_safe") return { ok: false, refusal: "not_connector" };
		await prisma.emailThreat.update({ where: { id: t.id }, data: { status: "marked_safe", statusByUserId: caller.userId } });
		return { ok: true, status: "marked_safe", connectorAction: t.connectorAction };
	}
	if (action === "quarantine" && !quarantineAllowed) return { ok: false, refusal: "quarantine_not_allowed" };
	const row = await connectorById(caller.organisationId, t.connectorId);
	if (!row || row.status === "disconnected") return { ok: false, refusal: "connector_gone" };
	if (!row.writeAccess) return { ok: false, refusal: "write_missing" };
	const mailbox = (await prisma.emailConnectorMailbox.findFirst({ where: { id: t.mailboxId, connectorId: row.id }, select: MAILBOX_SELECT })) as MailboxRow | null;
	if (!mailbox) return { ok: false, refusal: "connector_gone" };
	try {
		const provider = factory(row);
		const id = t.providerMessageId;
		if (action === "quarantine") {
			const { quarantineRef } = await provider.quarantine(mailbox, id);
			if (quarantineRef !== mailbox.quarantineRef) await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { quarantineRef } });
		} else if (action === "release") {
			if (t.status === "quarantined" || t.connectorAction === "quarantined") await provider.release(mailbox, id);
		} else if (action === "tag") {
			await provider.tag(mailbox, id, true);
		} else {
			if (t.status === "quarantined" || t.connectorAction === "quarantined") await provider.release(mailbox, id);
			if (t.connectorAction === "tagged") await provider.tag(mailbox, id, false);
		}
	} catch {
		return { ok: false, refusal: "provider_failed" };
	}
	const next = NEXT[action];
	const data = { ...(next.status ? { status: next.status } : {}), ...(next.connectorAction !== undefined ? { connectorAction: next.connectorAction } : {}), statusByUserId: caller.userId };
	await prisma.emailThreat.update({ where: { id: t.id }, data });
	return { ok: true, status: next.status ?? t.status, connectorAction: next.connectorAction !== undefined ? next.connectorAction : t.connectorAction };
}

/** One kept email, in the caller's current environment. */
export async function actOnThreat(caller: Caller, threatId: string, action: ThreatAction, factory: ProviderFactory = liveProvider): Promise<ActionResult> {
	const t = (await prisma.emailThreat.findFirst({ where: { id: threatId, databaseConfigId: caller.databaseConfigId, organisationId: caller.organisationId }, select: THREAT_SELECT })) as ThreatRow | null;
	if (!t) return { ok: false, refusal: "not_found" };
	const settings = await getSettings(caller.organisationId);
	return carryOut(caller, t, action, settings.quarantineAllowed, factory);
}

export type CampaignResult = { ok: true; done: number; failed: number; skipped: number; domains: string[] } | { ok: false; refusal: ActionRefusal };

/**
 * A campaign (the 12-character key the screen shows): quarantine or release
 * every connector-found email in it from the last 30 days (at most
 * CONNECTOR_LIMITS.campaignMessages), or block its sender domains. Freemail
 * domains and the organization's own are never blocked.
 */
export async function actOnCampaign(caller: Caller, campaign: string, action: CampaignAction, factory: ProviderFactory = liveProvider, now = new Date()): Promise<CampaignResult> {
	const rows = await prisma.emailThreat.findMany({
		where: { databaseConfigId: caller.databaseConfigId, organisationId: caller.organisationId, campaignKey: { startsWith: campaign }, createdAt: { gte: new Date(now.getTime() - 30 * 86_400_000) } },
		select: { ...THREAT_SELECT, indicators: true },
		orderBy: { createdAt: "desc" },
		take: CONNECTOR_LIMITS.campaignMessages,
	});
	if (!rows.length) return { ok: false, refusal: "not_found" };
	const settings = await getSettings(caller.organisationId);
	if (action === "block_domain") {
		const own = new Set(await organisationDomains(caller.organisationId, caller.userId));
		const found = rows.map((r) => (r.indicators && typeof r.indicators === "object" ? (r.indicators as { senderDomain?: unknown }).senderDomain : null)).filter((d): d is string => typeof d === "string");
		const domains = Array.from(new Set(found.map((d) => registrableDomain(d)).filter((d) => d && !FREEMAIL_DOMAINS.has(d) && !own.has(d))));
		if (!domains.length) return { ok: false, refusal: "no_domain" };
		const blocked = Array.from(new Set([...settings.blockedSenderDomains, ...domains])).slice(0, MAX_BLOCKED_DOMAINS);
		await saveSettings(caller.organisationId, caller.userId, { ...settings, blockedSenderDomains: blocked });
		return { ok: true, done: domains.length, failed: 0, skipped: 0, domains };
	}
	if (action === "quarantine" && !settings.quarantineAllowed) return { ok: false, refusal: "quarantine_not_allowed" };
	let done = 0;
	let failed = 0;
	let skipped = 0;
	for (const r of rows as ThreatRow[]) {
		if (!r.connectorId || (action === "quarantine" && r.status === "quarantined") || (action === "release" && r.status !== "quarantined")) {
			skipped++;
			continue;
		}
		const res = await carryOut(caller, r, action, settings.quarantineAllowed, factory);
		if (res.ok) done++;
		else failed++;
	}
	return { ok: true, done, failed, skipped, domains: [] };
}
