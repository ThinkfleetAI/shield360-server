import getMessage from "@/constants/messages";
import { verifyProof } from "@/lib/platform/agent-authorization/mandates/verify";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";
import { consoleLog } from "@/utils/log";

export const dynamic = "force-dynamic";

// SHIELD: POST /api/agent-mandates/verify — public, no session.
//
//   { proof: "<the Shield360-Mandate header's value>", counterparty?: "shop.example.com" }
//
// For a merchant without a JOSE library, or one that wants the live state:
// the signature, the expiry and the counterparty, then whether the payment is
// still authorized and its mandate not revoked. Answers 200 with
// { valid, reason?, claims?, payment?, mandate? }. Changes nothing. A merchant
// accepts each proof once, by its jti.

const MAX_BODY_BYTES = 16 * 1024;

export async function POST(request: Request) {
	const m = getMessage();
	if (Number(request.headers.get("content-length") || 0) > MAX_BODY_BYTES) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 });
	const limit = await getLimiter().consume(`agent-mandates:verify:${clientAddress(request.headers) ?? "unknown"}`, 120, 60_000);
	if (!limit.allowed) return Response.json({ err: m.MALFORMED_INPUTS }, { status: 429, headers: { "Retry-After": String(Math.max(1, Math.ceil(limit.resetMs / 1000))) } });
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
	if (typeof body.proof !== "string" || !body.proof.trim()) return Response.json({ err: m.AGENT_MANDATE_PROOF_REQUIRED }, { status: 400 });
	const counterparty = typeof body.counterparty === "string" && body.counterparty.trim() ? body.counterparty.trim().slice(0, 253) : null;
	try {
		const data = await verifyProof(body.proof, counterparty);
		return Response.json({ data }, { headers: { "Cache-Control": "no-store" } });
	} catch (err) {
		consoleLog(`Mandate proof verification failed: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
		return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
	}
}
