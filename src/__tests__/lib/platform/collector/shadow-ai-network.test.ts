/**
 * @jest-environment node
 */
jest.mock("@/lib/prisma", () => ({ __esModule: true, default: {} }));
jest.mock("@/lib/platform/common", () => ({
	connectorDataCollector: jest.fn(),
	intelligenceDataCollector: jest.fn(),
	dataCollector: jest.fn(),
}));

import { attributableProvider } from "@/lib/platform/collector/shadow-ai";

describe("network evidence attribution", () => {
	it("takes a connection to a vendor's own API address as evidence of that vendor", () => {
		expect(attributableProvider("anthropic", false)).toBe("anthropic");
		expect(attributableProvider("openai", false)).toBe("openai");
		expect(attributableProvider("OpenAI", false)).toBe("openai");
	});

	it("does not take a connection to a shared Google address as evidence of Gemini use", () => {
		// The ChatGPT app's Codex helper reaching a Google front end is not a Gemini client.
		expect(attributableProvider("google", false)).toBeNull();
	});

	it("does take it when the process also held a Google API key", () => {
		expect(attributableProvider("google", true)).toBe("google");
	});

	it("ignores observations with no provider at all", () => {
		expect(attributableProvider("", false)).toBeNull();
	});
});
