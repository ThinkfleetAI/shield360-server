import type { EdgeRulePack } from "@/lib/platform/edge/waf-settings";
import type { Advisory } from "@/lib/security/rasp/advisories";

// SHIELD: virtual patching — the dynamic CVE protection feed. Browser-safe
// types only: the effective catalog (effective.ts) is read by client code too.

/** The domain prefix of every signed body, so a feed signature means nothing anywhere else. */
export const PATCH_FEED_FORMAT = "shield360-patch-feed/v1";

/** A sample request a pack must (hits) or must not (misses) match; checked with Coraza by the release tests. */
export type PatchFeedSample = { path: string; method?: string; headers?: Record<string, string>; body?: string };

/** The SDK virtual-patch rule shape (sdk/rasp/README.md "Virtual patches"). */
export type SdkPatchRule = {
	id: string;
	title: string;
	cves: string[];
	severity: string;
	example?: boolean;
	[key: string]: unknown;
};

/** An entry that takes a bundled or earlier feed entry out of the catalog. */
export type Withdrawn = { id: string; withdrawn: true };

export type FeedEdgePack = (EdgeRulePack & { hits: PatchFeedSample[]; misses: PatchFeedSample[] }) | Withdrawn;
export type FeedAdvisory = Advisory | Withdrawn;
export type FeedSdkRule = SdkPatchRule | Withdrawn;

/**
 * The signed part of a feed document. Each version is a full snapshot of
 * what the feed adds over the bundled catalog: an entry left out of a newer
 * version is gone from the catalog (unless it is bundled).
 */
export type PatchFeedBody = {
	version: string;
	publishedAt: string;
	advisories: FeedAdvisory[];
	edgePacks: FeedEdgePack[];
	sdkRules: FeedSdkRule[];
};

/** What is stored and served: the body, its signature and the format. */
export type PatchFeedDocument = { format: typeof PATCH_FEED_FORMAT; body: PatchFeedBody; signature: string };

export function isWithdrawn(entry: object): entry is Withdrawn {
	return (entry as { withdrawn?: unknown }).withdrawn === true;
}
