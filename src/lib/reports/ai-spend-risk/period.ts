import { periodAt, zonedMidnight } from "@/lib/budgets/period";
import { isValidTimeZone } from "@/lib/timezone";

// SHIELD: the AI spend & risk report's periods. Two kinds:
//
//   last30   the 30 days up to now: the pilot's deliverable
//   month    a calendar month in the organisation's zone: the monthly report
//
// A month is the organisation's own (budget months follow the same zone), and
// its window ends a millisecond before the next month starts, so a read that
// takes the window's last day reads the month's last day and not the next
// month's first.

export type ReportPeriodKind = "last30" | "month";

export type ReportPeriod = {
	kind: ReportPeriodKind;
	/** "last30", or the month: "2026-10". */
	key: string;
	start: Date;
	end: Date;
	zone: string;
};

const DAY_MS = 86_400_000;
const MONTH = /^(\d{4})-(0[1-9]|1[0-2])$/;

export const LAST_DAYS = 30;

export function lastDaysPeriod(now: Date, zone = "UTC"): ReportPeriod {
	return { kind: "last30", key: "last30", start: new Date(now.getTime() - LAST_DAYS * DAY_MS), end: now, zone: safeZone(zone) };
}

/** The calendar month "YYYY-MM" in the zone, or null when the key is not a month. */
export function monthPeriod(key: string, zone = "UTC"): ReportPeriod | null {
	const match = MONTH.exec(String(key || ""));
	if (!match) return null;
	const z = safeZone(zone);
	const year = Number(match[1]);
	if (year < 2000 || year > 2100) return null;
	const month = periodAt("monthly", zonedMidnight(year, Number(match[2]), 15, z), z);
	return { kind: "month", key: month.key, start: month.start, end: new Date(month.end.getTime() - 1), zone: z };
}

/** The month before the one `at` falls in, in the zone. */
export function previousMonthKey(at: Date, zone = "UTC"): string {
	const z = safeZone(zone);
	const current = periodAt("monthly", at, z);
	return periodAt("monthly", new Date(current.start.getTime() - 1), z).key;
}

/** Hours into a new month before its predecessor's report is sent: a day for vendors' bills to arrive, then the morning. */
export const SEND_DELAY_HOURS = 30;

/**
 * The month a scheduled email is due for at `now`: the month before the one
 * `now` falls in, once the new month is SEND_DELAY_HOURS old (06:00 on the 2nd
 * in the zone); until then, the month before that, which was already sent.
 */
export function dueMonthKey(now: Date, zone = "UTC"): string {
	return previousMonthKey(new Date(now.getTime() - SEND_DELAY_HOURS * 3_600_000), zone);
}

/** Parses the download's period: `last30`, or `month` with `month=YYYY-MM`. A month not yet begun is refused. */
export function parseReportPeriod(params: URLSearchParams, zone: string, now: Date): ReportPeriod | null {
	const kind = (params.get("period") || "last30").trim();
	if (kind === "last30") return lastDaysPeriod(now, zone);
	if (kind !== "month") return null;
	const period = monthPeriod(params.get("month") || "", zone);
	if (!period || period.start.getTime() > now.getTime()) return null;
	// A month in progress is read up to now.
	if (period.end.getTime() > now.getTime()) return { ...period, end: now };
	return period;
}

export function safeZone(zone: string | null | undefined): string {
	return isValidTimeZone(zone) ? zone : "UTC";
}
