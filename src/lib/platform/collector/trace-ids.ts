// SHIELD: security event trace ids — the W3C trace and span ids an SDK
// attaches to a runtime protection (RASP) or AI security event, so the
// event's replay opens the request's own trace instead of guessing it by app,
// time and route. Ids only, never a value; anything that is not exactly a
// non-zero lowercase hex id is dropped (the event is kept without it).

const TRACE_ID = /^[0-9a-f]{32}$/;
const SPAN_ID = /^[0-9a-f]{16}$/;
const NOT_ZERO = /[1-9a-f]/;

/** A W3C trace id as it may be stored, or "". */
export function traceIdOf(value: unknown): string {
	const v = typeof value === "string" ? value.trim().toLowerCase() : "";
	return TRACE_ID.test(v) && NOT_ZERO.test(v) ? v : "";
}

/** A W3C span id as it may be stored, or "" (never without its trace id). */
export function spanIdOf(value: unknown, traceId: string): string {
	if (!traceId) return "";
	const v = typeof value === "string" ? value.trim().toLowerCase() : "";
	return SPAN_ID.test(v) && NOT_ZERO.test(v) ? v : "";
}

/**
 * The checked trace attributes under `prefix` (`shield360.rasp.` or
 * `shield360.ai_security.`), ready to spread into stored attributes; empty
 * when the event carries none or a malformed one.
 */
export function checkedTraceAttrs(raw: Record<string, unknown>, prefix: string): Record<string, string> {
	const traceId = traceIdOf(raw[`${prefix}trace_id`]);
	if (!traceId) return {};
	const spanId = spanIdOf(raw[`${prefix}span_id`], traceId);
	return { [`${prefix}trace_id`]: traceId, ...(spanId ? { [`${prefix}span_id`]: spanId } : {}) };
}
