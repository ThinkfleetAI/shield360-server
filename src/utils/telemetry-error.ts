// SHIELD: what a failed Telemetry read says on the page.
//
// A browser abort surfaces as a DOMException whose message is the engine's
// ("signal is aborted without reason", "The user aborted a request."), and a
// database error as ClickHouse's own text. Neither tells a person what to do,
// so both become one of a few plain sentences here, and nothing raw reaches the
// page.

import getMessage from "@/constants/messages";
import { errorMessage, isQueryLimitError } from "@/lib/platform/clickhouse/errors";

/** Thrown by `getData` when the reader cancels a request. */
export class TelemetryRequestCancelled extends Error {
	constructor() {
		super(getMessage().QUERY_CANCELLED);
		this.name = "TelemetryRequestCancelled";
	}
}

const ABORT_TEXT =
	/signal is aborted|aborted without reason|user aborted|operation was aborted|request was aborted|AbortError|The operation timed out|TimeoutError/i;
const ENGINE_TEXT =
	/DB::Exception|\bCode: \d+\.|\(([A-Z][A-Z0-9]*_){1,}[A-Z0-9]+\)\s*$|ClickHouse query execution failed|ECONNRESET|socket hang up/;

/** Whether `err` is a fetch that was aborted, by a timeout or otherwise. */
export function isAbortError(err: unknown): boolean {
	if (!err) return false;
	const name = (err as { name?: unknown }).name;
	if (name === "AbortError" || name === "TimeoutError") return true;
	return ABORT_TEXT.test(messageOf(err));
}

function messageOf(err: unknown): string {
	if (err && typeof err === "object" && !(err instanceof Error)) {
		const body = err as { message?: unknown; err?: unknown; error?: unknown };
		const inner = body.message ?? body.err ?? body.error;
		return typeof inner === "string" ? inner : "";
	}
	return errorMessage(err);
}

/**
 * The sentence to show for a failed Telemetry read. Messages the server
 * already wrote for people pass through unchanged.
 */
export function friendlyTelemetryError(err: unknown): string {
	const m = getMessage();
	if (err instanceof TelemetryRequestCancelled) return m.QUERY_CANCELLED;
	if (isAbortError(err)) return m.QUERY_TOOK_TOO_LONG;
	if (isQueryLimitError(err) || isQueryLimitError(messageOf(err))) return m.QUERY_RANGE_TOO_LARGE;
	const text = messageOf(err).replace(/^\s*Error:\s*/, "").trim();
	if (!text) return m.QUERY_FAILED;
	if (ENGINE_TEXT.test(text)) return m.QUERY_FAILED;
	return text;
}
