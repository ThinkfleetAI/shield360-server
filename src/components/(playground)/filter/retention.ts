// SHIELD: what a time range can show on pages that read raw telemetry.
//
// The raw tables delete rows after their TTL (730 hours by default), so on a
// page that reads them a 3M range shows the last 30 days. Pages backed by
// rollups keep 3M as it is. Pure, so the picker and the notice agree and can
// be tested without rendering.

import type { TIME_RANGES } from "@/types/store/filter";

export const DAY_MS = 24 * 60 * 60 * 1000;

export const PRESET_RANGE_MS: Partial<Record<TIME_RANGES, number>> = {
	"24H": DAY_MS,
	"7D": 7 * DAY_MS,
	"1M": 30 * DAY_MS,
	"3M": 90 * DAY_MS,
};

/** Whole days of retention, for copy ("kept for 30 days"). */
export function retentionDays(retentionMs: number): number {
	return Math.max(1, Math.floor(retentionMs / DAY_MS));
}

/** Whether a preset reaches further back than the raw rows are kept. */
export function presetExceedsRetention(
	preset: TIME_RANGES,
	retentionMs?: number
): boolean {
	const presetMs = PRESET_RANGE_MS[preset];
	return retentionMs !== undefined && presetMs !== undefined && presetMs > retentionMs;
}

export type RetentionNotice = { kind: "preset" | "custom"; days: number };

/**
 * The notice a page reading raw telemetry should show for the selected range,
 * or null when the whole range is still retained.
 */
export function retentionNoticeFor(
	timeLimit: { type: TIME_RANGES; start?: Date | string; end?: Date | string },
	retentionMs: number | undefined,
	now: number = Date.now()
): RetentionNotice | null {
	if (retentionMs === undefined || !Number.isFinite(retentionMs) || retentionMs <= 0) {
		return null;
	}
	const days = retentionDays(retentionMs);
	if (timeLimit.type !== "CUSTOM") {
		return presetExceedsRetention(timeLimit.type, retentionMs)
			? { kind: "preset", days }
			: null;
	}
	const start = timeLimit.start ? new Date(timeLimit.start).getTime() : NaN;
	if (!Number.isFinite(start)) return null;
	return start < now - retentionMs ? { kind: "custom", days } : null;
}
