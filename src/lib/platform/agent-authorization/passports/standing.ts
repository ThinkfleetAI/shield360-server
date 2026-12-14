import prisma from "@/lib/prisma";

// SHIELD: agent passports — the standing grants a person gives an agent while
// signed in, which make an act claim "delegated": a live mandate (agent
// mandates) or a live OAuth consent at the MCP gateway. Read at issue and
// again by the online check, which only ever weakens the assurance.

/** The person's live mandate for this agent that lasts longest, if any. */
export async function standingMandate(tenantId: string, agentId: string, userId: string, now: Date): Promise<{ id: string; expiresAt: Date } | null> {
	return prisma.agentMandate.findFirst({
		where: { databaseConfigId: tenantId, agentId, grantorUserId: userId, revokedAt: null, expiresAt: { gt: now } },
		orderBy: { expiresAt: "desc" },
		select: { id: true, expiresAt: true },
	});
}

/** Whether the person signed in and let this agent act for them through the gateway's OAuth flow, and that consent is still live. */
export async function standingConsent(tenantId: string, agentId: string, userId: string, now: Date): Promise<boolean> {
	const token = await prisma.agentOAuthToken.findFirst({
		where: { databaseConfigId: tenantId, agentId, userId, kind: { in: ["access", "refresh"] }, revokedAt: null, usedAt: null, expiresAt: { gt: now } },
		select: { id: true },
	});
	return !!token;
}
