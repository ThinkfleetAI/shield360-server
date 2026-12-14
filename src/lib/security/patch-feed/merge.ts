import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import type { Advisory } from "@/lib/security/rasp/advisories";
import { isWithdrawn, type PatchFeedBody, type SdkPatchRule } from "./types";

// SHIELD: virtual patching — the effective catalog: the bundled lists merged
// with the active verified feed. Pure and browser-safe.
//
//   add        a feed id the bundled list does not have is appended, in feed order
//   supersede  a feed id the bundled list has replaces that entry in place
//   withdraw   `{ id, withdrawn: true }` takes the entry out, bundled or not
//
// Nothing else removes a bundled entry: the bundled list is the floor, and
// with no feed (or none that verifies) it is the whole catalog.

export type PatchCatalog = { edgePacks: EdgeRulePack[]; advisories: Advisory[]; sdkRules: SdkPatchRule[] };

function mergeById<T extends { id: string }>(bundled: T[], feed: (T | { id: string; withdrawn: true })[], strip: (entry: T) => T): T[] {
	if (!feed.length) return bundled;
	const byId = new Map(feed.map((entry) => [entry.id, entry]));
	const out: T[] = [];
	for (const entry of bundled) {
		const update = byId.get(entry.id);
		if (!update) out.push(entry);
		else if (!isWithdrawn(update)) out.push(strip(update as T));
	}
	const bundledIds = new Set(bundled.map((entry) => entry.id));
	for (const entry of feed) {
		if (bundledIds.has(entry.id) || isWithdrawn(entry)) continue;
		out.push(strip(entry as T));
	}
	return out;
}

/** A feed pack as the catalog holds it: no samples (those are for checking, not for Edge). */
function packOf(p: EdgeRulePack): EdgeRulePack {
	return { id: p.id, cve: p.cve, rules: p.rules, ...(p.title ? { title: p.title } : {}), ...(p.description ? { description: p.description } : {}) };
}

/** The bundled catalog, or the bundled catalog with the feed applied. Unchanged sections keep the bundled arrays. */
export function mergeCatalog(bundled: PatchCatalog, feed: PatchFeedBody | null): PatchCatalog {
	if (!feed) return bundled;
	return {
		edgePacks: mergeById(bundled.edgePacks, feed.edgePacks, packOf),
		advisories: mergeById(bundled.advisories, feed.advisories, (a) => a),
		sdkRules: mergeById(bundled.sdkRules, feed.sdkRules, (r) => r),
	};
}
