// SHIELD: client side of the newest-first list's keyset paging and its
// "Searching the last 30 days…" status (lib/platform/request/list-page.ts).

import getMessage from "@/constants/messages";

export type ListCursor = { ts: string; spanId: string };

type TimeLimitLike = { start?: unknown; end?: unknown; type?: unknown } | undefined;

/**
 * Which list a cursor belongs to: the URL and every filter except the page
 * offset. A relative range ("1M") keeps its key while its end moves forward;
 * a custom range is part of the key.
 */
export function listCursorKey(url: string, filter: object): string {
	const { offset: _offset, timeLimit, ...rest } = filter as Record<string, unknown> & {
		timeLimit?: TimeLimitLike;
	};
	const range =
		timeLimit && timeLimit.type === "CUSTOM"
			? { type: "CUSTOM", start: String(timeLimit.start), end: String(timeLimit.end) }
			: { type: timeLimit?.type ?? null };
	return `${url}::${JSON.stringify({ ...rest, range })}`;
}

function time(value: unknown): number | null {
	if (value === undefined || value === null || value === "") return null;
	const ms = (value instanceof Date ? value : new Date(String(value))).getTime();
	return Number.isFinite(ms) ? ms : null;
}

/** "the last 30 days", "the last 24 hours", or "the selected range". */
export function listRangeLabel(timeLimit: TimeLimitLike): string {
	const m = getMessage();
	const start = time(timeLimit?.start);
	const end = time(timeLimit?.end);
	if (timeLimit?.type === "CUSTOM" || start === null || end === null || end <= start) {
		return m.TELEMETRY_LIST_RANGE_SELECTED;
	}
	const hours = Math.round((end - start) / 3_600_000);
	if (hours >= 48) return m.TELEMETRY_LIST_RANGE_DAYS(Math.round(hours / 24));
	return m.TELEMETRY_LIST_RANGE_HOURS(Math.max(1, hours));
}

/** How long (ms) before a running list read shows how long it has taken. */
export const LIST_ELAPSED_AFTER_MS = 2_000;

/** SHIELD: how long a list read runs before it offers to run in the background. */
export const LIST_OFFER_BACKGROUND_AFTER_MS = 15_000;

/** SHIELD: whether a list error means the search was too large to wait for. */
export function offersBackgroundQuery(error: string | null | undefined, messages: { QUERY_RANGE_TOO_LARGE: string; QUERY_TOOK_TOO_LONG: string }): boolean {
	return !!error && (error === messages.QUERY_RANGE_TOO_LARGE || error === messages.QUERY_TOOK_TOO_LONG);
}
