import prisma from "@/lib/prisma";
import { authenticateAgent, type AuthenticatedAgent } from "./identity";

// SHIELD: Copilot integration — the one place an external principal (an
// OAuth client such as a Copilot Studio agent or a Microsoft 365 Copilot
// plugin) is mapped to a Shield360 agent identity.
//
// Today the mapping is direct: the OAuth client_id is the agent's id and the
// client secret is its agent token. When the agent authorization model
// (resource/action identifiers, external identities such as Microsoft Entra
// Agent ID or OIDC subjects mapped to agents) lands, only this file changes:
// everything else asks it "which agent is this?" and acts with that agent's
// grants, data authorizations and approval rules.

export type MappedAgent = { id: string; name: string; tenantId: string };

const AGENT_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The live (not revoked) agent an OAuth client id names, or null. */
export async function agentForClientId(clientId: unknown): Promise<MappedAgent | null> {
	if (typeof clientId !== "string" || !AGENT_ID.test(clientId)) return null;
	return agentById(clientId);
}

/** The agent an OAuth client authenticates as, by its id and secret, or null. */
export async function agentForClientCredentials(clientId: string, secret: string): Promise<AuthenticatedAgent | null> {
	if (!AGENT_ID.test(clientId) || !secret) return null;
	const agent = await authenticateAgent(`Bearer ${secret}`);
	return agent && agent.id === clientId ? agent : null;
}

/** A live agent by id (for tokens issued to it), or null. */
export async function agentById(agentId: string): Promise<MappedAgent | null> {
	const row = await prisma.agentIdentity.findUnique({ where: { id: agentId } });
	if (!row || row.revokedAt) return null;
	return { id: row.id, name: row.name, tenantId: row.databaseConfigId };
}
