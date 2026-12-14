// SHIELD: licensing — trial licences, for a self-hosted pilot.
//
// A trial is not a new kind of licence. It is a base licence (v1) that grants
// every module, ends soon, and carries `trial: true` in its payload. Releases
// that predate trials ignore the field (verify.ts reads only the keys it
// knows), so a trial licence installs on any release that accepts a base
// licence; releases that know the field label it "Trial — ends <date>".
// A new kind would have been refused by every release already installed.
//
// Pure and client-safe: the issuer form, the portal and the server share it.

const DAY_MS = 24 * 60 * 60 * 1000;

/** How long a trial runs unless the issuer picks a shorter or longer end. */
export const TRIAL_DEFAULT_DAYS = 30;
/** The longest a trial may run, from its start. Longer is a licence, not a trial. */
export const TRIAL_MAX_DAYS = 45;
/** Grace after a trial ends before administration goes read-only. */
export const TRIAL_GRACE_DAYS = 7;
/** The most grace an issuer may give a trial. */
export const TRIAL_MAX_GRACE_DAYS = 14;

/** YYYY-MM-DD, `days` after `from` (UTC). */
export function trialEndDate(from: Date = new Date(), days: number = TRIAL_DEFAULT_DAYS): string {
	return new Date(from.getTime() + days * DAY_MS).toISOString().slice(0, 10);
}

/** The last date a trial starting at `from` may end on, YYYY-MM-DD. */
export const trialLatestEndDate = (from: Date = new Date()) => trialEndDate(from, TRIAL_MAX_DAYS);

/**
 * Whether a trial from `startMs` to `endMs` is within the limit. A date-only
 * end is the end of that day, so the bound allows the whole last day.
 */
export function withinTrialLimit(startMs: number, endMs: number): boolean {
	return endMs > startMs && endMs - startMs <= (TRIAL_MAX_DAYS + 1) * DAY_MS;
}
