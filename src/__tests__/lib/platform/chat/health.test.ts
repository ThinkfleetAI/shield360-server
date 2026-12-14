/**
 * @jest-environment node
 *
 * Whether Rex's model answers: checked, cached, and never guessed.
 */
jest.mock("ai", () => ({ generateText: jest.fn() }));
jest.mock("@/lib/platform/chat/stream", () => ({
	getModelInstance: jest.fn(() => ({ model: "m" })),
}));
jest.mock("@/lib/platform/chat/config", () => ({
	getChatConfigWithApiKey: jest.fn(),
}));

import { generateText } from "ai";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import {
	cachedChatHealth,
	describeProviderError,
	forgetChatHealth,
	getChatHealth,
	HEALTH_TTL_MS,
	probeChatModel,
	rememberChatHealth,
} from "@/lib/platform/chat/health";

const config = { provider: "anthropic", model: "claude-3-5-haiku-20241022", apiKey: "k" };

beforeEach(() => {
	jest.clearAllMocks();
	forgetChatHealth();
});

describe("probeChatModel", () => {
	it("is well when the provider answers", async () => {
		(generateText as jest.Mock).mockResolvedValue({ text: "ok" });
		const health = await probeChatModel(config);
		expect(health).toMatchObject({ ok: true, provider: "anthropic", model: config.model });
		expect(health.error).toBeUndefined();
		const call = (generateText as jest.Mock).mock.calls[0][0];
		expect(call.maxOutputTokens).toBeLessThanOrEqual(5);
		expect(call.abortSignal).toBeDefined();
	});

	it("carries the provider's own words when it refuses", async () => {
		const refusal = Object.assign(new Error("model: claude-3-5-haiku-20241022"), { statusCode: 404 });
		(generateText as jest.Mock).mockRejectedValue(refusal);
		const health = await probeChatModel(config);
		expect(health.ok).toBe(false);
		expect(health.error).toContain("404");
		expect(health.error).toContain("model: claude-3-5-haiku-20241022");
	});
});

describe("describeProviderError", () => {
	it("keeps status, message and body, trimmed", () => {
		const error = Object.assign(new Error("boom"), { statusCode: 429, responseBody: "x".repeat(1000) });
		const text = describeProviderError(error);
		expect(text.startsWith("429 boom")).toBe(true);
		expect(text.length).toBeLessThanOrEqual(400);
		expect(describeProviderError("plain")).toBe("plain");
	});
});

describe("getChatHealth", () => {
	it("is null with nothing configured", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue({ err: "none" });
		expect(await getChatHealth("db-1")).toBeNull();
		expect(generateText).not.toHaveBeenCalled();
	});

	it("probes once and trusts the verdict until it ages out", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue({ data: config });
		(generateText as jest.Mock).mockResolvedValue({ text: "ok" });

		const first = await getChatHealth("db-1");
		const second = await getChatHealth("db-1");
		expect(first?.ok).toBe(true);
		expect(second).toEqual(first);
		expect(generateText).toHaveBeenCalledTimes(1);

		// Stale: checked longer ago than the TTL.
		rememberChatHealth("db-1", { ...first!, checkedAt: new Date(Date.now() - HEALTH_TTL_MS - 1000).toISOString() });
		expect(cachedChatHealth("db-1", config.provider, config.model)).toBeNull();
		await getChatHealth("db-1");
		expect(generateText).toHaveBeenCalledTimes(2);
	});

	it("keeps verdicts apart per tenant and per model", async () => {
		rememberChatHealth("db-1", { ok: false, provider: "anthropic", model: "a", checkedAt: new Date().toISOString(), error: "x" });
		expect(cachedChatHealth("db-2", "anthropic", "a")).toBeNull();
		expect(cachedChatHealth("db-1", "anthropic", "b")).toBeNull();
		expect(cachedChatHealth("db-1", "anthropic", "a")?.ok).toBe(false);
	});

	it("re-probes when forced", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue({ data: config });
		(generateText as jest.Mock).mockResolvedValue({ text: "ok" });
		await getChatHealth("db-1");
		await getChatHealth("db-1", { force: true });
		expect(generateText).toHaveBeenCalledTimes(2);
	});
});
