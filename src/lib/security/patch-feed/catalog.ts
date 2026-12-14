import { verifiedStoredBody } from "./document";
import { registerPatchFeedRefresher, setPatchFeed } from "./effective";
import { patchFeedPublicKeys, PATCH_FEED_PUBLIC_KEY_ENV } from "./signature";
import { newestFeeds } from "./store";

// SHIELD: virtual patching — keeps the effective catalog (effective.ts) in
// step with the feed stored in Postgres. Server only.
//
// Load once, then refresh: the newest stored document that verifies under
// SHIELD360_PATCH_FEED_PUBLIC_KEY is in force, re-read at most every
// PATCH_FEED_TTL_MS. The sync getters (getEdgeRulePacks, getAdvisories,
// getSdkPatchRules) start a background refresh when the cache is stale; the
// async paths that serve Edge and SDKs `await ensurePatchFeed()` first, so a
// fresh process serves the feed from its first request. Without the key the
// feed is off (logged once) and the bundled catalog is used. A database
// error keeps whatever was in force.

export const PATCH_FEED_TTL_MS = 60 * 1000;
/** Stored documents looked at, newest first, for one that verifies. */
const CANDIDATES = 5;

let loadedAt = 0;
let inflight: Promise<void> | null = null;
/** The row in force and the key setting it verified under; a key change re-verifies. */
let activeStamp: string | null = null;
let warned = "";

function warnOnce(key: string, message: string) {
	if (warned === key) return;
	warned = key;
	console.warn(`Patch feed: ${message}`);
}

async function load(): Promise<void> {
	const keys = patchFeedPublicKeys();
	if (!Array.isArray(keys)) {
		warnOnce(keys ?? "off", keys === "invalid" ? `${PATCH_FEED_PUBLIC_KEY_ENV} is not a readable Ed25519 public key; using the bundled catalog` : `off (${PATCH_FEED_PUBLIC_KEY_ENV} unset); using the bundled catalog`);
		setPatchFeed(null);
		activeStamp = null;
		return;
	}
	warned = "";
	const keySetting = process.env[PATCH_FEED_PUBLIC_KEY_ENV] ?? "";
	let rows: Awaited<ReturnType<typeof newestFeeds>>;
	try {
		rows = await newestFeeds(CANDIDATES);
	} catch (error) {
		console.warn(`Patch feed: could not be read (${error instanceof Error ? error.name : "error"}); keeping the catalog in force`);
		return;
	}
	for (const row of rows) {
		if (activeStamp === `${row.id}|${keySetting}`) return;
		const body = verifiedStoredBody(row.document, keys);
		if (!body) continue;
		setPatchFeed(body);
		activeStamp = `${row.id}|${keySetting}`;
		return;
	}
	setPatchFeed(null);
	activeStamp = null;
}

/** Brings the effective catalog up to date when it is older than the TTL (or always with `force`). Never throws. */
export function ensurePatchFeed(options: { force?: boolean } = {}): Promise<void> {
	if (inflight) return options.force ? inflight.then(() => ensurePatchFeed(options)) : inflight;
	if (!options.force && Date.now() - loadedAt < PATCH_FEED_TTL_MS) return Promise.resolve();
	loadedAt = Date.now();
	inflight = load()
		.catch(() => undefined)
		.finally(() => {
			inflight = null;
		});
	return inflight;
}

/** Tests only: forget what was loaded. */
export function resetPatchFeedCache(): void {
	loadedAt = 0;
	inflight = null;
	activeStamp = null;
	warned = "";
	setPatchFeed(null);
}

registerPatchFeedRefresher(() => {
	void ensurePatchFeed();
});
