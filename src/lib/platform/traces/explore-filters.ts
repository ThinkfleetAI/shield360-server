// SHIELD: traces explorer — the status and duration filters, as the traces
// list and its facets read them. Pure and browser-safe.
//
// selectedConfig.statuses: ["ok"] and/or ["error"]. Without it the list keeps
// its old default (OK and unset spans; failures are on the Exceptions tab).
// selectedConfig.durationMs: { minMs?, maxMs? }, bounds on the span's Duration.

export const TRACE_STATUSES = ["ok", "error"] as const;
export type TraceStatus = (typeof TRACE_STATUSES)[number];

export const OK_STATUS_CODES = ["STATUS_CODE_OK", "STATUS_CODE_UNSET", "Ok", "Unset"];
export const ERROR_STATUS_CODES = ["STATUS_CODE_ERROR", "Error", "ERROR"];
export const ALL_STATUS_CODES = [...OK_STATUS_CODES, ...ERROR_STATUS_CODES];

export const isTraceStatus = (v: unknown): v is TraceStatus => typeof v === "string" && (TRACE_STATUSES as readonly string[]).includes(v);

/** The StatusCode values the chosen statuses stand for, or undefined for none chosen. */
export function statusCodesFor(statuses: unknown): string[] | undefined {
	const list = Array.isArray(statuses) ? statuses.filter(isTraceStatus) : [];
	if (!list.length) return undefined;
	return [...(list.includes("ok") ? OK_STATUS_CODES : []), ...(list.includes("error") ? ERROR_STATUS_CODES : [])];
}

export type DurationRange = { minMs?: number; maxMs?: number };

/** A duration range with finite, non-negative bounds (min ≤ max), or null for none. */
export function cleanDuration(value: unknown): DurationRange | null {
	if (!value || typeof value !== "object") return null;
	const v = value as Record<string, unknown>;
	const num = (x: unknown) => {
		const n = typeof x === "number" ? x : typeof x === "string" && x.trim() !== "" ? Number(x) : NaN;
		return Number.isFinite(n) && n >= 0 ? n : undefined;
	};
	const minMs = num(v.minMs);
	const maxMs = num(v.maxMs);
	if (minMs === undefined && maxMs === undefined) return null;
	if (minMs !== undefined && maxMs !== undefined && minMs > maxMs) return { minMs: maxMs, maxMs: minMs };
	return { ...(minMs !== undefined ? { minMs } : {}), ...(maxMs !== undefined ? { maxMs } : {}) };
}

/** The ClickHouse condition for a duration range (Duration is in nanoseconds). */
export function durationSql(range: DurationRange | null): string | null {
	if (!range) return null;
	const parts: string[] = [];
	if (range.minMs !== undefined) parts.push(`Duration >= ${Math.round(range.minMs * 1_000_000)}`);
	if (range.maxMs !== undefined) parts.push(`Duration <= ${Math.round(range.maxMs * 1_000_000)}`);
	return parts.length ? parts.join(" AND ") : null;
}
