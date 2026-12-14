// SHIELD: the ranges Costs → Cloud offers. Kept apart from cloud-read.ts,
// which reads the database and is server-only, so the browser can import it.

/** The ranges Costs → Cloud offers; the chart and the breakdowns follow the one picked. */
export const CLOUD_RANGES = [30, 90, 180, 365] as const;
export const DEFAULT_CLOUD_RANGE = 90;

/** A range from a request body, or the default. */
export function cloudRangeOf(value: unknown): number {
	const n = Number(value);
	return (CLOUD_RANGES as readonly number[]).includes(n) ? n : DEFAULT_CLOUD_RANGE;
}

/** The range as a window: `rangeDays` complete days and today, in UTC. */
export function cloudRangeWindow(rangeDays: number, now = new Date()): { start: Date; end: Date } {
	const today = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
	return { start: new Date(today.getTime() - rangeDays * 86_400_000), end: today };
}
