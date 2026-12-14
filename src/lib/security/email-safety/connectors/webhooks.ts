import prisma from "@/lib/prisma";
import { registrableDomain } from "../domains";
import { mailboxKey } from "../mailbox-key";
import { isGraphId } from "./microsoft";
import { enqueue, enqueueHistory, kickConnector } from "./process";
import { secretMatches } from "./store";

// SHIELD: email connectors — what arrives from Microsoft and Google. Only ids
// are read: Graph's notifications carry no resource data (the message is
// fetched later with the app's token), and a Gmail push carries a mailbox
// address and a history id. Every Graph item must carry the connector's
// secret (clientState, compared in constant time) and its tenant; anything
// else is dropped. The push route verified Google's OIDC token before this.

const MAX_ITEMS = 1_000;

type GraphItem = { subscriptionId?: unknown; clientState?: unknown; tenantId?: unknown; changeType?: unknown; lifecycleEvent?: unknown; resourceData?: { id?: unknown } };

/** Whether a body is a Graph notification batch at all (otherwise 400). */
export function isGraphBatch(body: unknown): body is { value: GraphItem[] } {
	return !!body && typeof body === "object" && Array.isArray((body as { value?: unknown }).value) && (body as { value: unknown[] }).value.length <= MAX_ITEMS && (body as { value: unknown[] }).value.every((v) => !!v && typeof v === "object");
}

export type GraphOutcome = { accepted: number; rejected: number };

export async function handleGraphNotifications(batch: { value: GraphItem[] }, now = new Date()): Promise<GraphOutcome> {
	let accepted = 0;
	let rejected = 0;
	const kicked = new Set<string>();
	const bySubscription = new Map<string, GraphItem[]>();
	for (const item of batch.value) {
		if (typeof item.subscriptionId !== "string" || item.subscriptionId.length > 128) {
			rejected++;
			continue;
		}
		bySubscription.set(item.subscriptionId, [...(bySubscription.get(item.subscriptionId) ?? []), item]);
	}
	for (const [subscriptionId, items] of Array.from(bySubscription.entries()).slice(0, 200)) {
		const mailbox = await prisma.emailConnectorMailbox.findFirst({
			where: { subscriptionId, state: "active" },
			select: { id: true, connector: { select: { id: true, provider: true, status: true, tenantRef: true, sealedWebhookSecret: true } } },
		});
		const c = mailbox?.connector;
		if (!mailbox || !c || c.provider !== "microsoft" || c.status === "disconnected") {
			rejected += items.length;
			continue;
		}
		const ids: string[] = [];
		for (const item of items) {
			if (!secretMatches(item.clientState, c.sealedWebhookSecret) || (typeof item.tenantId === "string" && c.tenantRef && item.tenantId.toLowerCase() !== c.tenantRef)) {
				rejected++;
				continue;
			}
			accepted++;
			if (typeof item.lifecycleEvent === "string") {
				// reauthorizationRequired: renew on the next run; subscriptionRemoved: make a new one; missed: read the fallback now.
				if (item.lifecycleEvent === "reauthorizationRequired") await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { subscriptionExpiresAt: now } });
				else if (item.lifecycleEvent === "subscriptionRemoved") await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { subscriptionId: null, subscriptionExpiresAt: null, lastCheckedAt: null } });
				else if (item.lifecycleEvent === "missed") await prisma.emailConnectorMailbox.update({ where: { id: mailbox.id }, data: { lastCheckedAt: null } });
				continue;
			}
			if (item.changeType === "created" && isGraphId(item.resourceData?.id)) ids.push(item.resourceData!.id as string);
		}
		if (ids.length) {
			await enqueue(c.id, mailbox.id, ids, now);
			kicked.add(c.id);
		}
		await prisma.emailConnector.update({ where: { id: c.id }, data: { lastNotificationAt: now } }).catch(() => undefined);
	}
	kicked.forEach((id) => kickConnector(id));
	return { accepted, rejected };
}

/** A verified Gmail push: queue a history read for that mailbox. False when no connector watches it. */
export async function handleGmailPush(note: { emailAddress: string; historyId: string }, now = new Date()): Promise<boolean> {
	const domain = registrableDomain(note.emailAddress.split("@").pop() || "");
	const connectors = await prisma.emailConnector.findMany({ where: { provider: "google", status: { in: ["connected", "needs_attention"] } }, select: { id: true, organisationId: true, tenantRef: true }, take: 500 });
	connectors.sort((a, b) => Number(b.tenantRef === domain) - Number(a.tenantRef === domain));
	for (const c of connectors) {
		const mb = await prisma.emailConnectorMailbox.findFirst({ where: { connectorId: c.id, mailboxKey: mailboxKey(c.organisationId, note.emailAddress), state: "active" }, select: { id: true } });
		if (!mb) continue;
		await enqueueHistory(c.id, mb.id, now);
		await prisma.emailConnector.update({ where: { id: c.id }, data: { lastNotificationAt: now } }).catch(() => undefined);
		kickConnector(c.id);
		return true;
	}
	return false;
}
