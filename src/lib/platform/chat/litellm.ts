import { isCloudEdition } from "@/lib/edition";

// Rex's platform model, and LiteLLM as a provider a deployment configures.
//
// SHIELD: the cloud runs Rex on Anthropic directly, with the platform's key
// (SHIELD360_PLATFORM_ANTHROPIC_API_KEY) and a real Anthropic model id set in
// the environment, so a retirement is a one-line change and the chat health
// check still reports one. Usage is metered per organisation (metering.ts).
// A customer who saves their own provider in Chat Settings still gets it —
// the platform model is the default, not a cage.
//
// The platform's own LiteLLM gateway (the flobyte one) has been shut down, so
// nothing here falls back to it or holds a key for it any more. LiteLLM stays
// a provider an installed deployment can configure, at the URL its operator
// sets in SHIELD360_LITELLM_BASE_URL.

export const LITELLM_PROVIDER_ID = "litellm";

/** The model Rex runs on when the platform calls Anthropic directly. */
export const PLATFORM_ANTHROPIC_DEFAULT_MODEL = "claude-sonnet-4-6";

/** LiteLLM's own default address, for an operator who runs it beside Shield360 without saying where. */
const LITELLM_DEFAULT_BASE_URL = "http://localhost:4000/v1";

/** The OpenAI-compatible base URL of the LiteLLM a deployment configured. */
export function litellmBaseURL(env: Record<string, string | undefined> = process.env): string {
	return env.SHIELD360_LITELLM_BASE_URL?.trim().replace(/\/+$/, "") || LITELLM_DEFAULT_BASE_URL;
}

export type PlatformChatConfig = {
	id: string;
	provider: string;
	model: string;
	vaultId: string;
	meta: string;
	apiKey: string;
	/** True when the platform, not the customer, chose this. */
	managed: true;
};

/**
 * The platform-managed Rex configuration, when this deployment has one: the
 * cloud edition with a platform Anthropic key in its environment. Null
 * everywhere else, so nothing outside the cloud ever answers with the
 * platform's key.
 */
export function platformChatConfig(env: Record<string, string | undefined> = process.env): PlatformChatConfig | null {
	if (!isCloudEdition()) return null;
	const anthropicKey = env.SHIELD360_PLATFORM_ANTHROPIC_API_KEY?.trim();
	if (!anthropicKey) return null;
	return {
		id: "platform-anthropic",
		provider: "anthropic",
		model: env.SHIELD360_PLATFORM_ANTHROPIC_MODEL?.trim() || PLATFORM_ANTHROPIC_DEFAULT_MODEL,
		vaultId: "",
		meta: "{}",
		apiKey: anthropicKey,
		managed: true,
	};
}
