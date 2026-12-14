/**
 * @jest-environment node
 *
 * SHIELD: Rex's step budget. An answer that used every step while still
 * calling tools used to end on "let me fetch …" with nothing after it. Now
 * one last call, without tools, answers from what was gathered — and only
 * then; an answer that finished on its own is left alone.
 */

const mockStreamText = jest.fn();
jest.mock("ai", () => ({
	streamText: (...args: unknown[]) => mockStreamText(...args),
	generateText: jest.fn(async () => ({ text: "Title" })),
	stepCountIs: (n: number) => ({ steps: n }),
}));
jest.mock("@ai-sdk/openai", () => ({ createOpenAI: () => () => ({}) }));
jest.mock("@ai-sdk/anthropic", () => ({ createAnthropic: () => () => ({}) }));
jest.mock("@ai-sdk/google", () => ({ google: () => ({}), createGoogleGenerativeAI: () => () => ({}) }));
jest.mock("@ai-sdk/mistral", () => ({ createMistral: () => () => ({}) }));
jest.mock("@ai-sdk/cohere", () => ({ createCohere: () => () => ({}) }));
jest.mock("@/lib/platform/chat/schema-context", () => ({ getChatSystemPrompt: () => "system" }));
jest.mock("@/lib/platform/chat/screen-context", () => ({ describeScreen: () => "" }));
jest.mock("@/lib/platform/common", () => ({ intelligenceDataCollector: jest.fn() }));
jest.mock("@/lib/telemetry-source", () => ({ isNativeSqlChatAvailable: jest.fn(async () => ({ available: false })) }));
const mockAddMessage = jest.fn(async () => undefined);
const mockUpdateConversation = jest.fn(async () => undefined);
jest.mock("@/lib/platform/chat/conversation", () => ({
	addMessage: (...a: unknown[]) => mockAddMessage(...(a as [])),
	getConversationMessages: jest.fn(async () => []),
	updateConversation: (...a: unknown[]) => mockUpdateConversation(...(a as [])),
}));
jest.mock("@/lib/platform/chat/tools", () => ({ getChatTools: () => ({ query: {} }) }));
jest.mock("@/lib/platform/chat/litellm", () => ({ litellmBaseURL: () => "" }));
jest.mock("@/lib/platform/chat/metering", () => ({ meterChatUsage: jest.fn() }));
jest.mock("@/lib/platform/chat/telemetry-sql-routing", () => ({ authorizeTelemetrySQLRouting: jest.fn() }));

import { MAX_CHAT_STEPS, WRAP_UP_INSTRUCTION, streamChatMessage } from "@/lib/platform/chat/stream";

async function* stream(parts: unknown[]) {
	for (const p of parts) yield p;
}

/** The main, tool-calling stream: two steps of text, ending as `finishReason` says. */
function mainRun(finishReason: string) {
	return (opts: { onFinish?: (e: unknown) => Promise<void> }) => {
		const parts = [
			{ type: "start-step" },
			{ type: "text-delta", text: "Let me check routing first!" },
			{ type: "tool-call", toolName: "query" },
			{ type: "tool-result", toolName: "query", result: { success: true, message: "ok" } },
			{ type: "start-step" },
			{ type: "text-delta", text: "The busiest service is dashful. Now let me fetch its errors." },
			{ type: "tool-call", toolName: "query" },
		];
		void opts.onFinish?.({ text: "", usage: { inputTokens: 1000, outputTokens: 100 }, steps: [] });
		return {
			fullStream: stream(parts),
			finishReason: Promise.resolve(finishReason),
			response: Promise.resolve({ messages: [{ role: "assistant", content: "gathered" }] }),
		};
	};
}

function wrapUpRun() {
	return {
		textStream: stream(["dashful had 42 errors, ", "mostly timeouts. I did not get to the logs."]),
		usage: Promise.resolve({ inputTokens: 500, outputTokens: 50 }),
	};
}

const params = {
	conversationId: "conv_1",
	content: "Find recent errors for my busiest service",
	provider: "anthropic",
	apiKey: "test",
	model: "claude",
	userId: "u1",
	dbConfigId: "cfg_1",
};

beforeEach(() => jest.clearAllMocks());

it("allows more steps than an investigation used to get", () => {
	expect(MAX_CHAT_STEPS).toBeGreaterThanOrEqual(10);
});

it("answers from what was gathered when the budget runs out mid-investigation", async () => {
	mockStreamText.mockImplementationOnce(mainRun("tool-calls")).mockImplementationOnce(wrapUpRun);
	const deltas: string[] = [];
	const { responseText } = await streamChatMessage({ ...params, onDelta: (d) => deltas.push(d) });

	expect(mockStreamText).toHaveBeenCalledTimes(2);
	const wrapUp = mockStreamText.mock.calls[1][0];
	expect(wrapUp.tools).toBeUndefined();
	expect(wrapUp.messages.at(-1)).toEqual({ role: "user", content: WRAP_UP_INSTRUCTION });
	expect(wrapUp.messages).toContainEqual({ role: "assistant", content: "gathered" });

	// Steps are separate paragraphs, and the answer follows the last one.
	expect(responseText).toBe(
		"Let me check routing first!\n\nThe busiest service is dashful. Now let me fetch its errors.\n\ndashful had 42 errors, mostly timeouts. I did not get to the logs."
	);
	expect(deltas.join("")).toBe(responseText);

	// The saved message carries both calls' tokens.
	const saved = (mockAddMessage.mock.calls as unknown as [Record<string, unknown>][]).map(([m]) => m).find((m) => m.role === "assistant");
	expect(saved).toMatchObject({ content: responseText, promptTokens: 1500, completionTokens: 150 });
});

it("leaves an answer that finished on its own alone", async () => {
	mockStreamText.mockImplementationOnce(mainRun("stop"));
	const { responseText } = await streamChatMessage(params);
	expect(mockStreamText).toHaveBeenCalledTimes(1);
	expect(responseText).toBe("Let me check routing first!\n\nThe busiest service is dashful. Now let me fetch its errors.");
});
