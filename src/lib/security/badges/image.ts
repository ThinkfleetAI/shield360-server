import getMessage from "@/constants/messages";
import { PUBLIC_MAX_AGE_SECONDS, STALE_AFTER_MS, hostOfHeader, placementOf } from "./model";
import type { PublicBadge } from "./public";
import { badgeDate, renderBadgeSvg } from "./svg";

// SHIELD: "Secured by Shield360" badge — the image a request gets.
//
// "Secured by Shield360 · verified <date>" only while the badge verifies and,
// when the owner registered sites, the request does not come from a page on
// another site. The site check reads Origin, then Referer: best effort, since
// a page can withhold both (it is then shown) and a non-browser can forge
// them. Everything else is the neutral "verification unavailable".

export type ImageResponse = { svg: string; verified: boolean; headers: Record<string, string> };

export function badgeImage(badge: PublicBadge, headers: Headers, ownBaseUrl: string, now: Date = new Date()): ImageResponse {
	const m = getMessage();
	const domains = badge.status === "verified" ? badge.domains : [];
	const placement = badge.status === "verified" ? placementOf(headers, domains, [hostOfHeader(ownBaseUrl)]) : "denied";
	const verified = badge.status === "verified" && placement !== "denied";
	const svg = renderBadgeSvg(
		verified
			? { left: m.APP_BADGE_IMAGE_LEFT, right: m.APP_BADGE_IMAGE_VERIFIED(badgeDate(new Date(badge.verifiedAt))), tone: "verified", title: m.APP_BADGE_IMAGE_TITLE(badge.app) }
			: { left: m.APP_BADGE_IMAGE_UNAVAILABLE_LEFT, right: m.APP_BADGE_IMAGE_UNAVAILABLE, tone: "neutral", title: m.APP_BADGE_IMAGE_UNAVAILABLE_TITLE }
	);
	// Never cached past the evaluation going stale.
	const left = verified ? Math.floor((Date.parse(badge.verifiedAt) + STALE_AFTER_MS - now.getTime()) / 1000) : PUBLIC_MAX_AGE_SECONDS;
	const maxAge = Math.max(0, Math.min(PUBLIC_MAX_AGE_SECONDS, left));
	return {
		svg,
		verified,
		headers: {
			"Content-Type": "image/svg+xml; charset=utf-8",
			"Cache-Control": `public, max-age=${maxAge}`,
			// The image is a document of its own when opened directly: nothing in it may run or load.
			"Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; sandbox",
			"X-Content-Type-Options": "nosniff",
			"Cross-Origin-Resource-Policy": "cross-origin",
			...(domains.length ? { Vary: "Origin, Referer" } : {}),
		},
	};
}
