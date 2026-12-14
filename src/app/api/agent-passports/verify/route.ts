import getMessage from "@/constants/messages";
import { verifyPassportOnline } from "@/lib/platform/agent-authorization/passports/verify";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-passports/verify — public, no session.
//
//   { passport: "<the Shield360-Agent header's value>", audience: "api.example.com" }
//
// For a receiver that wants the issuer's live answer (a sensitive operation):
// the signature, time and audience, that the passport was issued here, and
// that its agent's token is not revoked nor its kill switch pulled. Answers
// 200 with { valid, reason? } — and, for a valid passport with act, the
// person's assurance as it stands now (never stronger than issued; weaker
// with a reason when the mandate, consent or membership behind it is gone) —
// and nothing else about the passport, its agent or its environment. Changes nothing: asking twice gives the same answer,
// so a receiver still accepts each passport once by its jti.

const MAX_BODY_BYTES = 16 * 1024;
const PER_MINUTE = 120;

export async function POST(request: Request) {
	const m = getMessage();
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
	const limit = await getLimiter().consume(`agent-passports:verify:${clientAddress(request.headers) ?? "unknown"}`, PER_MINUTE, 60_000);
	if (!limit.allowed) return Response.json({ err: m.AGENT_PASSPORT_RATE_LIMITED }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
	let body: Record<string, unknown>;
	try {
		const text = await request.text();
		if (text.length > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
		const parsed: unknown = JSON.parse(text);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("shape");
		body = parsed as Record<string, unknown>;
	} catch {
		return Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 });
	}
	const passport = typeof body.passport === "string" ? body.passport.trim() : "";
	const audience = typeof body.audience === "string" ? body.audience.trim().slice(0, 300) : "";
	if (!passport || !audience) return Response.json({ err: m.AGENT_PASSPORT_VERIFY_INVALID }, { status: 400 });
	try {
		const verdict = await verifyPassportOnline(passport, audience);
		return Response.json(verdict, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Agent passport verification failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}
