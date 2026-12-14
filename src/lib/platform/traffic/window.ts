import getMessage from "@/constants/messages";
import { isTrafficTargetKind, type TrafficTargetKind } from "./targets";

/**
 * Query-string parsing for the traffic routes. Anything malformed is refused
 * with a message rather than coerced, so a bad link fails loudly instead of
 * quietly querying the wrong window or target.
 */

export const TRAFFIC_LIMITS = {
	/** Widest window the per-agent map accepts (the 3M preset is 90 days). */
	maxWindowMs: 92 * 24 * 60 * 60 * 1000,
	defaultWindowMs: 60 * 60 * 1000,
	maxTargetLength: 512,
	/** Distinct targets read per query, before folding into "other". */
	maxTargetRows: 500,
	/** Targets drawn per kind; the rest fold into one "other" node. */
	targetsPerKind: 12,
	/** Bars in the timeline under the map. */
	timelineBuckets: 60,
	/** Recent spans listed for one edge. */
	edgeSpans: 25,
	/** Calls carried by one replay; the latest are kept. */
	replayEvents: 5000,
} as const;

// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface TrafficWindow {
	start: Date;
	end: Date;
}

export function parseTrafficWindow(
	params: URLSearchParams,
	now: Date = new Date()
): ParseResult<TrafficWindow> {
	const m = getMessage();
	const rawStart = params.get("start");
	const rawEnd = params.get("end");
	if (rawStart === null && rawEnd === null) {
		return { ok: true, value: { start: new Date(now.getTime() - TRAFFIC_LIMITS.defaultWindowMs), end: now } };
	}
	if (!rawStart || !rawEnd) return { ok: false, error: m.TRAFFIC_ERROR_INVALID_WINDOW };
	const start = new Date(rawStart);
	const end = new Date(rawEnd);
	if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime()) || start.getTime() >= end.getTime()) {
		return { ok: false, error: m.TRAFFIC_ERROR_INVALID_WINDOW };
	}
	if (end.getTime() - start.getTime() > TRAFFIC_LIMITS.maxWindowMs) {
		return { ok: false, error: m.TRAFFIC_ERROR_WINDOW_TOO_WIDE };
	}
	return { ok: true, value: { start, end } };
}

export interface TrafficEdgeInput extends TrafficWindow {
	kind: TrafficTargetKind;
	target: string;
}

export function parseTrafficEdgeInput(
	params: URLSearchParams,
	now: Date = new Date()
): ParseResult<TrafficEdgeInput> {
	const m = getMessage();
	const kind = params.get("kind");
	if (!isTrafficTargetKind(kind)) return { ok: false, error: m.TRAFFIC_ERROR_INVALID_KIND };
	const target = params.get("target")?.trim() ?? "";
	if (!target || target.length > TRAFFIC_LIMITS.maxTargetLength || CONTROL_CHARS.test(target)) {
		return { ok: false, error: m.TRAFFIC_ERROR_INVALID_TARGET };
	}
	const window = parseTrafficWindow(params, now);
	if (!window.ok) return window;
	return { ok: true, value: { kind, target, ...window.value } };
}

/** A bucket width that gives about `buckets` bars, rounded to a readable step. */
export function timelineBucketSeconds(window: TrafficWindow, buckets: number = TRAFFIC_LIMITS.timelineBuckets): number {
	const raw = (window.end.getTime() - window.start.getTime()) / 1000 / buckets;
	const steps = [1, 5, 10, 15, 30, 60, 120, 300, 600, 900, 1800, 3600, 7200, 10800, 21600, 43200, 86400];
	return steps.find((s) => s >= raw) ?? 86400;
}

/** ClickHouse literal bounds for a window. toISOString() is fixed-format, so it cannot break the literal. */
export function windowSql(window: TrafficWindow): string {
	return `Timestamp >= parseDateTimeBestEffort('${window.start.toISOString()}') AND Timestamp <= parseDateTimeBestEffort('${window.end.toISOString()}')`;
}
