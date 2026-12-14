import getMessage from "@/constants/messages";
import { OpsError } from "@/lib/ops/customers";
import type { IngestRefusal } from "@/lib/ops/ingest";
import { consoleLog } from "@/utils/log";

// SHIELD: operator console — what the /api/ops routes share.

const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** The route's [id], when it is one. */
export async function opsRouteId(context: { params?: Record<string, string> | Promise<Record<string, string>> }): Promise<string | null> {
	const params = await context?.params;
	const id = params?.id;
	return typeof id === "string" && ID.test(id) ? id : null;
}

/** The body, or null when it is larger than `max` (declared or real). */
export async function boundedText(request: Request, max: number): Promise<string | null> {
	const declared = Number(request.headers.get("content-length") || "0");
	if (Number.isFinite(declared) && declared > max) return null;
	const text = await request.text().catch(() => "");
	return text.length > max ? null : text;
}

/** A JSON object body, or the 400 to send. */
export async function opsJsonBody(request: Request, max = 64 * 1024): Promise<[Response, null] | [null, Record<string, unknown>]> {
	const m = getMessage();
	const text = await boundedText(request, max);
	if (text === null) return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 413 }), null];
	try {
		const parsed = JSON.parse(text);
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null];
		return [null, parsed as Record<string, unknown>];
	} catch {
		return [Response.json({ err: m.MALFORMED_INPUTS }, { status: 400 }), null];
	}
}

const INGEST_STATUS: Record<IngestRefusal | "too_large" | "rate_limited" | "failed", number> = {
	malformed: 400,
	unknown_customer: 404,
	disabled: 403,
	bad_signature: 401,
	key_required: 401,
	key_mismatch: 401,
	enrol_invalid: 401,
	expired: 409,
	future: 409,
	replayed: 409,
	licence: 403,
	too_large: 413,
	rate_limited: 429,
	failed: 500,
};

/** A refused batch: a short code the relay records, never detail. */
export function ingestRefusal(code: keyof typeof INGEST_STATUS): Response {
	return Response.json({ code }, { status: INGEST_STATUS[code], headers: { "Cache-Control": "no-store" } });
}

/** An OpsError as its response (with the message for its code); anything else logged and a 500. */
export function opsFailure(err: unknown, what: string): Response {
	const m = getMessage();
	if (err instanceof OpsError) return Response.json({ err: m.OPS_ERRORS[err.code] ?? m.OPERATION_FAILED, code: err.code }, { status: err.status });
	consoleLog(`${what}: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
	return Response.json({ err: m.OPERATION_FAILED }, { status: 500 });
}
