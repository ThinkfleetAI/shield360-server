/**
 * Cron route auth. This module is imported by Edge middleware, so it must not
 * use Node.js `crypto` or `Buffer` — `crypto.timingSafeEqual` is not
 * available there. The comparison below is its Edge-safe equivalent: it
 * touches every character of the longer string whatever the inputs, so
 * neither the content nor the length of the secret leaks through timing.
 */
export function timingSafeEqualString(a: string, b: string): boolean {
	const length = Math.max(a.length, b.length);
	let mismatch = a.length ^ b.length;
	for (let i = 0; i < length; i++) {
		mismatch |= (i < a.length ? a.charCodeAt(i) : 0) ^ (i < b.length ? b.charCodeAt(i) : 0);
	}
	return mismatch === 0;
}

/**
 * Cron routes accept `X-CRON-JOB` (or `x-cron-job`).
 * When `CRON_JOB_SECRET` is set (Docker images persist one per install),
 * require an exact match.
 *
 * SHIELD: security — when it is unset, production refuses every request
 * (fail closed). Only outside production (`next dev`) does the documented
 * `"true"` sentinel still work, so local CE development keeps running.
 */
export function isValidCronJobRequest(request: {
	headers: { get(name: string): string | null };
}): boolean {
	const cronJobToken =
		request.headers.get("X-CRON-JOB") ??
		request.headers.get("x-cron-job") ??
		"";
	const configured = process.env.CRON_JOB_SECRET;
	if (!configured) {
		if (process.env.NODE_ENV === "production") return false;
		return timingSafeEqualString(cronJobToken, "true");
	}
	if (!cronJobToken) return false;
	return timingSafeEqualString(cronJobToken, configured);
}
