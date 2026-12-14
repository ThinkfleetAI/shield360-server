import type { BudgetPeriod } from "@/lib/budgets/shared";

// Budget periods are calendar months and quarters as the organisation counts
// them: September starts at midnight on 1 September in the organisation's
// zone, not UTC's. Days are calendar days in that zone too, so "the last 28
// days" and "the days left" agree with the Costs chart read in the same zone.
//
// Pure functions of an instant and an IANA zone; the runtime's own zone
// database does the conversions, so daylight-saving changes (a 23- or 25-hour
// day) come out right.

export type Period = {
	kind: BudgetPeriod;
	/** "2026-09" for a month, "2026-Q3" for a quarter. */
	key: string;
	start: Date;
	/** The next period's start. */
	end: Date;
	/** The period's calendar days, YYYY-MM-DD. */
	days: string[];
};

const DAY_MS = 86_400_000;

const pad = (n: number) => String(n).padStart(2, "0");

type Parts = { year: number; month: number; day: number; hour: number; minute: number; second: number };

function partsIn(at: Date, zone: string): Parts {
	const values: Record<string, number> = {};
	for (const part of new Intl.DateTimeFormat("en-US", {
		timeZone: zone,
		hourCycle: "h23",
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
		hour: "2-digit",
		minute: "2-digit",
		second: "2-digit",
	}).formatToParts(at)) {
		if (part.type !== "literal") values[part.type] = Number(part.value);
	}
	return { year: values.year, month: values.month, day: values.day, hour: values.hour % 24, minute: values.minute, second: values.second };
}

/** How far the zone's wall clock is ahead of UTC at `at`, in ms. */
function offsetMs(at: Date, zone: string): number {
	const p = partsIn(at, zone);
	const wall = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
	return wall - (at.getTime() - at.getUTCMilliseconds());
}

/** The instant the zone's clock reads midnight at the start of this calendar day. */
export function zonedMidnight(year: number, month: number, day: number, zone: string): Date {
	const wall = Date.UTC(year, month - 1, day);
	let instant = wall - offsetMs(new Date(wall), zone);
	// Once more with the offset in force at the answer, for days the offset changes.
	instant = wall - offsetMs(new Date(instant), zone);
	return new Date(instant);
}

/** The calendar day it is in the zone at `at`, YYYY-MM-DD. */
export function localDay(at: Date, zone: string): string {
	const p = partsIn(at, zone);
	return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/** Calendar arithmetic on a YYYY-MM-DD day, independent of any zone. */
export function addDays(day: string, n: number): string {
	const t = Date.parse(`${day}T00:00:00Z`) + n * DAY_MS;
	return new Date(t).toISOString().slice(0, 10);
}

/** Midnight at the start of a YYYY-MM-DD day in the zone. */
export function startOfDay(day: string, zone: string): Date {
	const [y, m, d] = day.split("-").map(Number);
	return zonedMidnight(y, m, d, zone);
}

/** Saturday or Sunday. A calendar date's weekday does not depend on the zone. */
export function isWeekend(day: string): boolean {
	const weekday = new Date(`${day}T00:00:00Z`).getUTCDay();
	return weekday === 0 || weekday === 6;
}

/** Every calendar day from `first` up to but not including `stop`. */
export function daysBetween(first: string, stop: string): string[] {
	const out: string[] = [];
	for (let day = first; day < stop; day = addDays(day, 1)) out.push(day);
	return out;
}

/** The month or quarter `at` falls in, as the zone counts it. */
export function periodAt(kind: BudgetPeriod, at: Date, zone: string): Period {
	const { year, month } = partsIn(at, zone);
	const firstMonth = kind === "monthly" ? month : Math.floor((month - 1) / 3) * 3 + 1;
	const length = kind === "monthly" ? 1 : 3;
	const nextMonthIndex = firstMonth - 1 + length;
	const nextYear = year + Math.floor(nextMonthIndex / 12);
	const nextMonth = (nextMonthIndex % 12) + 1;
	const key = kind === "monthly" ? `${year}-${pad(month)}` : `${year}-Q${Math.floor((month - 1) / 3) + 1}`;
	const firstDay = `${year}-${pad(firstMonth)}-01`;
	const stopDay = `${nextYear}-${pad(nextMonth)}-01`;
	return {
		kind,
		key,
		start: zonedMidnight(year, firstMonth, 1, zone),
		end: zonedMidnight(nextYear, nextMonth, 1, zone),
		days: daysBetween(firstDay, stopDay),
	};
}

/**
 * The days still to come in the period from `now`, each with the share of it
 * left: today's is the part of the day not yet over, the rest are whole.
 */
export function remainingDays(period: Period, now: Date, zone: string): { day: string; weight: number }[] {
	if (now >= period.end) return [];
	const today = now < period.start ? period.days[0] : localDay(now, zone);
	const out: { day: string; weight: number }[] = [];
	for (const day of period.days) {
		if (day < today) continue;
		if (day === today && now > period.start) {
			const start = startOfDay(day, zone).getTime();
			const stop = startOfDay(addDays(day, 1), zone).getTime();
			const weight = Math.min(1, Math.max(0, (stop - now.getTime()) / Math.max(1, stop - start)));
			out.push({ day, weight });
		} else {
			out.push({ day, weight: 1 });
		}
	}
	return out;
}

/** The complete days before today, up to `count` of them, oldest first. */
export function historyDays(now: Date, zone: string, count: number): string[] {
	const today = localDay(now, zone);
	return daysBetween(addDays(today, -count), today);
}
