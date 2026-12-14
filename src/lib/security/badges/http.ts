import { createHash } from "crypto";
import getMessage from "@/constants/messages";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

// SHIELD: "Secured by Shield360" badge — what the public endpoints share:
// a per-address rate limit, short public caching and ETags.

/** Requests per minute per address, for each public endpoint. */
export const PUBLIC_PER_MINUTE = { image: 600, statement: 120, keys: 300, page: 60 } as const;

export async function publicRateLimit(request: Request | { headers: Headers }, endpoint: keyof typeof PUBLIC_PER_MINUTE): Promise<Response | null> {
	const address = clientAddress(request.headers) ?? "unknown";
	const limit = await getLimiter().consume(`badges:${endpoint}:${address}`, PUBLIC_PER_MINUTE[endpoint], 60_000);
	if (limit.allowed) return null;
	return Response.json(
		{ err: getMessage().APP_BADGE_RATE_LIMITED },
		{ status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))), "Cache-Control": "no-store" } }
	);
}

/** A strong ETag over the body. */
export const etagOf = (body: string) => `"${createHash("sha256").update(body).digest("base64url").slice(0, 27)}"`;

/** Whether the request's If-None-Match already names this ETag. */
export function notModified(request: Request, etag: string): boolean {
	const header = request.headers.get("if-none-match");
	if (!header) return false;
	return header.split(",").some((tag) => tag.trim().replace(/^W\//, "") === etag || tag.trim() === "*");
}

export const CORS = { "Access-Control-Allow-Origin": "*", "Access-Control-Allow-Methods": "GET", "Access-Control-Max-Age": "600" };
