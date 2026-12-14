import { readVaultKey } from "@/lib/platform/agent-gateway/vault";
import { decryptValue } from "@/utils/crypto";

export function parseObject(raw: unknown): Record<string, unknown> {
	if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw as Record<string, unknown>;
	if (typeof raw === "string") {
		try {
			const parsed = JSON.parse(raw);
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
		} catch {
			/* invalid */
		}
	}
	return {};
}

export function storedSecrets(secretRef: string | null | undefined): Record<string, string> {
	if (!secretRef) return {};
	try {
		return JSON.parse(decryptValue(secretRef, { logErrors: false })) as Record<string, string>;
	} catch {
		return {};
	}
}

const text = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : undefined);

/**
 * What a sync needs from a connector row: its settings, a way to read each
 * secret (from the Vault, resolved in `vaultTenant`, or as stored), and its
 * network policy.
 */
export function connectorContext(row: { settings: string; secretRef: string | null }, vaultTenant: string) {
	const settings = parseObject(row.settings);
	const stored = storedSecrets(row.secretRef);
	return {
		settings,
		text: (key: string) => text(settings[key]),
		secret: async (field: string) => {
			const vaultKey = text(settings[`${field}VaultKey`]);
			return vaultKey ? readVaultKey(vaultTenant, vaultKey) : stored[field] || "";
		},
		/** SHIELD: whether an optional secret is set, stored or named in the Vault, without reading it. */
		hasSecret: (field: string) => !!text(settings[`${field}VaultKey`]) || !!stored[field],
		network: { allowHttp: settings.allowHttp === true, allowPrivateNetwork: settings.allowPrivateNetwork === true },
	};
}
