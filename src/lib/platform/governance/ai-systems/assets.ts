// SHIELD: NAIC AI system register — which inventory assets a change may name.
// A profile, a parent system and a vendor link are each an asset of the
// caller's own environment: a key from another environment, or made up, is
// refused.

import type { InventoryAsset, InventoryReport } from "@/lib/platform/governance/inventory/types";
import type { SystemKind } from "./types";

export type AssetRef = Pick<InventoryAsset, "key" | "type" | "name" | "vendor" | "active" | "status">;

export const refOf = (a: InventoryAsset): AssetRef => ({ key: a.key, type: a.type, name: a.name, vendor: a.vendor, active: a.active, status: a.status });

/** An asset's kind when nothing says otherwise: a model is an AI Model, anything else an AI System. */
export const defaultKind = (type: string): SystemKind => (type === "model" ? "model" : "system");

/** What a profile may link to, from the environment's inventory. */
export function linkOptions(report: Pick<InventoryReport, "assets">) {
	return {
		vendors: report.assets.filter((a) => a.type === "vendor").map(refOf),
		systems: report.assets.filter((a) => a.type === "application" || a.type === "agent" || a.type === "tool").map(refOf),
	};
}

export type LinkCheck = { parentKey?: string | null; vendorKey?: string | null };

/** The first link that is not an asset in the report, or null when every link is. */
export function badLink(report: Pick<InventoryReport, "assets">, links: LinkCheck): "parentKey" | "vendorKey" | null {
	const keys = new Set(report.assets.map((a) => a.key));
	if (links.parentKey && !keys.has(links.parentKey)) return "parentKey";
	if (links.vendorKey && !keys.has(links.vendorKey)) return "vendorKey";
	return null;
}
