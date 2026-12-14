/**
 * A tenant's model comparison never runs on the platform's own provider key.
 * Every AI SDK provider (and the legacy vendor SDKs) reads its environment
 * variable when it is given no key, so a missing key must stop the call.
 */
jest.mock("ai", () => ({ generateText: jest.fn(async () => ({ text: "ok", usage: {}, finishReason: "stop" })) }));
jest.mock("@ai-sdk/openai", () => ({ createOpenAI: jest.fn(() => (model: string) => ({ model })) }));
jest.mock("@ai-sdk/anthropic", () => ({ createAnthropic: jest.fn(() => (model: string) => ({ model })) }));
jest.mock("@ai-sdk/google", () => ({
	google: jest.fn(),
	createGoogleGenerativeAI: jest.fn(() => (model: string) => ({ model })),
}));
jest.mock("@ai-sdk/mistral", () => ({ createMistral: jest.fn(() => (model: string) => ({ model })) }));
jest.mock("@ai-sdk/cohere", () => ({ createCohere: jest.fn(() => (model: string) => ({ model })) }));
const openAIConstructor = jest.fn();
jest.mock("openai", () => ({
	__esModule: true,
	default: jest.fn().mockImplementation((options: unknown) => {
		openAIConstructor(options);
		return { chat: { completions: { create: jest.fn() } } };
	}),
}));
jest.mock("@/helpers/server/shield360", () => ({ __esModule: true, default: { getChatModelCost: () => 0 } }));

import { AISdkAdapter } from "@/lib/platform/openground/ai-sdk-adapter";
import OpenAIProvider from "@/lib/platform/openground/providers/openai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { generateText } from "ai";

describe("openground provider keys", () => {
	const saved = { ...process.env };
	beforeEach(() => {
		process.env.OPENAI_API_KEY = "platform-openai";
		process.env.GOOGLE_GENERATIVE_AI_API_KEY = "platform-google";
		jest.clearAllMocks();
	});
	afterAll(() => {
		process.env = { ...saved };
	});

	it("refuses a comparison with no key", async () => {
		for (const provider of ["openai", "anthropic", "google", "mistral", "cohere"]) {
			await expect(
				AISdkAdapter.generateCompletion({ provider, model: "m", apiKey: "" })
			).rejects.toThrow("never uses its own key");
		}
		expect(generateText).not.toHaveBeenCalled();
	});

	it("hands Google the tenant's key explicitly", async () => {
		await AISdkAdapter.generateCompletion({ provider: "google", model: "gemini", apiKey: "tenant-key" });
		expect(createGoogleGenerativeAI).toHaveBeenCalledWith({ apiKey: "tenant-key" });
	});

	it("the legacy OpenAI provider does not fall back to OPENAI_API_KEY", async () => {
		await expect(
			OpenAIProvider.evaluate({ prompt: "p", type: "chat", temperature: 0, top_p: 1, model: "gpt", max_tokens: 1 })
		).rejects.toThrow("never uses its own key");
		expect(openAIConstructor).not.toHaveBeenCalled();
	});
});
