/**
 * @jest-environment node
 */
jest.mock("@/lib/platform/chat/config", () => ({
	getChatConfig: jest.fn(),
	resolveChatApiKey: jest.fn(),
}));
jest.mock("@/lib/platform/chat/litellm", () => ({
	LITELLM_PROVIDER_ID: "litellm",
	litellmBaseURL: jest.fn(() => "http://gateway.test/v1"),
}));

import { getChatConfig, resolveChatApiKey } from "@/lib/platform/chat/config";
import {
	fetchGatewayModels,
	gatewayConnection,
	mapGatewayModels,
	modelInfoURL,
	upstreamName,
	type GatewayModelInfo,
} from "@/lib/platform/providers/gateway";

// The gateway's list as LiteLLM ships it: an alias, what it routes to, and
// the routed model's price per token. Anything else under litellm_params is
// the gateway's own business and must not be read.
const ENTRIES: GatewayModelInfo[] = [
	{
		model_name: "claude-opus-4-5",
		litellm_params: { model: "anthropic/claude-opus-4-6", ...({ api_base: "x", not_for_us: "y" } as object) },
		model_info: {
			mode: "chat",
			input_cost_per_token: 0.000005,
			output_cost_per_token: 0.000025,
			cache_read_input_token_cost: 0.0000005,
			cache_creation_input_token_cost: 0.00000625,
			max_input_tokens: 1000000,
		},
	},
	{
		model_name: "memmesh-extractor",
		litellm_params: { model: "openai/memmesh-extractor" },
		model_info: { mode: "chat" },
	},
	{
		model_name: "text-embedding-3-small",
		litellm_params: { model: "openai/text-embedding-3-small" },
		model_info: { mode: "embedding", input_cost_per_token: 0.00000002, max_tokens: 8191 },
	},
	{ model_name: "claude-opus-4-5", litellm_params: { model: "anthropic/claude-opus-4-6" } },
	{ litellm_params: { model: "nameless" } },
];

describe("mapGatewayModels", () => {
	it("prices each alias at what it routes to, and says what that is", () => {
		const rows = mapGatewayModels(ENTRIES);
		const opus = rows.find((r) => r.model_id === "claude-opus-4-5")!;
		expect(opus).toMatchObject({
			provider: "litellm",
			display_name: "claude-opus-4-5 → claude-opus-4-6",
			input_price_per_m_token: 5,
			output_price_per_m_token: 25,
			cache_read_price_per_m_token: 0.5,
			cache_creation_price_per_m_token: 6.25,
			context_window: 1000000,
			price_source: "gateway",
		});
	});

	it("keeps a self-hosted alias with no price, for the picker", () => {
		const rows = mapGatewayModels(ENTRIES);
		expect(rows.find((r) => r.model_id === "memmesh-extractor")).toMatchObject({
			input_price_per_m_token: 0,
			output_price_per_m_token: 0,
			model_type: "chat",
		});
	});

	it("maps the mode, drops duplicates and nameless entries, and copies nothing else", () => {
		const rows = mapGatewayModels(ENTRIES);
		expect(rows.map((r) => r.model_id)).toEqual(["claude-opus-4-5", "memmesh-extractor", "text-embedding-3-small"]);
		expect(rows.find((r) => r.model_id === "text-embedding-3-small")!.model_type).toBe("embedding");
		expect(JSON.stringify(rows)).not.toContain("not_for_us");
		expect(JSON.stringify(rows)).not.toContain("api_base");
	});

	it("reads the upstream name without its provider prefix", () => {
		expect(upstreamName("anthropic/claude-opus-4-6")).toBe("claude-opus-4-6");
		expect(upstreamName("fal_ai/fal-ai/flux/schnell")).toBe("fal-ai/flux/schnell");
		expect(upstreamName(undefined)).toBe("");
	});
});

describe("gatewayConnection", () => {
	beforeEach(() => {
		jest.clearAllMocks();
	});

	it("uses the gateway the tenant configured, with the key from their vault", async () => {
		(getChatConfig as jest.Mock).mockResolvedValue({ data: { provider: "litellm", model: "m", vaultId: "v1" } });
		(resolveChatApiKey as jest.Mock).mockResolvedValue({ apiKey: "tenant-key" });
		await expect(gatewayConnection("db-1")).resolves.toEqual({ baseURL: "http://gateway.test/v1", apiKey: "tenant-key", managed: false });
		expect(resolveChatApiKey).toHaveBeenCalledWith("v1", "db-1");
	});

	// SHIELD: the platform's own gateway has been shut down; there is no fallback to it.
	it("has no platform gateway to fall back to when the tenant configured another provider", async () => {
		(getChatConfig as jest.Mock).mockResolvedValue({ data: { provider: "anthropic", model: "m", vaultId: "v1" } });
		await expect(gatewayConnection("db-1")).resolves.toBeNull();
		expect(resolveChatApiKey).not.toHaveBeenCalled();
	});

	it("answers null where there is no gateway at all", async () => {
		(getChatConfig as jest.Mock).mockResolvedValue({ data: undefined });
		await expect(gatewayConnection("db-1")).resolves.toBeNull();
	});
});

describe("fetchGatewayModels", () => {
	it("asks /model/info with the key and returns the list", async () => {
		const fetchImpl = jest.fn(async () => ({ ok: true, json: async () => ({ data: ENTRIES }) })) as unknown as typeof fetch;
		const result = await fetchGatewayModels({ baseURL: "http://gateway.test/v1/", apiKey: "k", managed: true }, fetchImpl);
		expect(result.data).toHaveLength(ENTRIES.length);
		const [url, init] = (fetchImpl as jest.Mock).mock.calls[0];
		expect(url).toBe("http://gateway.test/v1/model/info");
		expect((init as RequestInit).headers).toEqual({ Authorization: "Bearer k" });
	});

	it("reports a bad status or a wrong shape instead of throwing", async () => {
		const bad = jest.fn(async () => ({ ok: false, status: 401 })) as unknown as typeof fetch;
		await expect(fetchGatewayModels({ baseURL: "http://g", apiKey: "k", managed: true }, bad)).resolves.toEqual({ error: "The gateway answered HTTP 401." });
		const odd = jest.fn(async () => ({ ok: true, json: async () => ({ nope: 1 }) })) as unknown as typeof fetch;
		const result = await fetchGatewayModels({ baseURL: "http://g", apiKey: "k", managed: true }, odd);
		expect(result.error).toMatch(/expected shape/);
	});

	it("builds the info URL under the /v1 root", () => {
		expect(modelInfoURL("http://g/v1")).toBe("http://g/v1/model/info");
		expect(modelInfoURL("http://g/v1///")).toBe("http://g/v1/model/info");
	});
});
