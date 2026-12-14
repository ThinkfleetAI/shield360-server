import { isValidTimeZone } from "@/lib/timezone";

// The weekly briefing's calendar: it is written for each week at Monday
// 08:00 in the organisation's zone (UTC when it has none), and covers the
// seven days before that moment. A week is keyed by its Monday's local date.

const DAY_MS = 86_400_000;
export const BRIEFING_HOUR = 8;

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number; weekday: number };

const WEEKDAYS: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

function partsIn(zone: string, at: Date): Parts {
	const formatted = new Intl.DateTimeFormat("en-GB", {
		timeZone: zone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
		weekday: "short",
	}).formatToParts(at);
	const get = (type: string) => formatted.find((p) => p.type === type)?.value ?? "0";
	return {
		year: Number(get("year")),
		month: Number(get("month")),
		day: Number(get("day")),
		hour: Number(get("hour")) % 24,
		minute: Number(get("minute")),
		second: Number(get("second")),
		weekday: WEEKDAYS[get("weekday")] ?? 0,
	};
}

/** The instant a local wall-clock time in the zone happens. */
export function zonedTime(zone: string, year: number, month: number, day: number, hour: number): Date {
	const wanted = Date.UTC(year, month - 1, day, hour);
	let guess = wanted;
	// Two passes settle a daylight-saving change between the guess and the answer.
	for (let i = 0; i < 2; i++) {
		const p = partsIn(zone, new Date(guess));
		const shown = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
		guess += wanted - shown;
	}
	return new Date(guess);
}

export type BriefingWeek = {
	/** The Monday's local date, yyyy-mm-dd: the week's key. */
	key: string;
	/** Monday 08:00 local: when the briefing is due, and the end of what it covers. */
	dueAt: Date;
	/** What it covers: the seven days before dueAt, and the seven before those to compare with. */
	thisWeek: { start: Date; end: Date };
	lastWeek: { start: Date; end: Date };
	zone: string;
};

const pad = (n: number) => String(n).padStart(2, "0");

/** The most recent week whose briefing has come due at `now`, in the zone (UTC when unknown or invalid). */
export function briefingWeek(now: Date, zone?: string | null): BriefingWeek {
	const tz = zone && isValidTimeZone(zone) ? zone : "UTC";
	const local = partsIn(tz, now);
	let back = local.weekday;
	if (back === 0 && local.hour < BRIEFING_HOUR) back = 7;
	const monday = new Date(Date.UTC(local.year, local.month - 1, local.day) - back * DAY_MS);
	const y = monday.getUTCFullYear();
	const m = monday.getUTCMonth() + 1;
	const d = monday.getUTCDate();
	const dueAt = zonedTime(tz, y, m, d, BRIEFING_HOUR);
	const start = new Date(dueAt.getTime() - 7 * DAY_MS);
	return {
		key: `${y}-${pad(m)}-${pad(d)}`,
		dueAt,
		thisWeek: { start, end: dueAt },
		lastWeek: { start: new Date(start.getTime() - 7 * DAY_MS), end: start },
		zone: tz,
	};
}
