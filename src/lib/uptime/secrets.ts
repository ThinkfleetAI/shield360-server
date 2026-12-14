import { decryptValue, encryptValue } from "@/utils/crypto";

// SHIELD: multi-step synthetics — a check's secrets ({ NAME: value }) are kept
// encrypted with the application key, the way alert channel secrets are
// (lib/alerts/channels/types.ts). They are decrypted only in the worker, for
// the request that needs them, and in the store to list their names.

export function encryptMonitorSecrets(secrets: Record<string, string>): string {
	return encryptValue(JSON.stringify(secrets));
}

/** The stored secrets, decrypted. Empty when there are none or they cannot be read. */
export function decryptMonitorSecrets(stored: string | null | undefined): Record<string, string> {
	if (!stored) return {};
	try {
		const parsed = JSON.parse(decryptValue(stored, { logErrors: false }));
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
		return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === "string"));
	} catch {
		return {};
	}
}
