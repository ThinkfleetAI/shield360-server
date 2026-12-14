import { createHash, randomBytes, timingSafeEqual } from "crypto";
import prisma from "@/lib/prisma";
import { issuedKeyLabel } from "@/lib/platform/issued-key-label";
// SHIELD: agent authorization — a killed agent's token is not rotated back to life.
import getMessage from "@/constants/messages";
import { lockAgent } from "@/lib/platform/agent-authorization/lock";

// Agent identities.
//
// An agent authenticates to the gateway with its own token. The token is shown
// once, when the agent is created; Shield360 keeps only its sha256, so a
// database read never yields a working credential. SHIELD: an agent's token is
// shown by its type marker and the agent's id, never any of its characters.

export const AGENT_TOKEN_PREFIX = "s360a_";
const TOKEN_BYTES = 32;

export function hashAgentToken(token: string): string {
	return createHash("sha256").update(token, "utf8").digest("hex");
}

function newToken(): string {
	return `${AGENT_TOKEN_PREFIX}${randomBytes(TOKEN_BYTES).toString("base64url")}`;
}

export type PublicAgent = {
	id: string;
	name: string;
	description: string;
	agentKey: string | null;
	tokenPrefix: string;
	lastUsedAt: Date | null;
	revokedAt: Date | null;
	createdAt: Date;
	grantCount: number;
};

type AgentRow = {
	id: string;
	name: string;
	description: string;
	agentKey: string | null;
	tokenPrefix: string;
	lastUsedAt: Date | null;
	revokedAt: Date | null;
	createdAt: Date;
	_count?: { grants: number };
};

function toPublic(row: AgentRow): PublicAgent {
	return {
		id: row.id,
		name: row.name,
		description: row.description,
		agentKey: row.agentKey,
		tokenPrefix: issuedKeyLabel(AGENT_TOKEN_PREFIX, row.id),
		lastUsedAt: row.lastUsedAt,
		revokedAt: row.revokedAt,
		createdAt: row.createdAt,
		grantCount: row._count?.grants ?? 0,
	};
}

export class AgentGatewayError extends Error {
	constructor(message: string, readonly status = 400) {
		super(message);
		this.name = "AgentGatewayError";
	}
}

export async function listAgents(tenantId: string): Promise<PublicAgent[]> {
	const rows = await prisma.agentIdentity.findMany({
		where: { databaseConfigId: tenantId },
		orderBy: [{ revokedAt: { sort: "asc", nulls: "first" } }, { name: "asc" }],
		include: { _count: { select: { grants: true } } },
	});
	return rows.map(toPublic);
}

/** Creates an agent. The returned token is never available again. */
export async function createAgent(
	tenantId: string,
	userId: string,
	input: { name?: unknown; description?: unknown; agentKey?: unknown }
): Promise<{ agent: PublicAgent; token: string }> {
	const name = typeof input.name === "string" ? input.name.trim() : "";
	if (!name || name.length > 100) throw new AgentGatewayError("Name the agent (up to 100 characters).");
	const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";
	const agentKey = typeof input.agentKey === "string" && input.agentKey.trim() ? input.agentKey.trim().slice(0, 64) : null;
	// SHIELD: security-first pricing — Free's AI agents are capped (no-op on paid plans and self-hosted).
	const { checkResourceLimitForConfig, planLimitMessage } = await import("@/lib/billing/limits");
	const denial = await checkResourceLimitForConfig(tenantId, "aiAgents");
	if (denial) throw new AgentGatewayError(await planLimitMessage(denial), 402);
	const token = newToken();
	try {
		const row = await prisma.agentIdentity.create({
			data: {
				databaseConfigId: tenantId,
				name,
				description,
				agentKey,
				tokenHash: hashAgentToken(token),
				tokenPrefix: AGENT_TOKEN_PREFIX,
				createdByUserId: userId,
			},
		});
		return { agent: toPublic(row), token };
	} catch (error) {
		if ((error as { code?: string }).code === "P2002") {
			throw new AgentGatewayError("An agent with that name already exists.", 409);
		}
		throw error;
	}
}

/**
 * SHIELD: Copilot integration — every OAuth code, access token and refresh
 * token issued to an agent stops working. Run after the agent's own token
 * changes (rotate) or the agent is revoked, so a token issued with the old
 * credentials just before cannot outlive it.
 */
async function revokeAgentOAuthTokens(tenantId: string, agentId: string, now = new Date()): Promise<void> {
	await prisma.agentOAuthToken.updateMany({ where: { agentId, databaseConfigId: tenantId, revokedAt: null }, data: { revokedAt: now } });
}

/**
 * Issues a new token for an agent, invalidating the old one at once.
 * SHIELD: also revokes the OAuth tokens issued under the old one. Rotating a
 * revoked agent brings it back with the new token only: nothing issued
 * before comes back with it.
 */
export async function rotateAgentToken(tenantId: string, agentId: string): Promise<{ agent: PublicAgent; token: string }> {
	const existing = await prisma.agentIdentity.findFirst({ where: { id: agentId, databaseConfigId: tenantId } });
	if (!existing) throw new AgentGatewayError("Agent not found.", 404);
	const token = newToken();
	// SHIELD: agent authorization — never while the kill switch is on: a new
	// token would clear the revocation the switch made. Under the agent's lock,
	// which the kill switch also takes, so a kill in between is never undone.
	const row = await prisma.$transaction(async (tx) => {
		await lockAgent(tx, existing.id);
		const killed = await tx.agentAuthorizationProfile.findFirst({ where: { agentId: existing.id, databaseConfigId: tenantId, killedAt: { not: null } }, select: { id: true } });
		if (killed) throw new AgentGatewayError(getMessage().AGENT_AUTHZ_ROTATE_KILLED, 409);
		return tx.agentIdentity.update({
			where: { id: existing.id },
			data: {
				tokenHash: hashAgentToken(token),
				tokenPrefix: AGENT_TOKEN_PREFIX,
				revokedAt: null,
			},
		});
	});
	await revokeAgentOAuthTokens(tenantId, existing.id);
	return { agent: toPublic(row), token };
}

export async function revokeAgent(tenantId: string, agentId: string): Promise<boolean> {
	const { count } = await prisma.agentIdentity.updateMany({
		where: { id: agentId, databaseConfigId: tenantId, revokedAt: null },
		data: { revokedAt: new Date() },
	});
	// SHIELD: its OAuth tokens go with it, whether or not it was already revoked.
	await revokeAgentOAuthTokens(tenantId, agentId);
	return count > 0;
}

export async function deleteAgent(tenantId: string, agentId: string): Promise<boolean> {
	const { count } = await prisma.agentIdentity.deleteMany({ where: { id: agentId, databaseConfigId: tenantId } });
	return count > 0;
}

// SHIELD: Copilot integration — userId is the person an OAuth token was issued to.
export type AuthenticatedAgent = { id: string; name: string; tenantId: string; userId?: string | null };

/**
 * The agent a bearer token belongs to, or null. Looked up by hash, then the
 * hash compared in constant time; revoked agents are refused.
 */
export async function authenticateAgent(authorization: string | null): Promise<AuthenticatedAgent | null> {
	const match = /^Bearer\s+(\S+)$/i.exec(authorization || "");
	const token = match?.[1];
	if (!token || !token.startsWith(AGENT_TOKEN_PREFIX) || token.length > 200) return null;
	const hash = hashAgentToken(token);
	const row = await prisma.agentIdentity.findUnique({ where: { tokenHash: hash } });
	if (!row || row.revokedAt) return null;
	const a = Buffer.from(row.tokenHash, "hex");
	const b = Buffer.from(hash, "hex");
	if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
	// Last-used is informational: recorded at most once a minute, and a failure
	// to record it must not fail the call.
	if (!row.lastUsedAt || Date.now() - row.lastUsedAt.getTime() > 60_000) {
		void prisma.agentIdentity
			.update({ where: { id: row.id }, data: { lastUsedAt: new Date() } })
			.catch(() => undefined);
	}
	return { id: row.id, name: row.name, tenantId: row.databaseConfigId };
}
