import { decodeRelayToken, MAX_RELAY_TOKEN_LENGTH } from "@/lib/managed/relay/protocol";
import { opsAudit } from "@/lib/ops/audit";
import { opsConsoleEnabled } from "@/lib/ops/config";
import { boundedText, ingestRefusal } from "@/lib/ops/http";
import { receiveBatch } from "@/lib/ops/ingest";
import { opsNotFound } from "@/lib/ops/staff";
import { clientAddress } from "@/lib/ratelimit/client-ip";
import { getLimiter } from "@/lib/ratelimit/limiter";

export const dynamic = "force-dynamic";

// SHIELD: operator console — POST /api/ops/ingest { batch: "S360R1.…" }
//
// A customer relay's signed batch (lib/managed/relay/sender.ts). No session:
// the batch is signed by the customer's own key, pinned at enrolment, and
// checked with its freshness, sequence and licence (lib/ops/ingest.ts). The
// answer carries the messages waiting for that customer. Rate-limited per
// caller address and per customer before any database work. A batch refused
// for its key, signature, enrolment code, sequence or licence is audited.
//
// Operator console only (SHIELD360_OPS_CONSOLE): a 404 everywhere else.
// CSRF-exempt and session-free (constants/route.ts): it is called server to
// server, and the signature is the authentication.

const MINUTE_MS = 60_000;
const PER_ADDRESS_PER_MINUTE = 120;
const PER_CUSTOMER_PER_MINUTE = 6;
const MAX_BODY = MAX_RELAY_TOKEN_LENGTH + 1024;
const AUDITED = new Set(["bad_signature", "key_mismatch", "key_required", "enrol_invalid", "replayed", "licence", "disabled"]);

export async function POST(request: Request) {
	if (!opsConsoleEnabled()) return opsNotFound();
	const limiter = getLimiter();
	const address = clientAddress(request.headers) ?? "unknown";
	if (!(await limiter.consume(`ops:ingest:address:${address}`, PER_ADDRESS_PER_MINUTE, MINUTE_MS)).allowed) return ingestRefusal("rate_limited");

	const text = await boundedText(request, MAX_BODY);
	if (text === null) return ingestRefusal("too_large");
	let body: unknown;
	try {
		body = JSON.parse(text);
	} catch {
		return ingestRefusal("malformed");
	}
	const batch = body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>).batch : undefined;
	if (typeof batch !== "string") return ingestRefusal("malformed");

	// Limited per customer before any database work; the id is not trusted yet.
	const named = decodeRelayToken(batch)?.raw as { customerId?: unknown } | undefined;
	const customerKey = typeof named?.customerId === "string" ? named.customerId.slice(0, 64) : "unknown";
	if (!(await limiter.consume(`ops:ingest:customer:${customerKey}`, PER_CUSTOMER_PER_MINUTE, MINUTE_MS)).allowed) return ingestRefusal("rate_limited");

	let outcome: Awaited<ReturnType<typeof receiveBatch>>;
	try {
		outcome = await receiveBatch(batch);
	} catch {
		return ingestRefusal("failed");
	}
	if (!outcome.ok) {
		if (AUDITED.has(outcome.reason) && outcome.customerId) await opsAudit(null, "ops.ingest.refuse", { customerId: outcome.customerId }, { reason: outcome.reason }, "denied", request);
		return ingestRefusal(outcome.reason);
	}
	if (outcome.pinned) await opsAudit(null, "ops.customer.key_pinned", { customerId: outcome.customerId }, {}, "success", request);
	return Response.json({ data: { accepted: true, duplicate: outcome.duplicate, keyPinned: true, inbound: outcome.inbound } }, { headers: { "Cache-Control": "no-store" } });
}
