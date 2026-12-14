// SHIELD: the AI proxy as a guard-event source and its model-API clients.
import { clientLabel, sourceLabel } from "@/components/(playground)/compliance/labels";
import {
	GUARD_EVENTS_CLIENT_ANTHROPIC_API,
	GUARD_EVENTS_CLIENT_GEMINI_API,
	GUARD_EVENTS_CLIENT_OPENAI_API,
	GUARD_EVENTS_SOURCE_EXTENSION,
	GUARD_EVENTS_SOURCE_PROXY,
} from "@/constants/messages/en";

describe("compliance labels — AI proxy", () => {
	it("names the proxy source", () => {
		expect(sourceLabel("proxy")).toBe(GUARD_EVENTS_SOURCE_PROXY);
		expect(GUARD_EVENTS_SOURCE_PROXY).toBe("AI proxy");
		expect(sourceLabel("extension")).toBe(GUARD_EVENTS_SOURCE_EXTENSION);
		expect(sourceLabel("unknown-source")).toBe("unknown-source");
	});

	it("names the model APIs the proxy reports as clients", () => {
		expect(clientLabel("openai-api")).toBe(GUARD_EVENTS_CLIENT_OPENAI_API);
		expect(clientLabel("anthropic-api")).toBe(GUARD_EVENTS_CLIENT_ANTHROPIC_API);
		expect(clientLabel("gemini-api")).toBe(GUARD_EVENTS_CLIENT_GEMINI_API);
		expect(clientLabel("chatgpt-web")).toBe("ChatGPT");
		expect(clientLabel("mystery-api")).toBe("mystery-api");
		expect(clientLabel("")).toBe("—");
	});
});
