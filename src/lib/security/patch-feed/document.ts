import type { KeyObject } from "node:crypto";
import { BUNDLED_CATALOG } from "./effective";
import { verifyPatchFeedSignature } from "./signature";
import { PATCH_FEED_FORMAT, type PatchFeedBody } from "./types";
import { validateFeedBody, type FeedError } from "./validate";

// SHIELD: virtual patching — reading a feed document: its envelope, then the
// signature, then every rule in the body. Used on ingest and again whenever
// a stored document is loaded, so a key change or a stricter release never
// leaves an unverified feed in force. Pure.

/** The largest document accepted (publish body or pulled file). */
export const MAX_FEED_DOCUMENT_BYTES = 2 * 1024 * 1024;

export type DocumentCheck =
	| { ok: true; body: PatchFeedBody }
	| { ok: false; kind: "malformed"; field: string; reason: string }
	| { ok: false; kind: "signature" }
	| ({ ok: false; kind: "invalid" } & FeedError);

/** Checks a parsed document: format, signature over the body, then the body itself. */
export function checkFeedDocument(value: unknown, keys: KeyObject[]): DocumentCheck {
	if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, kind: "malformed", field: "document", reason: "not_an_object" };
	const doc = value as Record<string, unknown>;
	for (const k of Object.keys(doc)) if (k !== "format" && k !== "body" && k !== "signature") return { ok: false, kind: "malformed", field: k, reason: "unknown_field" };
	if (doc.format !== PATCH_FEED_FORMAT) return { ok: false, kind: "malformed", field: "format", reason: "unknown_value" };
	if (!doc.body || typeof doc.body !== "object" || Array.isArray(doc.body)) return { ok: false, kind: "malformed", field: "body", reason: "not_an_object" };
	if (typeof doc.signature !== "string") return { ok: false, kind: "malformed", field: "signature", reason: "not_a_string" };
	// The signature first: nothing in an unsigned body is looked at further.
	if (!verifyPatchFeedSignature({ body: doc.body as PatchFeedBody, signature: doc.signature }, keys)) return { ok: false, kind: "signature" };
	const checked = validateFeedBody(doc.body, BUNDLED_CATALOG);
	return checked.ok ? { ok: true, body: checked.body } : { ok: false, kind: "invalid", field: checked.field, reason: checked.reason };
}

/** A stored document's body when it still verifies, else null. Never throws. */
export function verifiedStoredBody(text: string, keys: KeyObject[]): PatchFeedBody | null {
	try {
		const checked = checkFeedDocument(JSON.parse(text), keys);
		return checked.ok ? checked.body : null;
	} catch {
		return null;
	}
}
