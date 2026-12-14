import { createHash, timingSafeEqual } from "node:crypto";

// SHIELD: virtual patching — who may POST /api/internal/patch-feed: the
// platform operator's publisher, with SHIELD360_PATCH_FEED_PUBLISH_SECRET in
// the x-shield360-patch-feed-secret header, compared in constant time (both
// sides hashed first). Unset or shorter than 32 characters: the route is
// closed (404). The secret only lets a caller hand in a document; what is
// stored must still carry a valid Ed25519 signature.

export const PATCH_FEED_PUBLISH_SECRET_ENV = "SHIELD360_PATCH_FEED_PUBLISH_SECRET";
export const PATCH_FEED_SECRET_HEADER = "x-shield360-patch-feed-secret";
export const MIN_PUBLISH_SECRET_LENGTH = 32;

type Env = Record<string, string | undefined>;

export function patchFeedPublishSecret(env: Env = process.env): string | null {
	const secret = (env[PATCH_FEED_PUBLISH_SECRET_ENV] || "").trim();
	return secret.length >= MIN_PUBLISH_SECRET_LENGTH ? secret : null;
}

const digest = (value: string) => createHash("sha256").update(value).digest();

/** Constant-time check of the publish secret header; false when none is configured. */
export function hasPatchFeedPublishSecret(request: { headers: { get(name: string): string | null } }, secret: string): boolean {
	const provided = request.headers.get(PATCH_FEED_SECRET_HEADER) ?? "";
	if (!provided) return false;
	return timingSafeEqual(digest(provided), digest(secret));
}
