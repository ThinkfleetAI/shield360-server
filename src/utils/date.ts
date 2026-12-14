import { localTimeZone } from "@/lib/timezone";

// The zone times are shown in. Set from the signed-in user (see store/user.ts);
// until then, the browser's own.
let displayTimeZone: string | undefined;

export function setDisplayTimeZone(zone: string | undefined) {
	displayTimeZone = zone;
}

export function getDisplayTimeZone(): string {
	return displayTimeZone || localTimeZone();
}

/**
 * A date and time in the display zone, in the reader's locale. A caller that
 * names its own zone keeps it: a calendar day stored at UTC midnight is shown
 * with `timeZone: "UTC"` so it is the same day everywhere (formatDay).
 */
export function formatDateTime(
	value: Date | string | number | null | undefined,
	options: Intl.DateTimeFormatOptions = { dateStyle: "medium", timeStyle: "short" },
	fallback = "-"
): string {
	if (value === null || value === undefined || value === "") return fallback;
	const date =
		value instanceof Date
			? value
			: typeof value === "number"
				? new Date(value)
				: parseDateString(value);
	if (!date || Number.isNaN(date.getTime())) return fallback;
	// SHIELD: the display zone is the default, not an override. Set after the
	// caller's options, it replaced their timeZone: "UTC", and every date-only
	// value (a due date, a review date, a period) read a day early west of UTC.
	return date.toLocaleString(undefined, { timeZone: getDisplayTimeZone(), ...options });
}

/**
 * A calendar day — "YYYY-MM-DD", or a timestamp at UTC midnight that stands
 * for one — as the reader's locale writes it, the same day in every zone.
 */
export function formatDay(value: Date | string | null | undefined, fallback = ""): string {
	if (value === null || value === undefined || value === "") return fallback;
	const iso = value instanceof Date ? (Number.isNaN(value.getTime()) ? "" : value.toISOString()) : String(value);
	const day = iso.slice(0, 10);
	if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return fallback;
	return formatDateTime(`${day}T00:00:00.000Z`, { dateStyle: "medium", timeZone: "UTC" }, fallback);
}

export function parseDateString(dateString: string) {
	if (!dateString) return null;

	const hasTimeComponent =
		dateString.includes("T") || dateString.includes(" ");
	const normalizedDate = dateString.includes("T")
		? dateString
		: dateString.replace(" ", "T");

	// A bare calendar date (e.g. "2020-01-01") carries no timezone, so parse it
	// at local midnight to preserve the calendar day. Full timestamps are treated
	// as UTC unless they already carry an explicit offset.
	const timestamp = !hasTimeComponent
		? `${normalizedDate}T00:00:00`
		: /(?:Z|[+-]\d{2}:\d{2})$/.test(normalizedDate)
			? normalizedDate
			: `${normalizedDate}Z`;

	const date = new Date(timestamp);
	return Number.isNaN(date.getTime()) ? null : date;
}

export function formatBrowserDateTime(
	dateString?: string | null,
	fallback = "-"
) {
	const date = dateString ? parseDateString(dateString) : null;
	return date ? date.toLocaleString(undefined, { timeZone: getDisplayTimeZone() }) : fallback;
}

const DATE_PART_KEYS = new Set([
	"year",
	"month",
	"day",
	"hour",
	"hours",
	"minute",
	"minutes",
	"second",
	"seconds",
	"millisecond",
	"milliseconds",
	"ms",
	"quarter",
	"isweekend",
	"weekend",
	"dayofweek",
	"weekday",
	"dayofyear",
	"weekofyear",
	"week",
	"timezone",
	"tz",
	"utc",
	"timestamp",
	"datetime",
	"date",
	"ampm",
	"meridiem",
	"offset",
]);

function normalizeDatePartKey(key: string): string {
	return key.toLowerCase().replace(/[\s_-]/g, "");
}

function datePartNumber(
	parts: Record<string, unknown>,
	...keys: string[]
): number | undefined {
	for (const key of keys) {
		const value = parts[key];
		if (typeof value === "number" && Number.isFinite(value)) return value;
		if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
			return Number(value);
		}
	}
	return undefined;
}

function isPlainDatePartsObject(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

export function formatDatePartsValue(value: unknown): string | null {
	if (!isPlainDatePartsObject(value)) return null;
	const parts: Record<string, unknown> = {};
	for (const [key, entry] of Object.entries(value)) {
		if (entry === null || entry === undefined || entry === "") continue;
		parts[normalizeDatePartKey(key)] = entry;
	}
	if (!("year" in parts) || !("month" in parts) || !("day" in parts)) return null;
	if (!Object.keys(parts).every((key) => DATE_PART_KEYS.has(key))) return null;
	const year = datePartNumber(parts, "year");
	const month = datePartNumber(parts, "month");
	const day = datePartNumber(parts, "day");
	if (!year || !month || !day) return null;
	const hour = datePartNumber(parts, "hour", "hours") ?? 0;
	const minute = datePartNumber(parts, "minute", "minutes") ?? 0;
	const second = datePartNumber(parts, "second", "seconds") ?? 0;
	const date = new Date(year, month - 1, day, hour, minute, second);
	if (Number.isNaN(date.getTime())) return null;
	return date.toLocaleString();
}

export function formatDate(dateString: string, options?: { time?: boolean }) {
	const date = parseDateString(dateString);
	if (!date) return "-";

	return date.toLocaleDateString(undefined, {
		year: "numeric",
		month: "short",
		day: "numeric",
		...(options?.time && {
			hour: "2-digit",
			minute: "2-digit",
			second: "2-digit",
		}),
	});
}