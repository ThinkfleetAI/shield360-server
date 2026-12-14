// SHIELD: All detections — the period a page address asks for.
//
// The shared filter bar writes its range to the address (tr=24H|7D|1M|3M, or
// tr=CUSTOM with ts and te as ISO 8601); the Detections pages write their own
// `window=24h|7d|30d`. A Detections list opened from such an address reads
// that period instead of its default, so a link to a custom range shows that
// range. Detections are read over at most 30 days, so a longer range keeps
// its end and looks back 30 days. Pure and client-safe.

export const DETECTION_PERIOD_KEYS = ["24h", "7d", "30d"] as const;
export type DetectionPeriodKey = (typeof DETECTION_PERIOD_KEYS)[number];
/** An exact range, as ISO 8601. */
export type DetectionRange = { start: string; end: string };

const MAX_RANGE_MS = 30 * 86_400_000;
const FILTER_RANGES: Record<string, DetectionPeriodKey> = { "24H": "24h", "7D": "7d", "1M": "30d", "3M": "30d" };

/** An exact range from two ISO 8601 times: start before end, at most 30 days (the end kept). Null when not one. */
export function detectionRangeOf(start: unknown, end: unknown): DetectionRange | null {
	if (typeof start !== "string" || typeof end !== "string" || start.length > 40 || end.length > 40) return null;
	const s = Date.parse(start);
	const e = Date.parse(end);
	if (!Number.isFinite(s) || !Number.isFinite(e) || s >= e) return null;
	return { start: new Date(Math.max(s, e - MAX_RANGE_MS)).toISOString(), end: new Date(e).toISOString() };
}

/** The period the query string `search` asks for, or null for the page's default. */
export function detectionPeriodFromQuery(search: string): DetectionPeriodKey | DetectionRange | null {
	const params = new URLSearchParams(search);
	const tr = params.get("tr");
	if (tr === "CUSTOM") return detectionRangeOf(params.get("ts"), params.get("te"));
	if (tr && tr in FILTER_RANGES) return FILTER_RANGES[tr];
	const w = params.get("window");
	return w && (DETECTION_PERIOD_KEYS as readonly string[]).includes(w) ? (w as DetectionPeriodKey) : null;
}

export const isDetectionRange = (value: unknown): value is DetectionRange =>
	typeof value === "object" && value !== null && typeof (value as DetectionRange).start === "string" && typeof (value as DetectionRange).end === "string";
