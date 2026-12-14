import catalogue from "@/lib/platform/edge/rule-packs.json";
import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import advisoriesJson from "@/lib/security/rasp/advisories.json";
import defaultRules from "@/lib/security/rasp/default-rules.json";
import type { Advisory } from "@/lib/security/rasp/advisories";
import { mergeCatalog, type PatchCatalog } from "./merge";
import { isWithdrawn, type PatchFeedBody, type PatchFeedSample, type SdkPatchRule } from "./types";

// SHIELD: virtual patching — the one place the catalog of virtual patches is
// read: Edge rule packs, SDK-package advisories and SDK virtual-patch rules.
// Browser-safe and synchronous: it holds the bundled lists (always the
// fallback and the floor) merged with the last verified feed the server
// loaded (catalog.ts sets it and registers a refresher, so a read on the
// server also starts a refresh once the cache is stale). In the browser
// nothing registers, so it is the bundled catalog; client code gets the
// feed's packs from an API response (GET /api/edge/settings `packs`).

export const BUNDLED_CATALOG: PatchCatalog = {
	edgePacks: catalogue.packs.map((p) => ({ id: p.id, cve: p.cve, rules: p.rules })),
	advisories: (advisoriesJson as unknown as { advisories: Advisory[] }).advisories,
	sdkRules: (defaultRules as unknown as { rules: SdkPatchRule[] }).rules,
};

// SHIELD: virtual patching — each pack's hit samples, kept apart from the
// catalog (Edge never needs them): the patch verification run sends a
// neutralized rendition of each (lib/red-team/cve/samples.ts).
const BUNDLED_PACK_SAMPLES = new Map<string, PatchFeedSample[]>(catalogue.packs.map((p) => [p.id, p.hits as PatchFeedSample[]]));
let packSamples = BUNDLED_PACK_SAMPLES;

/** A pack's hit samples (bundled, or the active feed's for a feed pack); empty when it has none. */
export function getEdgePackSamples(id: string): PatchFeedSample[] {
	if (refresher) refresher();
	return packSamples.get(id) ?? [];
}

let current: PatchCatalog = BUNDLED_CATALOG;
let activeFeed: { version: string; publishedAt: string } | null = null;
let refresher: (() => void) | null = null;

function read(): PatchCatalog {
	if (refresher) refresher();
	return current;
}

/** Edge WAF rule packs (virtual patches) in force: bundled, then the feed's. */
export function getEdgeRulePacks(): EdgeRulePack[] {
	return read().edgePacks;
}

/** The advisories package versions are matched against. */
export function getAdvisories(): Advisory[] {
	return read().advisories;
}

/** The SDK virtual-patch rules the signed RASP config hands out. */
export function getSdkPatchRules(): SdkPatchRule[] {
	return read().sdkRules;
}

/** The feed version in force, or null when the bundled catalog is used alone. */
export function activePatchFeed(): { version: string; publishedAt: string } | null {
	return activeFeed;
}

/** Server only (catalog.ts): applies a verified feed, or null for the bundled catalog alone. */
export function setPatchFeed(feed: PatchFeedBody | null): void {
	current = mergeCatalog(BUNDLED_CATALOG, feed);
	packSamples = new Map(BUNDLED_PACK_SAMPLES);
	for (const p of feed?.edgePacks ?? []) {
		if (isWithdrawn(p)) packSamples.delete(p.id);
		else packSamples.set(p.id, Array.isArray(p.hits) ? p.hits : []);
	}
	activeFeed = feed ? { version: feed.version, publishedAt: feed.publishedAt } : null;
}

/** Server only (catalog.ts): called on every read so a stale cache refreshes in the background. */
export function registerPatchFeedRefresher(fn: (() => void) | null): void {
	refresher = fn;
}
