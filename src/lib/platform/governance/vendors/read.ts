// SHIELD: third-party vendor oversight — the read functions other features
// call: the vendor list as the screens and controls read it, and the
// per-vendor and per-AI-system oversight summary exporters read (the NAIC AI
// Systems Evaluation Supplement's vendor items, an evidence package, a model
// card). Everything is the caller's environment; the standard is its
// organisation's.

import { buildVendorRows, oversightSummary, summariesForAsset, vendorEvidence, type InventoryVendor, type VendorEvidence, type VendorOversightSummary, type VendorRow } from "./assess";
import { listVendors, readInventoryVendors, standardForConfig, type SystemOption } from "./store";
import type { StandardInForce } from "./types";

export type VendorOverview = {
	standard: StandardInForce;
	rows: VendorRow[];
	/** False when the AI inventory could not be read: vendors seen in traffic and not recorded are then missing from the list. */
	inventoryRead: boolean;
	systems: SystemOption[];
};

/** Every vendor record in the environment, joined to the vendors the AI inventory saw, judged against the standard in force. */
export async function readVendorOverview(databaseConfigId: string, now = new Date(), inventory?: InventoryVendor[] | null): Promise<VendorOverview> {
	const [records, standard, read] = await Promise.all([
		listVendors(databaseConfigId),
		standardForConfig(databaseConfigId, now),
		inventory === undefined ? readInventoryVendors(databaseConfigId, now) : Promise.resolve(inventory === null ? null : { vendors: inventory, systems: [] }),
	]);
	return { standard, rows: buildVendorRows(records, read?.vendors ?? null, standard, now), inventoryRead: !!read, systems: read?.systems ?? [] };
}

/** Every vendor's oversight summary in the environment, for an exporter. */
export async function readVendorOversight(databaseConfigId: string, now = new Date()): Promise<{ standard: StandardInForce; vendors: VendorOversightSummary[] }> {
	const { standard, rows } = await readVendorOverview(databaseConfigId, now);
	return { standard, vendors: rows.map((r) => oversightSummary(r, standard)) };
}

/** One vendor's oversight summary by its inventory key ("vendor:openai"); null when the environment neither records nor saw it. */
export async function vendorOversightFor(databaseConfigId: string, vendorKey: string, now = new Date()): Promise<VendorOversightSummary | null> {
	const { vendors } = await readVendorOversight(databaseConfigId, now);
	return vendors.find((v) => v.vendorKey === vendorKey) ?? null;
}

/**
 * The vendors behind one AI system or model (its inventory key): those that
 * supply or operate it, or, for a vendor key, the vendor itself. Empty when
 * no vendor is recorded for it: an internally developed system.
 */
export async function vendorOversightForAsset(databaseConfigId: string, assetKey: string, now = new Date()): Promise<VendorOversightSummary[]> {
	const { vendors } = await readVendorOversight(databaseConfigId, now);
	return summariesForAsset(vendors, assetKey);
}

/**
 * What the controls read. `inventory` is the inventory's vendors when the
 * caller already read it (so the inventory is read once per report); null
 * when it could not be read.
 */
export async function readVendorEvidence(databaseConfigId: string, inventory: InventoryVendor[] | null, now = new Date()): Promise<VendorEvidence> {
	const { standard, rows } = await readVendorOverview(databaseConfigId, now, inventory);
	return vendorEvidence(rows, standard);
}
