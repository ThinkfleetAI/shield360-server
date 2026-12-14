import getMessage from "@/constants/messages";
import { readBoundedJson } from "@/lib/platform/collector/hosted-proxy";
import { MAX_FEED_DOCUMENT_BYTES } from "@/lib/security/patch-feed/document";
import { ingestPatchFeed } from "@/lib/security/patch-feed/ingest";
import { hasPatchFeedPublishSecret, patchFeedPublishSecret } from "@/lib/security/patch-feed/publish-auth";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/internal/patch-feed — the platform operator publishes a
// signed CVE protection feed (lib/security/patch-feed), so a new CVE's
// virtual patch reaches Edge and the SDKs without a release.
//
//   request   { format: "shield360-patch-feed/v1", body: {...}, signature }
//             (scripts/patch-feed/sign.mjs builds it)
//   response  200 { stored, version }       stored false: that version is already here
//             400 malformed JSON, or { err, field, reason } for the first invalid field
//             401 wrong or missing secret       403 signature does not verify
//             404 no publish secret configured  409 a newer version is in force
//             413 too large                     503 no public key: the feed is off
//
// Authenticated by SHIELD360_PATCH_FEED_PUBLISH_SECRET (constant time,
// publish-auth.ts); the document must also verify under
// SHIELD360_PATCH_FEED_PUBLIC_KEY before anything is stored. Platform-level:
// no session, organisation or environment. The signature is never logged.

export async function POST(request: Request) {
	const m = getMessage();
	const secret = patchFeedPublishSecret();
	if (!secret) return Response.json({ err: m.PATCH_FEED_NOT_FOUND }, { status: 404 });
	if (!hasPatchFeedPublishSecret(request, secret)) return Response.json({ err: m.PATCH_FEED_SECRET_REJECTED }, { status: 401 });

	const body = await readBoundedJson(request, MAX_FEED_DOCUMENT_BYTES);
	if (!body.ok) {
		return body.reason === "too-large" ? Response.json({ err: m.PATCH_FEED_TOO_LARGE }, { status: 413 }) : Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	try {
		const result = await ingestPatchFeed(body.value, "publish");
		if (result.ok) {
			if (result.stored) consoleLog(`Patch feed ${result.version} published`);
			return Response.json({ stored: result.stored, version: result.version });
		}
		switch (result.error) {
			case "disabled":
				return Response.json({ err: m.PATCH_FEED_DISABLED }, { status: 503 });
			case "signature":
				return Response.json({ err: m.PATCH_FEED_BAD_SIGNATURE }, { status: 403 });
			case "stale":
				return Response.json({ err: m.PATCH_FEED_STALE, active: result.active }, { status: 409 });
			default:
				return Response.json({ err: m.PATCH_FEED_INVALID, field: result.field, reason: result.reason }, { status: 400 });
		}
	} catch (error) {
		consoleLog(`Patch feed could not be stored: ${error instanceof Error ? error.name : "error"}`);
		return Response.json({ err: m.PATCH_FEED_FAILED }, { status: 500 });
	}
}
