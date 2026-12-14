/**
 * @jest-environment node
 *
 * SHIELD: hosted fair use on every surface (security assessment 2026-11,
 * follow-up: "gateway AI budget enforcement"). Rex chat and the analyst
 * already checked the plan's monthly platform AI tokens before calling
 * Shield360's own model; trace analysis and prompt review did not, so they
 * spent platform-funded tokens without limit and were never counted. Now
 * both refuse over the allowance (402) before the model is called, count
 * what they use, and are never checked on the organisation's own key.
 */
jest.mock("ai", () => ({ generateText: jest.fn(), streamText: jest.fn() }));
jest.mock("@/lib/platform/chat/config", () => ({ getChatConfigWithApiKey: jest.fn() }));
jest.mock("@/lib/platform/chat/metering", () => ({
	...jest.requireActual("@/lib/platform/chat/metering"),
	organisationIdForDatabaseConfig: jest.fn(async () => "org-1"),
	meterChatUsage: jest.fn(async () => true),
}));
jest.mock("@/lib/platform/chat/stream", () => ({ getModelInstance: jest.fn(() => ({})) }));
jest.mock("@/lib/platform/traces/read", () => ({ getTraceHierarchy: jest.fn() }));
jest.mock("@/lib/platform/chat/otter-runs", () => ({ saveOtterRun: jest.fn(async () => ({ data: "run-1" })) }));
jest.mock("@/lib/db-config", () => ({ getDBConfigByUser: jest.fn(async () => ({ id: "db-1" })) }));
jest.mock("@/lib/session", () => ({ getCurrentUser: jest.fn(async () => ({ id: "u1" })) }));
jest.mock("@/lib/platform/api-keys", () => ({ getAPIKeyInfo: jest.fn() }));
jest.mock("@/lib/posthog", () => ({ __esModule: true, default: { fireEvent: jest.fn() } }));
jest.mock("@/lib/demo/read-only", () => ({ withDemoReadOnly: (handler: unknown) => handler }));
jest.mock("@/lib/modules/enforcement", () => ({ withModuleAccess: (handler: unknown) => handler, refuseMissingModule: jest.fn(async () => null) }));
const mockCheck = jest.fn();
const mockRecord = jest.fn();
jest.mock("@/lib/billing/fair-use", () => ({
	...jest.requireActual("@/lib/billing/fair-use"),
	checkPlatformAiAllowance: (...a: unknown[]) => mockCheck(...a),
	recordPlatformAiUsage: (...a: unknown[]) => mockRecord(...a),
}));

import { generateText } from "ai";
import { POST as IMPROVE } from "@/app/api/prompt/improve/route";
import { streamTraceImprovementAnalysis } from "@/lib/platform/chat/improvement";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { getTraceHierarchy } from "@/lib/platform/traces/read";
import getMessage from "@/constants/messages";

const MANAGED = { data: { id: "platform-anthropic", provider: "anthropic", model: "claude-sonnet-4-6", apiKey: "platform", vaultId: "", meta: "{}", managed: true } };
const OWN_KEY = { data: { provider: "anthropic", model: "claude-sonnet-4-6", apiKey: "k", vaultId: "v" } };
const OVER = { allowance: "platform_ai_tokens", allowed: 10, used: 10, retryAfterSeconds: 100 };

const improveRequest = () => ({ json: async () => ({ prompt: "You are a helpful assistant." }), headers: { get: () => null } }) as unknown as Request;

beforeEach(() => {
	jest.clearAllMocks();
	mockCheck.mockResolvedValue(null);
	(generateText as jest.Mock).mockResolvedValue({ text: JSON.stringify({ suggestions: [] }), usage: { inputTokens: 120, outputTokens: 30 } });
});

describe("trace analysis", () => {
	it("is refused over the plan's platform AI tokens, before any trace is read or model called", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(MANAGED);
		mockCheck.mockResolvedValue(OVER);
		const result = await streamTraceImprovementAnalysis("span-1", "db-1");
		expect(result).toMatchObject({ err: getMessage().FAIR_USE_AI_TOKENS_REACHED, denial: OVER });
		expect(mockCheck).toHaveBeenCalledWith("org-1", "analyst");
		expect(getTraceHierarchy).not.toHaveBeenCalled();
	});

	it("is never checked on the organisation's own key", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(OWN_KEY);
		(getTraceHierarchy as jest.Mock).mockResolvedValue({ err: "stop here" });
		await streamTraceImprovementAnalysis("span-1", "db-1");
		expect(mockCheck).not.toHaveBeenCalled();
		expect(getTraceHierarchy).toHaveBeenCalled();
	});
});

describe("prompt review", () => {
	it("is refused with 402 over the plan's platform AI tokens, and never calls the model", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(MANAGED);
		mockCheck.mockResolvedValue(OVER);
		const res = await IMPROVE(improveRequest());
		expect(res.status).toBe(402);
		expect(mockCheck).toHaveBeenCalledWith("org-1", "analyst");
		expect(generateText).not.toHaveBeenCalled();
		expect(mockRecord).not.toHaveBeenCalled();
	});

	it("counts the tokens it used on the platform model", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(MANAGED);
		const res = await IMPROVE(improveRequest());
		expect(res.status).toBe(200);
		expect(mockRecord).toHaveBeenCalledWith("org-1", expect.objectContaining({ tokens: 150 }));
	});

	it("is neither checked nor counted on the organisation's own key", async () => {
		(getChatConfigWithApiKey as jest.Mock).mockResolvedValue(OWN_KEY);
		const res = await IMPROVE(improveRequest());
		expect(res.status).toBe(200);
		expect(mockCheck).not.toHaveBeenCalled();
		expect(mockRecord).not.toHaveBeenCalled();
	});
});
