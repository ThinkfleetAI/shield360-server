import { Cron as Croner } from "croner";
import { isValidCron } from "cron-validator";

// When a cron expression next fires.
//
// Library rather than hand-rolled: month lengths, day-of-week and day-of-month
// interacting, and daylight-saving gaps are where hand-written schedulers get
// quietly wrong, and they get wrong on the one day nobody is watching.

/** Rejects anything the old crontab would also have rejected. */
export function isValidSchedule(schedule: string): boolean {
	return isValidCron(schedule, { alias: true, seconds: false });
}

/**
 * The first time strictly after `from` that `schedule` fires.
 *
 * Evaluated in UTC so every pod agrees regardless of the container's local
 * time zone; a schedule that runs "at 02:00" runs at 02:00 UTC everywhere.
 */
export function nextRunAfter(schedule: string, from: Date): Date {
	if (!isValidSchedule(schedule)) {
		throw new Error(`Not a valid schedule: ${schedule}`);
	}
	const next = new Croner(schedule, { paused: true, timezone: "UTC" }).nextRun(from);
	if (!next) {
		throw new Error(`Schedule never fires: ${schedule}`);
	}
	return next;
}
