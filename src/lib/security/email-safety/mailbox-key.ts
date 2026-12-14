import { createHmac } from "crypto";

// SHIELD: email safety — the keys that stand in for addresses. Never the
// address itself (data minimization): an HMAC with the server's secret,
// stable for grouping, meaningless without the secret.
//
// mailboxKey is scoped to the ORGANIZATION, not the environment: the same
// mailbox seen by a connector or the add-in in two environments of one
// organization has one key, so billing counts it once (pillar-usage.ts
// monitoredMailboxes), and two organizations never share one.

export const keySecret = () => process.env.SHIELD360_VAULT_ENCRYPTION_KEY || process.env.NEXTAUTH_SECRET || process.env.CRON_JOB_SECRET || "shield360-email";

const normalized = (value: string) => value.trim().toLowerCase();

/** A mailbox's key in one organization: an address, or a person's id when no address is known. */
export function mailboxKey(organisationId: string, mailbox: string): string {
	return createHmac("sha256", keySecret()).update(`org\u0001${organisationId}\u0001mailbox\u0001${normalized(mailbox)}`).digest("hex").slice(0, 32);
}
