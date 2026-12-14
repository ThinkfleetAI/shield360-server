import { dataCollector } from "@/lib/platform/common";
import { resolveVaultValue } from "@/lib/platform/vault/external";
import { SHIELD360_VAULT_TABLE_NAME } from "@/lib/platform/vault/table-details";
import { decryptValue } from "@/utils/crypto";
import { AgentGatewayError } from "./identity";

/** A vault entry's current value, read for the tenant and resolved if it is a reference. */
export async function readVaultKey(tenantId: string, key: string): Promise<string> {
	const safeKey = key.replace(/\\/g, "\\\\").replace(/'/g, "\\'");
	const { data, err } = await dataCollector(
		{ query: `SELECT id, key, value FROM ${SHIELD360_VAULT_TABLE_NAME} WHERE key = '${safeKey}' ORDER BY updated_at DESC LIMIT 1` },
		"query",
		tenantId
	);
	const row = !err && Array.isArray(data) ? (data[0] as { id?: string; value?: string } | undefined) : undefined;
	if (!row?.value) throw new AgentGatewayError(`The vault has no entry called ${key}.`);
	const value = decryptValue(row.value, { logErrors: false });
	return resolveVaultValue(value, { tenantId, secretId: row.id, secretKey: key, via: "gateway" });
}
