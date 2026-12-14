import { intelligenceDataCollector } from "../common";
import { SHIELD360_CHAT_CONFIG_TABLE } from "./table-details";
import Sanitizer from "@/utils/sanitizer";
import { getSecretById } from "../vault";
import { platformChatConfig } from "./litellm";
import { isEncrypted } from "@/utils/crypto";

export interface ChatConfig {
	id?: string;
	provider: string;
	model: string;
	vaultId: string;
	meta?: string;
}

export interface ChatConfigWithApiKey extends ChatConfig {
	apiKey: string;
}

export async function getChatConfig(
	databaseConfigId?: string
): Promise<{ data?: ChatConfig; err?: unknown }> {
	const query = `
		SELECT id, provider, model, vault_id AS vaultId, meta,
			created_at AS createdAt, updated_at AS updatedAt
		FROM ${SHIELD360_CHAT_CONFIG_TABLE} FINAL
		ORDER BY updated_at DESC
		LIMIT 1
	`;

	const { data, err } = await intelligenceDataCollector({ query }, "query", databaseConfigId);

	if (err) {
		return { err };
	}

	const records = data as ChatConfig[];
	if (!records || records.length === 0) {
		return { data: undefined };
	}

	return { data: records[0] };
}

/** The API key a chat configuration's vault entry holds, decrypted. */
export async function resolveChatApiKey(
	vaultId: string,
	databaseConfigId?: string
): Promise<{ apiKey?: string; err?: unknown }> {
	const { data: secrets, err: secretErr } = await getSecretById(vaultId, databaseConfigId, false, {
		logDecryptErrors: false,
	});
	if (secretErr || !secrets) {
		return { err: secretErr || "Failed to retrieve vault secrets" };
	}
	const secret = (secrets as any[])?.[0];
	if (!secret?.value) {
		return { err: "API key not found in vault. Please check your chat configuration." };
	}
	if (typeof secret.value === "string" && isEncrypted(secret.value)) {
		return {
			err: "Unable to decrypt the configured Chat API key. Re-save the selected Vault secret or set the same SHIELD360_VAULT_ENCRYPTION_KEY/NEXTAUTH_SECRET that was used to encrypt it.",
		};
	}
	return { apiKey: secret.value };
}

/**
 * The configuration Rex runs on for this data source, with its key.
 *
 * A configuration the customer saved wins. Without one, the cloud edition
 * answers with the platform's LiteLLM gateway (litellm.ts), so a customer
 * has Rex from the first minute without configuring a provider; an
 * installed deployment has no such fallback and is told to configure one.
 */
export async function getChatConfigWithApiKey(
	databaseConfigId?: string
): Promise<{ data?: ChatConfigWithApiKey; err?: unknown }> {
	const { data: config, err } = await getChatConfig(databaseConfigId);

	if (err || !config) {
		const platform = platformChatConfig();
		if (platform) return { data: platform };
		return { err: err || "Chat configuration not found. Please configure your AI provider in Chat Settings." };
	}

	const { apiKey, err: keyErr } = await resolveChatApiKey(config.vaultId, databaseConfigId);
	if (keyErr || !apiKey) return { err: keyErr };

	return { data: { ...config, apiKey } };
}

export async function upsertChatConfig(
	config: ChatConfig,
	databaseConfigId?: string
): Promise<{ data?: string; err?: unknown }> {
	const sanitizedProvider = Sanitizer.sanitizeValue(config.provider);
	const sanitizedModel = Sanitizer.sanitizeValue(config.model);
	const sanitizedVaultId = Sanitizer.sanitizeValue(config.vaultId);
	const sanitizedMeta = Sanitizer.sanitizeValue(config.meta || "{}");

	const { err } = await intelligenceDataCollector(
		{
			table: SHIELD360_CHAT_CONFIG_TABLE,
			values: [
				{
					provider: sanitizedProvider,
					model: sanitizedModel,
					vault_id: sanitizedVaultId,
					meta: sanitizedMeta,
				},
			],
		},
		"insert",
		databaseConfigId
	);

	if (err) {
		return { err };
	}

	return { data: "Chat configuration saved successfully" };
}
