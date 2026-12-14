import { getChatConfig, resolveChatApiKey } from "@/lib/platform/chat/config";
import { LITELLM_PROVIDER_ID, litellmBaseURL } from "@/lib/platform/chat/litellm";
import { longContextOf, type LiteLLMEntry, type ModelRow } from "@/lib/platform/providers/litellm";

// The gateway's own account of what it serves.
//
// Shield360 sees a LiteLLM alias — "claude-opus-4-5" — and only the gateway
// knows that today it means Opus 4.6 at $5 a million. A price typed in beside
// the alias goes stale the day the gateway is repointed, and a seed shipped
// with the platform was already stale once. So the LiteLLM provider's rows
// are read from the gateway's model list, which carries each alias with the
// model it routes to and that model's price, and they are refreshed with the
// rest of the catalogue.

export type GatewayConnection = {
	baseURL: string;
	apiKey: string;
	/** True when the platform's gateway answered, not one the tenant configured. */
	managed: boolean;
};

/** One entry of LiteLLM's model list, in the fields that matter here. */
export type GatewayModelInfo = {
	model_name?: string;
	litellm_params?: { model?: string };
	model_info?: LiteLLMEntry;
};

const TIMEOUT_MS = 15_000;

/**
 * The gateway a tenant's Rex runs on, when there is one: a LiteLLM the tenant
 * configured in Chat Settings, with the key from their vault. Without one
 * there are no gateway rows to refresh, and that is a normal answer, not an
 * error. SHIELD: the platform's own gateway has been shut down, so there is
 * no platform fallback.
 */
export async function gatewayConnection(databaseConfigId: string): Promise<GatewayConnection | null> {
	const { data: config } = await getChatConfig(databaseConfigId);
	if (config && config.provider === LITELLM_PROVIDER_ID && config.vaultId) {
		const { apiKey } = await resolveChatApiKey(config.vaultId, databaseConfigId);
		if (apiKey) return { baseURL: litellmBaseURL(), apiKey, managed: false };
	}
	return null;
}

/** LiteLLM answers its model list at /model/info, under the same /v1 root as chat. */
export function modelInfoURL(baseURL: string): string {
	return `${baseURL.replace(/\/+$/, "")}/model/info`;
}

export async function fetchGatewayModels(
	connection: GatewayConnection,
	fetchImpl: typeof fetch = fetch
): Promise<{ data?: GatewayModelInfo[]; error?: string }> {
	const controller = new AbortController();
	const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
	try {
		const response = await fetchImpl(modelInfoURL(connection.baseURL), {
			headers: { Authorization: `Bearer ${connection.apiKey}` },
			signal: controller.signal,
			cache: "no-store",
		});
		if (!response.ok) return { error: `The gateway answered HTTP ${response.status}.` };
		const json = (await response.json()) as { data?: unknown };
		if (!json || !Array.isArray(json.data)) return { error: "The gateway's model list was not in the expected shape." };
		return { data: json.data as GatewayModelInfo[] };
	} catch (error) {
		return { error: error instanceof Error ? error.message : String(error) };
	} finally {
		clearTimeout(timer);
	}
}

const perMillion = (perToken: number | undefined) =>
	perToken && perToken > 0 ? Math.round(perToken * 1_000_000 * 1_000_000) / 1_000_000 : 0;

/** "anthropic/claude-opus-4-6" as a person would say it: "claude-opus-4-6". */
export function upstreamName(model: string | undefined): string {
	return (model || "").replace(/^[a-z0-9_.-]+\//i, "");
}

const MODEL_TYPES: Record<string, string> = {
	chat: "chat",
	completion: "chat",
	responses: "chat",
	embedding: "embedding",
	image_generation: "image",
	audio_transcription: "audio",
	audio_speech: "audio",
};

/**
 * The gateway's list as rows for the LiteLLM provider.
 *
 * The alias is the model id, because that is the name Rex and the telemetry
 * use. The display name says what it routes to, so a reader of Manage Models
 * can see that "claude-opus-4-5" is Opus 4.6 without opening the gateway.
 * Nothing but the alias, the upstream model name and the prices is read
 * from an entry: the rest of litellm_params is the gateway's own business.
 */
export function mapGatewayModels(entries: GatewayModelInfo[]): ModelRow[] {
	const rows: ModelRow[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		const alias = (entry?.model_name || "").trim();
		if (!alias || seen.has(alias)) continue;
		seen.add(alias);
		const info = entry.model_info || {};
		const upstream = upstreamName(entry.litellm_params?.model);
		rows.push({
			provider: LITELLM_PROVIDER_ID,
			model_id: alias,
			display_name: upstream && upstream !== alias ? `${alias} → ${upstream}` : alias,
			model_type: MODEL_TYPES[info.mode || "chat"] || "chat",
			context_window: info.max_input_tokens || info.max_tokens || 4096,
			input_price_per_m_token: perMillion(info.input_cost_per_token),
			output_price_per_m_token: perMillion(info.output_cost_per_token),
			cache_read_price_per_m_token: perMillion(info.cache_read_input_token_cost),
			cache_creation_price_per_m_token: perMillion(info.cache_creation_input_token_cost),
			cache_creation_1h_price_per_m_token: perMillion(info.cache_creation_input_token_cost_above_1hr),
			...longContextOf(info),
			capabilities: [],
			is_default: false,
			price_source: "gateway",
		});
	}
	return rows;
}
