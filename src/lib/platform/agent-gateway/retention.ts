import prisma from "@/lib/prisma";

// SHIELD: Copilot integration — data minimisation for approvals and OAuth.
//
// Run daily with the alerts retention job (/api/alerting/cron/retention).
//
//   - An approval's summary (argument names with clipped, masked values) is
//     blanked once the approval can no longer be acted on: APPROVAL_SUMMARY_DAYS
//     after it lapsed. A request waits at most 7 days, so every summary is
//     gone within about five weeks of the call. The row itself (who decided,
//     when, the tool and the keyed hash) stays as the record, alongside the
//     audit events.
//   - OAuth codes, access and refresh tokens (sha256 hashes only) are deleted
//     OAUTH_PURGE_DAYS after they expired or were revoked, and codes once
//     redeemed. A used refresh token is kept until it expires, so a replay
//     can still be recognised and revoke the family.

export const APPROVAL_SUMMARY_DAYS = 30;
export const OAUTH_PURGE_DAYS = 1;

const DAY_MS = 86_400_000;

export async function runAgentGatewayRetention({ now = new Date() }: { now?: Date } = {}) {
	const summaryCutoff = new Date(now.getTime() - APPROVAL_SUMMARY_DAYS * DAY_MS);
	const oauthCutoff = new Date(now.getTime() - OAUTH_PURGE_DAYS * DAY_MS);
	const summaries = await prisma.gatewayApproval.updateMany({
		where: { expiresAt: { lt: summaryCutoff }, NOT: { summary: { equals: [] } } },
		data: { summary: [] },
	});
	const tokens = await prisma.agentOAuthToken.deleteMany({
		where: {
			OR: [{ expiresAt: { lt: oauthCutoff } }, { revokedAt: { lt: oauthCutoff } }, { kind: "code", usedAt: { lt: oauthCutoff } }],
		},
	});
	return { approvalSummariesCleared: summaries.count, oauthTokensDeleted: tokens.count };
}
