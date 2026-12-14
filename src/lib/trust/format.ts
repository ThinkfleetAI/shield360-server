// SHIELD: trust center — dates as the public page shows them. Pure.

const UNITS: [Intl.RelativeTimeFormatUnit, number][] = [
	["day", 86_400_000],
	["hour", 3_600_000],
	["minute", 60_000],
];

/** "about 1 hour ago" style: the largest whole unit, never in the future. */
export function relativeTime(iso: string, now = Date.now()): string {
	const elapsed = Math.max(0, now - new Date(iso).getTime());
	const format = new Intl.RelativeTimeFormat("en-US", { numeric: "auto" });
	for (const [unit, ms] of UNITS) {
		if (elapsed >= ms) return format.format(-Math.floor(elapsed / ms), unit);
	}
	return format.format(0, "minute");
}

/** "2026-11-17" → "Nov 17, 2026" (UTC, so the day never shifts). */
export function dayLabel(day: string): string {
	const date = new Date(`${day}T00:00:00Z`);
	if (Number.isNaN(date.getTime())) return day;
	return new Intl.DateTimeFormat("en-US", { year: "numeric", month: "short", day: "numeric", timeZone: "UTC" }).format(date);
}
