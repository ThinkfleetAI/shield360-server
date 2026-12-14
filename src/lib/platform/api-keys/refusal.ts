import getMessage from "@/constants/messages";
import { AGENT_TOKEN_PREFIX } from "@/lib/platform/agent-gateway/identity";
import { INSTALL_KEY_PREFIX } from "@/lib/platform/collector/enrollment";
import prisma from "@/lib/prisma";
import { hashAPIKey } from "./hash";

// SHIELD: Connect an app — why ingest refused a key, said plainly. Every
// refusal used to be "No such apiKey exists!", whether the app sent nothing,
// an install key, an agent token or a revoked key (demo, 2026-10-31).
//
// Worked out only on the refusal path. The kind of token is read from its
// prefix; only a token shaped like an API key is looked up, by its hash, to
// tell a revoked key from an unknown one. Never logs or echoes the token.

export const KEY_REFUSALS = ["missing", "install_key", "agent_token", "not_api_key", "revoked", "creator_removed", "unknown"] as const;
export type KeyRefusal = (typeof KEY_REFUSALS)[number];

const API_KEY_PREFIX = "shield360-";

/** The refusal a token's shape alone decides, or null when only a lookup can tell. */
export function refusalFromShape(token: string | null | undefined): KeyRefusal | null {
	const value = (token || "").trim();
	if (!value) return "missing";
	if (value.startsWith(INSTALL_KEY_PREFIX)) return "install_key";
	if (value.startsWith(AGENT_TOKEN_PREFIX)) return "agent_token";
	if (!value.startsWith(API_KEY_PREFIX)) return "not_api_key";
	return null;
}

/** Why a token that did not authenticate was refused. */
export async function explainKeyRefusal(token: string | null | undefined): Promise<KeyRefusal> {
	const shaped = refusalFromShape(token);
	if (shaped) return shaped;
	try {
		const row = await prisma.aPIKeys.findFirst({ where: { apiKeyHash: hashAPIKey((token as string).trim()) }, select: { isDeleted: true } });
		if (!row) return "unknown";
		// A key that exists and is not revoked fails only when its creator lost access (api-keys creatorStillHasAccess).
		return row.isDeleted ? "revoked" : "creator_removed";
	} catch {
		return "unknown";
	}
}

/** The 401 an ingest route answers: the plain reason in `err`, its code in `reason`. */
export function keyRefusalResponse(reason: KeyRefusal): Response {
	return Response.json({ err: getMessage().INGEST_KEY_REFUSALS[reason], reason }, { status: 401 });
}
