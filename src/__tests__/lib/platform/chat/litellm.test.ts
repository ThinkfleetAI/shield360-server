/**
 * @jest-environment node
 *
 * Rex's platform model: Anthropic directly, in the cloud only. SHIELD: the
 * platform's own LiteLLM gateway has been shut down, so a leftover gateway
 * key never makes Rex call it; LiteLLM stays a provider a deployment points
 * at its own gateway.
 */
import { PLATFORM_ANTHROPIC_DEFAULT_MODEL, litellmBaseURL, platformChatConfig } from "@/lib/platform/chat/litellm";

const saved = process.env.SHIELD360_EDITION;

afterEach(() => {
	if (saved === undefined) delete process.env.SHIELD360_EDITION;
	else process.env.SHIELD360_EDITION = saved;
});

describe("litellmBaseURL", () => {
	it("is the deployment's own gateway, without a trailing slash, and never the retired platform one", () => {
		expect(litellmBaseURL({ SHIELD360_LITELLM_BASE_URL: "https://llm.example/v1/" })).toBe("https://llm.example/v1");
		expect(litellmBaseURL({})).toBe("http://localhost:4000/v1");
		expect(litellmBaseURL({})).not.toContain("flobyte");
	});
});

describe("platformChatConfig", () => {
	it("runs on Anthropic directly when the platform holds an Anthropic key", () => {
		process.env.SHIELD360_EDITION = "cloud";
		expect(platformChatConfig({ SHIELD360_PLATFORM_ANTHROPIC_API_KEY: "anthropic-placeholder" })).toMatchObject({
			id: "platform-anthropic",
			provider: "anthropic",
			model: PLATFORM_ANTHROPIC_DEFAULT_MODEL,
			managed: true,
			apiKey: "anthropic-placeholder",
		});
	});

	it("lets the operator pick the Anthropic model", () => {
		process.env.SHIELD360_EDITION = "cloud";
		expect(
			platformChatConfig({ SHIELD360_PLATFORM_ANTHROPIC_API_KEY: "a", SHIELD360_PLATFORM_ANTHROPIC_MODEL: "claude-sonnet-5-5" })?.model
		).toBe("claude-sonnet-5-5");
	});

	it("never falls back to the retired gateway, even with its key still in the environment", () => {
		process.env.SHIELD360_EDITION = "cloud";
		expect(platformChatConfig({ SHIELD360_LITELLM_API_KEY: "leftover-gateway-placeholder" })).toBeNull();
		expect(platformChatConfig({ SHIELD360_PLATFORM_ANTHROPIC_API_KEY: "a", SHIELD360_LITELLM_API_KEY: "g" })?.provider).toBe("anthropic");
	});

	it("never answers with the platform's key outside the cloud, or without one", () => {
		process.env.SHIELD360_EDITION = "enterprise";
		expect(platformChatConfig({ SHIELD360_PLATFORM_ANTHROPIC_API_KEY: "a" })).toBeNull();
		process.env.SHIELD360_EDITION = "cloud";
		expect(platformChatConfig({})).toBeNull();
		expect(platformChatConfig({ SHIELD360_PLATFORM_ANTHROPIC_API_KEY: "   " })).toBeNull();
	});
});
