import { listDictionary } from "@/lib/platform/data-gateway/store";
import { NO_STORE } from "@/lib/platform/data-gateway/route-context";
import { DatasetError } from "./errors";
import { SYSTEM_ASSET_TYPES as SYSTEM_TYPES } from "./types";

// SHIELD: dataset registry — what its routes share: error mapping, and the
// choices the form offers (the environment's AI systems and dictionary
// tables). The route wrapper has already checked the permission.

export function datasetError(error: unknown): Response {
	if (error instanceof DatasetError) return Response.json({ err: error.message, ...(error.missing.length ? { missing: error.missing } : {}) }, { status: error.status, headers: NO_STORE });
	throw error;
}

/** The AI systems and dictionary tables a dataset in this environment may link to. */
export async function datasetOptions(tenantId: string): Promise<{ systems: { key: string; name: string; type: string }[]; tables: string[] }> {
	const [{ getInventory }, { readSystemRows }] = await Promise.all([import("@/lib/platform/governance/inventory"), import("@/lib/platform/governance/eu-ai-act/records")]);
	const [inventory, rows, dictionary] = await Promise.all([getInventory(tenantId).catch(() => null), readSystemRows(tenantId).catch(() => []), listDictionary(tenantId).catch(() => [])]);
	const systems = new Map<string, { key: string; name: string; type: string }>();
	for (const a of inventory?.assets ?? []) if (SYSTEM_TYPES.has(a.type) && a.status !== "retired") systems.set(a.key, { key: a.key, name: a.name, type: a.type });
	for (const r of rows) if (!systems.has(r.assetKey)) systems.set(r.assetKey, { key: r.assetKey, name: r.assetName || r.assetKey, type: "" });
	return {
		systems: Array.from(systems.values()).sort((a, b) => a.name.localeCompare(b.name)).slice(0, 500),
		tables: dictionary.map((t) => t.tableName).sort(),
	};
}
