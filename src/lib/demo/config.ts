// SHIELD: the public demo account.
//
// A prospect clicks "Try the demo" and is signed in as one shared, dedicated
// user whose only membership is one organisation full of synthetic data. Both
// are named by the deployment, never by the request:
//
//   SHIELD360_DEMO_ORGANISATION_ID — the demo organisation (seeded by
//                                    scripts/demo/seed.js)
//   SHIELD360_DEMO_USER_ID         — the shared demo user, a member of that
//                                    organisation and of nothing else
//
// The demo exists only in the hosted SaaS (SHIELD360_EDITION=cloud). Anywhere
// else, or with either id unset or malformed, every function here says "no
// demo" and the rest of the feature is inert.
//
// No imports: this is read by the Edge middleware and the auth options as well
// as by route handlers.

export const DEMO_ORGANISATION_ENV = "SHIELD360_DEMO_ORGANISATION_ID";
export const DEMO_USER_ENV = "SHIELD360_DEMO_USER_ID";

type Env = Record<string, string | undefined>;

/** cuid/uuid-shaped ids and nothing that could be read as anything else. */
const ID = /^[A-Za-z0-9_-]{8,64}$/;

function configuredId(value: string | undefined): string | null {
	const id = value?.trim();
	return id && ID.test(id) ? id : null;
}

/** Whether this deployment offers the public demo. */
export function demoEnabled(env: Env = process.env): boolean {
	return (
		env.SHIELD360_EDITION === "cloud" &&
		configuredId(env[DEMO_ORGANISATION_ENV]) !== null &&
		configuredId(env[DEMO_USER_ENV]) !== null
	);
}

/** The demo organisation's id, when the demo is enabled. */
export function demoOrganisationId(env: Env = process.env): string | null {
	return demoEnabled(env) ? configuredId(env[DEMO_ORGANISATION_ENV]) : null;
}

/** The shared demo user's id, when the demo is enabled. */
export function demoUserId(env: Env = process.env): string | null {
	return demoEnabled(env) ? configuredId(env[DEMO_USER_ENV]) : null;
}

export function isDemoOrganisationId(id: unknown, env: Env = process.env): boolean {
	const demo = demoOrganisationId(env);
	return demo !== null && typeof id === "string" && id === demo;
}

export function isDemoUserId(id: unknown, env: Env = process.env): boolean {
	const demo = demoUserId(env);
	return demo !== null && typeof id === "string" && id === demo;
}

/**
 * SHIELD: the demo's colleague accounts — a few synthetic Northwind people the
 * seeder (scripts/demo/lib/colleagues.js) makes members of the demo
 * organisation, so requests, reviews and decisions name a person rather than
 * an id. They have no password and no linked sign-in method, use reserved
 * .example addresses, and are never signed in as by any provider: every
 * provider refuses an account whose id carries this prefix (app/auth.ts),
 * whether or not the demo is enabled, and they hold no seat.
 */
export const DEMO_COLLEAGUE_ID_PREFIX = "demo_colleague_";

export function isDemoColleagueId(id: unknown): boolean {
	return typeof id === "string" && id.startsWith(DEMO_COLLEAGUE_ID_PREFIX) && id.length > DEMO_COLLEAGUE_ID_PREFIX.length;
}

/** The shared demo user or one of the demo's colleague accounts: nobody's own account. */
export function isDemoAccountId(id: unknown, env: Env = process.env): boolean {
	return isDemoUserId(id, env) || isDemoColleagueId(id);
}

/** Where the banner's call to action sends somebody who wants their own account. */
export function demoSignUpUrl(env: Env = process.env): string {
	const configured = env.SHIELD360_DEMO_SIGNUP_URL?.trim();
	return configured && safeSignUpUrl(configured) ? configured : "/login";
}

/**
 * Only an absolute https URL (no credentials in it) or a same-site path with a
 * single leading slash. Never a javascript: link, and never "//host" or "/\host",
 * which browsers read as another site.
 */
function safeSignUpUrl(value: string): boolean {
	// Backslashes, whitespace and control characters have no place in either form.
	if (/[\\\s\u0000-\u001f\u007f]/.test(value)) return false;
	if (value.startsWith("/")) return !value.startsWith("//");
	// Spelled out, so it means the same to every parser ("https:host" does not).
	if (!/^https:\/\/[^/]/i.test(value)) return false;
	try {
		const url = new URL(value);
		return url.protocol === "https:" && Boolean(url.hostname) && !url.username && !url.password;
	} catch {
		return false;
	}
}
