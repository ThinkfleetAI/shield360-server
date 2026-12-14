// Quiet hours: a daily span, in a time zone, when non-critical notifications
// wait. "22:00" to "07:00" spans midnight; "12:00" to "13:00" does not. An
// alert raised during quiet hours is recorded at once and sent when they end.

export type QuietHours = { start: string; end: string; timeZone: string };

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

const minutesOf = (hhmm: string) => {
	const [, h, m] = HHMM.exec(hhmm) || [];
	return Number(h) * 60 + Number(m);
};

export function isValidTimeZone(zone: unknown): zone is string {
	if (typeof zone !== "string" || !zone || zone.length > 64) return false;
	try {
		new Intl.DateTimeFormat("en-GB", { timeZone: zone });
		return true;
	} catch {
		return false;
	}
}

/** A well-formed quiet-hours value, or null for anything else (including "none"). */
export function parseQuietHours(value: unknown): QuietHours | null {
	if (!value || typeof value !== "object") return null;
	const { start, end, timeZone } = value as Record<string, unknown>;
	if (typeof start !== "string" || typeof end !== "string" || !HHMM.test(start) || !HHMM.test(end) || start === end) return null;
	return { start, end, timeZone: isValidTimeZone(timeZone) ? timeZone : "UTC" };
}

/** Minutes past midnight at `at`, in the zone. */
function localMinutes(at: Date, timeZone: string): number {
	const parts = new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
	const hour = Number(parts.find((p) => p.type === "hour")?.value || 0);
	const minute = Number(parts.find((p) => p.type === "minute")?.value || 0);
	return hour * 60 + minute;
}

export function isQuiet(quiet: QuietHours, at: Date): boolean {
	const now = localMinutes(at, quiet.timeZone);
	const start = minutesOf(quiet.start);
	const end = minutesOf(quiet.end);
	return start < end ? now >= start && now < end : now >= start || now < end;
}

/** When the quiet hours around `at` end, or null when `at` is not in them. */
export function quietUntil(quiet: QuietHours, at: Date): Date | null {
	if (!isQuiet(quiet, at)) return null;
	const now = localMinutes(at, quiet.timeZone);
	const wait = (minutesOf(quiet.end) - now + 1440) % 1440;
	const until = new Date(at.getTime() + wait * 60_000);
	until.setUTCSeconds(0, 0);
	return until;
}
