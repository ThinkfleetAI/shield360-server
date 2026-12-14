import { ensurePatchFeed } from "./catalog";
import { checkFeedDocument } from "./document";
import { activePatchFeed } from "./effective";
import { patchFeedPublicKeys } from "./signature";
import { feedVersionExists, saveFeed } from "./store";

// SHIELD: virtual patching — taking in a feed document, from the publish
// endpoint or the pull. Checked in full before anything is stored: envelope,
// Ed25519 signature, every rule. Only a document newer than the one in force
// is stored (no rollback by replaying an old signed feed); the same version
// again is a no-op. Then the catalog reloads, so Edge gets a new pack on its
// next policy fetch and SDKs a new rule on their next config fetch.

/** How far ahead of this server's clock a publishedAt may be. */
export const MAX_CLOCK_SKEW_MS = 10 * 60 * 1000;

export type IngestResult =
	| { ok: true; stored: boolean; version: string }
	| { ok: false; error: "disabled" }
	| { ok: false; error: "malformed" | "invalid"; field: string; reason: string }
	| { ok: false; error: "signature" }
	| { ok: false; error: "stale"; active: string };

export async function ingestPatchFeed(value: unknown, source: "publish" | "pull", now = new Date()): Promise<IngestResult> {
	const keys = patchFeedPublicKeys();
	if (!Array.isArray(keys)) return { ok: false, error: "disabled" };
	const checked = checkFeedDocument(value, keys);
	if (!checked.ok) {
		if (checked.kind === "signature") return { ok: false, error: "signature" };
		return { ok: false, error: checked.kind, field: checked.field, reason: checked.reason };
	}
	const body = checked.body;
	const publishedAt = new Date(body.publishedAt);
	if (publishedAt.getTime() - now.getTime() > MAX_CLOCK_SKEW_MS) return { ok: false, error: "invalid", field: "body.publishedAt", reason: "in_the_future" };
	if (await feedVersionExists(body.version)) return { ok: true, stored: false, version: body.version };
	await ensurePatchFeed({ force: true });
	const active = activePatchFeed();
	if (active && Date.parse(active.publishedAt) >= publishedAt.getTime()) return { ok: false, error: "stale", active: active.version };
	try {
		await saveFeed({ version: body.version, publishedAt, document: JSON.stringify(value), source });
	} catch (error) {
		// Another replica stored the same version first.
		if ((error as { code?: string } | null)?.code === "P2002") return { ok: true, stored: false, version: body.version };
		throw error;
	}
	await ensurePatchFeed({ force: true });
	return { ok: true, stored: true, version: body.version };
}
