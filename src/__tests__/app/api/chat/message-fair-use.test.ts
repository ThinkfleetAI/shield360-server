/**
 * @jest-environment node
 *
 * SHIELD: hosted fair use — Rex on Shield360's own model refuses with 402
 * once the plan's monthly messages or tokens are used, and counts each
 * message it accepts; on the organisation's own provider key it is never
 * checked or counted.
 */
jest.mock("@/helpers/server/auth", () => ({ resolveRequestAuth: jest.fn() }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn() }));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfigWithApiKey: jest.fn() }));
jest.mock("@/lib/platform/chat/stream", () => ({
	streamChatMessage: jest.fn(async () => ({ responseText: "answer", streamError: null })),
	formatStreamError: jest.fn(() => "error"),
}));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));
jest.mock("@/lib/organisation", () => ({ getCurrentOrganisation: jest.fn(async () => ({ id: "org-1" })) }));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (handler: unknown) => handler }));
const mockCheck = jest.fn();
const mockRecord = jest.fn();
jest.mock("@/lib/billing/fair-use", () => ({
	...jest.requireActual("@/lib/billing/fair-use"),
	checkPlatformAiAllowance: (...a: unknown[]) => mockCheck(...a),
	recordPlatformAiUsage: (...a: unknown[]) => mockRecord(...a),
}));

import { POST } from "@/app/api/chat/message/route";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { streamChatMessage } from "@/lib/platform/chat/stream";
import { chatErrorText } from "@/lib/platform/chat/error-text";

const request = () =>
	({
		json: async () => ({ conversationId: "c1", content: "How much did we spend?" }),
		headers: { get: () => null },
	}) as any;

const MANAGED = { data: { id: "platform-litellm", provider: "litellm", model: "claude-sonnet-4-5", apiKey: "platform", vaultId: "", meta: "{}", managed: true } };
const OWN_KEY = { data: { provider: "anthropic", model: "claude-sonnet-4-5", apiKey: "k", vaultId: "v" } };

beforeEach(() => {
	jest.clearAllMocks();
	(resolveRequestAuth as jest.Mock).mockResolvedValue([null, { userId: "u1", databaseConfigId: "db-1" }]);
	mockCheck.mockResolvedValue(null);
});

async function drain(response: Response) {
	const reader = response.body?.getReader();
	while (reader && !(await reader.read()).done) {
		// Read to the end so the stream's work runs.
	}
}

it("refuses with 402, saying how to continue, once the month's messages are used", async () => {
	(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(MANAGED);
	mockCheck.mockResolvedValue({ allowance: "assistant_messages", allowed: 50, used: 50, retryAfterSeconds: 100 });
	const response = await POST(request());
	expect(response.status).toBe(402);
	const body = await response.json();
	expect(body).toMatchObject({ upgrade: true, ownKey: true, limit: "assistant_messages", allowed: 50 });
	expect(body.err).toContain("own AI provider key");
	expect(mockCheck).toHaveBeenCalledWith("org-1", "assistant");
	expect(streamChatMessage).not.toHaveBeenCalled();
	expect(mockRecord).not.toHaveBeenCalled();
});

it("refuses once the month's tokens are used", async () => {
	(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(MANAGED);
	mockCheck.mockResolvedValue({ allowance: "platform_ai_tokens", allowed: 10, used: 10, retryAfterSeconds: 100 });
	const response = await POST(request());
	expect(response.status).toBe(402);
	expect((await response.json()).limit).toBe("platform_ai_tokens");
});

it("counts the message and its tokens when it runs on Shield360's model", async () => {
	(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(MANAGED);
	await drain(await POST(request()));
	expect(mockRecord).toHaveBeenCalledWith("org-1", { assistantMessages: 1 });
	expect(streamChatMessage).toHaveBeenCalledWith(expect.objectContaining({ platformManaged: true, organisationId: "org-1" }));
});

it("neither checks nor counts a message on the organization's own key", async () => {
	(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(OWN_KEY);
	mockCheck.mockResolvedValue({ allowance: "assistant_messages", allowed: 50, used: 50, retryAfterSeconds: 100 });
	const response = await POST(request());
	expect(response.status).toBe(200);
	await drain(response);
	expect(mockCheck).not.toHaveBeenCalled();
	expect(mockRecord).not.toHaveBeenCalled();
	expect(streamChatMessage).toHaveBeenCalledWith(expect.objectContaining({ platformManaged: false }));
});

describe("what the chat panels show for a refusal", () => {
	it("is the message, not the JSON around it", () => {
		expect(chatErrorText(JSON.stringify({ err: "Used up.", upgrade: true }))).toBe("Used up.");
		expect(chatErrorText(JSON.stringify("Chat not configured."))).toBe("Chat not configured.");
		expect(chatErrorText("plain text")).toBe("plain text");
		expect(chatErrorText("   ")).toBe("");
		expect(chatErrorText(JSON.stringify({ other: 1 }))).toBe('{"other":1}');
	});
});
