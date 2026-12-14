import { getLimiter } from "@/lib/ratelimit/limiter";
import { BOT_CHECK_LIMITS } from "./types";

// SHIELD: Shield360 Bot Check — how often siteverify answers.
//
// A call is charged to whoever it proves it is. A call with a site's secret is
// charged to that site, wherever it comes from: a platform verifying for every
// tenant from a few egress addresses must not share one address's allowance.
// A call that proves nothing (no readable body, a missing or wrong secret) is
// charged to its address.
//
// An address past that allowance is locked out for the rest of the window,
// before any secret is looked up, so guessing stays bounded. The count is
// shared by every pod; the lock is kept by each pod once it sees the shared
// count over, since the limiter can only count up and never just read. So
// after the allowance is spent, each pod looks up at most one more secret for
// that address in the window.

const MINUTE_MS = 60_000;
/** Locked addresses held by this pod, at most; only addresses over their allowance are ever here. */
const MAX_LOCKS = 10_000;

export type VerifyLimit = { allowed: true } | { allowed: false; retryAfter: number };

const ALLOWED: VerifyLimit = { allowed: true };
const retryAfter = (ms: number) => Math.max(1, Math.ceil(ms / 1000));
const who = (address: string | null) => address ?? "shared";

const locks = new Map<string, number>();

function lock(address: string, until: number, now: number): void {
	if (locks.size >= MAX_LOCKS) {
		locks.forEach((end, key) => {
			if (end <= now) locks.delete(key);
		});
		// Still full: drop the oldest. A dropped address costs one more lookup before it is locked again.
		if (locks.size >= MAX_LOCKS) locks.delete(locks.keys().next().value as string);
	}
	locks.set(address, until);
}

/** Whether this pod has locked the address out for proving nothing too often. */
export function addressLocked(address: string | null, now = Date.now()): VerifyLimit {
	const until = locks.get(who(address));
	if (until === undefined) return ALLOWED;
	if (until <= now) {
		locks.delete(who(address));
		return ALLOWED;
	}
	return { allowed: false, retryAfter: retryAfter(until - now) };
}

/** Charges a call that proved nothing to its address; past the allowance, locks the address until the window ends. */
export async function chargeUnauthenticated(address: string | null, now = Date.now()): Promise<VerifyLimit> {
	const count = await getLimiter().consume(`bot-check:verify:${who(address)}`, BOT_CHECK_LIMITS.verifyUnauthenticatedPerMinute, MINUTE_MS);
	if (count.allowed) return ALLOWED;
	lock(who(address), now + count.resetMs, now);
	return { allowed: false, retryAfter: retryAfter(count.resetMs) };
}

/** Charges an authenticated call to its site: the site's own ceiling, higher when it has high volume on. */
export async function chargeSite(site: { id: string; highVolume: boolean }): Promise<VerifyLimit> {
	const ceiling = site.highVolume ? BOT_CHECK_LIMITS.verifyHighVolumePerSitePerMinute : BOT_CHECK_LIMITS.verifyPerSitePerMinute;
	const count = await getLimiter().consume(`bot-check:verify-site:${site.id}`, ceiling, MINUTE_MS);
	return count.allowed ? ALLOWED : { allowed: false, retryAfter: retryAfter(count.resetMs) };
}

/** For tests. */
export function clearVerifyLocks(): void {
	locks.clear();
}
