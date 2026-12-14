import { BOT_CHECK_LIMITS } from "@/lib/platform/bot-check/types";
import { limited, siteverify, unreadable, type SiteverifyAnswer, type SiteverifyInput } from "@/lib/platform/bot-check/verify";
import { addressLocked } from "@/lib/platform/bot-check/verify-limits";
import { clientAddress } from "@/lib/ratelimit/client-ip";

export const dynamic = "force-dynamic";

// SHIELD: Shield360 Bot Check — POST /api/bot-check/siteverify.
//
// Called by the site's own server, with the shape of Cloudflare's siteverify:
// JSON, form-encoded or multipart `secret`, `response`, optional `remoteip`,
// optional `agent_passport` (a passport the site received itself) and optional
// `scope` (the tenant the caller expects the token to be for). The secret is the
// credential, checked in the library, which also rate limits: per site for a
// call with a site's secret, per address for one without. See
// lib/platform/bot-check/verify-limits.ts.

const reply = ({ status, body, retryAfter }: SiteverifyAnswer) =>
	Response.json(body, { status, headers: { "Cache-Control": "no-store", ...(retryAfter ? { "Retry-After": String(retryAfter) } : {}) } });

/** The fields of a body in any accepted encoding; null when it cannot be read as one. */
async function readInput(request: Request): Promise<SiteverifyInput | null> {
	const bytes = await request.arrayBuffer();
	if (bytes.byteLength > BOT_CHECK_LIMITS.bodyBytes) return null;
	const header = request.headers.get("content-type") || "";
	const type = header.toLowerCase();
	try {
		if (type.startsWith("multipart/form-data")) {
			const form = await new Request(request.url, { method: "POST", headers: { "content-type": header }, body: bytes }).formData();
			return Object.fromEntries(form.entries());
		}
		const text = new TextDecoder().decode(bytes);
		if (type.startsWith("application/x-www-form-urlencoded")) return Object.fromEntries(new URLSearchParams(text).entries());
		const parsed: unknown = JSON.parse(text);
		return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as SiteverifyInput) : null;
	} catch {
		return null;
	}
}

export async function POST(request: Request) {
	const caller = { address: clientAddress(request.headers) };
	// A locked address is refused before its body is read.
	const locked = addressLocked(caller.address);
	if (!locked.allowed) return reply(limited(locked));
	const input = await readInput(request).catch(() => null);
	if (!input) return reply(await unreadable(caller));
	return reply(await siteverify(input, new Date(), caller));
}
