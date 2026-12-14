import { createHash } from "crypto";
import { getEdgeSettings } from "@/lib/platform/edge/store";
import { edgeWafPolicy } from "@/lib/platform/edge/waf-policy";
import { cachedVersion } from "@/lib/platform/response-rules/delivery-cache";
import { withResponseDecisions } from "@/lib/platform/response-rules/policy";
import { activeDecisions } from "@/lib/platform/response-rules/store";
// SHIELD: security rules engine — its access lists are part of the version.
import { edgeWafWithRules } from "@/lib/security/rules/serve";

// SHIELD: fast delivery to Edge. Edge reads its whole policy every few
// minutes (shield360.policy_refresh). Between reads, an Edge that the policy
// tells about this check (`edgeDecisions`) asks GET /api/edge/decisions every
// few seconds for the version of its access lists — allow, deny and challenge,
// as the policy serves them, so response-rule blocks and challenges, their
// undo and expiry, and blocks people add by hand. Only when the version
// differs from the one in its policy does Edge read the policy again.
//
// The version is a hash of the lists, not a counter: every server computes
// the same value from the same rows, an expired block changes it by itself
// (activeDecisions reads only those still in force), and a server whose cache
// is a moment behind only costs an Edge one policy read answered 304.

/** How often Edge checks, unless its own setting is slower. */
export const EDGE_DECISIONS_EVERY_SECONDS = 5;

type Access = { allow?: unknown; deny?: unknown; challenge?: unknown };

const sorted = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").sort() : []);

/** The version of the access lists in an edgeWaf policy section (undefined: none). */
export function edgeAccessVersion(edgeWaf: Record<string, unknown> | undefined): string {
	const access = (edgeWaf?.access ?? {}) as Access;
	const lists = { allow: sorted(access.allow), deny: sorted(access.deny), challenge: sorted(access.challenge) };
	return createHash("sha256").update(JSON.stringify(lists)).digest("hex").slice(0, 32);
}

/** What the policy route adds for an Edge instance: the version its lists have, and how often to check. */
export function edgeDecisionsAdvert(edgeWaf: Record<string, unknown> | undefined) {
	return { version: edgeAccessVersion(edgeWaf), everySeconds: EDGE_DECISIONS_EVERY_SECONDS };
}

/** The version, read as the policy route builds the lists. Throws when either store cannot be read. */
async function readVersion(databaseConfigId: string): Promise<string> {
	const [settings, decisions] = await Promise.all([getEdgeSettings(databaseConfigId), activeDecisions(databaseConfigId)]);
	return edgeAccessVersion(edgeWafPolicy(await edgeWafWithRules(databaseConfigId, withResponseDecisions(settings.waf, decisions))));
}

/**
 * The environment's current access version. One server reads the stores at
 * most once per DELIVERY_CACHE_MS per environment, however many Edge
 * instances ask.
 */
export function edgeDecisionsVersion(databaseConfigId: string): Promise<string> {
	return cachedVersion(databaseConfigId, () => readVersion(databaseConfigId));
}
