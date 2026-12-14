// SHIELD: AI system impact assessments — which assets need one, and whether
// each has a current one. Pure, so the controls check, the list and the demo
// seeder's tests all count the same way.
//
// In scope: an AI system the organisation runs — an application or an agent —
// and any AI tool rated high risk, while it is in use (seen in the inventory's
// lookback) and neither rejected nor retired. A model, a vendor or an API key
// is a component of a system, assessed with it. Any other asset can still be
// assessed; it just does not count towards the checks.

import type { InventoryAsset } from "@/lib/platform/governance/inventory/types";
import { isOverdue, type AssessmentStatus } from "./types";

export const SYSTEM_TYPES = ["application", "agent"] as const;

export function inScope(asset: Pick<InventoryAsset, "type" | "active" | "status" | "record"> & Partial<Pick<InventoryAsset, "aiSystem">>): boolean {
	if (!asset.active || asset.status === "rejected" || asset.status === "retired") return false;
	if ((SYSTEM_TYPES as readonly string[]).includes(asset.type)) return true;
	// SHIELD: NAIC AI system register — a tool or model tiered high, and a
	// stand-alone model with a direct consumer or material financial impact
	// (the Supplement examines such a model on its own).
	const system = asset.aiSystem;
	if (system && (asset.type === "tool" || asset.type === "model")) {
		if (system.effectiveRisk === "high") return true;
		if (asset.type === "model" && system.kind === "model" && !system.parentKey && (system.directConsumerImpact || system.materialFinancialImpact)) return true;
	}
	return asset.type === "tool" && asset.record?.riskRating === "high";
}

type ScopeAsset = Pick<InventoryAsset, "key" | "type" | "active" | "status" | "record" | "attributes"> & Partial<Pick<InventoryAsset, "aiSystem">>;

/**
 * The traced asset a gateway agent identity is linked to, when that asset is
 * itself in scope: the identity and its traces are one AI system, assessed
 * under the traced asset's key, so it is neither listed nor counted twice.
 */
export function linkedSystem(asset: Pick<InventoryAsset, "key" | "attributes">, scoped: ReadonlySet<string>): string | null {
	if (!asset.key.startsWith("gateway:")) return null;
	const linked = asset.attributes?.linked?.find(Boolean);
	return linked && linked !== asset.key && scoped.has(linked) ? linked : null;
}

/** The in-scope assets, each AI system once (see linkedSystem). */
export function scopeAssets<T extends ScopeAsset>(assets: T[]): T[] {
	const scoped = assets.filter(inScope);
	const keys = new Set(scoped.map((a) => a.key));
	return scoped.filter((a) => !linkedSystem(a, keys));
}

/** The fields of a stored assessment the coverage needs. */
export type CoverageRow = { assetKey: string; status: AssessmentStatus; nextReviewDate: string | null };

export type AssetCoverage = "assessed" | "overdue" | "missing";

/** Whether one asset has a current approved assessment, one past its review date, or none. */
export function assetCoverage(rows: CoverageRow[], now: Date): AssetCoverage {
	const approved = rows.filter((r) => r.status === "approved");
	if (!approved.length) return "missing";
	return approved.some((r) => !isOverdue(r.status, r.nextReviewDate, now)) ? "assessed" : "overdue";
}

export type Coverage = {
	inScope: number;
	assessed: number;
	overdue: number;
	missing: number;
	/** In scope with a version in review. */
	inReview: number;
	/** Keys of in-scope assets without a current approved assessment, worst first (overdue, then missing). */
	uncovered: string[];
};

/** Every in-scope asset against the environment's assessments. */
export function coverage(scopeKeys: string[], rows: CoverageRow[], now: Date): Coverage {
	const byAsset = new Map<string, CoverageRow[]>();
	for (const r of rows) {
		const list = byAsset.get(r.assetKey) ?? [];
		list.push(r);
		byAsset.set(r.assetKey, list);
	}
	const out: Coverage = { inScope: 0, assessed: 0, overdue: 0, missing: 0, inReview: 0, uncovered: [] };
	const overdue: string[] = [];
	const missing: string[] = [];
	for (const key of Array.from(new Set(scopeKeys))) {
		out.inScope += 1;
		const mine = byAsset.get(key) ?? [];
		if (mine.some((r) => r.status === "in_review")) out.inReview += 1;
		const state = assetCoverage(mine, now);
		out[state] += 1;
		if (state === "overdue") overdue.push(key);
		if (state === "missing") missing.push(key);
	}
	out.uncovered = [...overdue.sort(), ...missing.sort()];
	return out;
}
