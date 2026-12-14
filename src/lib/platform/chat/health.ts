import { generateText } from "ai";

import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { getModelInstance } from "@/lib/platform/chat/stream";

// Whether Rex's model answers.
//
// Rex ran for a week on a model Anthropic had retired, and nobody knew: every
// question failed inside a stream the reader ignored, and the trace analysis
// reported "could not be parsed". A configured model is a claim, not a fact.
// This checks the claim — a one-token call through the configured provider —
// on save, so a retired model cannot be saved; on demand, so the chat page can
// say what is wrong; and on a schedule, so the failure is logged the hour it
// starts rather than found by the next person to ask Rex something.

export type ChatHealth = {
	ok: boolean;
	provider: string;
	model: string;
	checkedAt: string;
	/** The provider's own words when it refused, trimmed. */
	error?: string;
	latencyMs?: number;
};

/** How long a verdict is trusted before it is checked again. */
export const HEALTH_TTL_MS = 15 * 60_000;
/** A model that takes longer than this to say one token is not answering. */
const PROBE_TIMEOUT_MS = 20_000;

const cache = new Map<string, ChatHealth>();

function cacheKey(databaseConfigId: string | undefined, provider: string, model: string) {
	return `${databaseConfigId ?? "current"}|${provider}|${model}`;
}

export function describeProviderError(error: unknown): string {
	if (error instanceof Error) {
		const candidate = error as Error & { statusCode?: unknown; responseBody?: unknown };
		const parts = [candidate.statusCode, candidate.message, candidate.responseBody]
			.filter((part) => part !== undefined && part !== null && part !== "")
			.map((part) => (typeof part === "string" ? part : JSON.stringify(part)));
		return (parts.join(" ") || error.message).slice(0, 400);
	}
	return String(error ?? "unknown error").slice(0, 400);
}

/**
 * One short call through the configured provider and model. The answer's
 * content is irrelevant; that the provider produced one is the whole test.
 */
export async function probeChatModel(config: {
	provider: string;
	apiKey: string;
	model: string;
}): Promise<ChatHealth> {
	const started = Date.now();
	const checkedAt = new Date(started).toISOString();
	try {
		const model = getModelInstance(config.provider, config.apiKey, config.model);
		await generateText({
			model,
			prompt: "Reply with the single word: ok",
			maxOutputTokens: 5,
			temperature: 0,
			abortSignal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
		});
		return {
			ok: true,
			provider: config.provider,
			model: config.model,
			checkedAt,
			latencyMs: Date.now() - started,
		};
	} catch (error) {
		return {
			ok: false,
			provider: config.provider,
			model: config.model,
			checkedAt,
			latencyMs: Date.now() - started,
			error: describeProviderError(error),
		};
	}
}

/** The last verdict for this tenant's configured model, if one is fresh. */
export function cachedChatHealth(
	databaseConfigId: string | undefined,
	provider: string,
	model: string,
	now = Date.now()
): ChatHealth | null {
	const hit = cache.get(cacheKey(databaseConfigId, provider, model));
	if (!hit) return null;
	return now - Date.parse(hit.checkedAt) <= HEALTH_TTL_MS ? hit : null;
}

export function rememberChatHealth(databaseConfigId: string | undefined, health: ChatHealth): void {
	cache.set(cacheKey(databaseConfigId, health.provider, health.model), health);
}

/** For tests. */
export function forgetChatHealth(): void {
	cache.clear();
}

/**
 * The health of a tenant's configured model: the cached verdict when it is
 * fresh, otherwise a new probe. Null when there is no configuration to check.
 */
export async function getChatHealth(
	databaseConfigId: string | undefined,
	options: { force?: boolean } = {}
): Promise<ChatHealth | null> {
	const { data: config, err } = await getChatConfigWithApiKey(databaseConfigId);
	if (err || !config) return null;
	if (!options.force) {
		const fresh = cachedChatHealth(databaseConfigId, config.provider, config.model);
		if (fresh) return fresh;
	}
	const health = await probeChatModel(config);
	rememberChatHealth(databaseConfigId, health);
	return health;
}
