// SHIELD: upstream hard-coded its own PostHog project key here, which would
// report Shield360 usage to the upstream project. Product analytics now need
// a key of our own and stay off without one.
export const POSTHOG_API_KEY = process.env.NEXT_PUBLIC_POSTHOG_API_KEY || "";
export const POSTHOG_API_HOST =
	process.env.NEXT_PUBLIC_POSTHOG_API_HOST || "https://us.i.posthog.com";

/**
 * SHIELD: opt-in. Product analytics run only when TELEMETRY_ENABLED is
 * exactly "true" *and* a PostHog key is configured; unset, anything else, or
 * no key, and nothing is sent — so a self-hosted install sends nothing back
 * unless its operator turns it on.
 */
export function isTelemetryEnabled() {
	return (
		process.env.TELEMETRY_ENABLED === "true" &&
		(process.env.NEXT_PUBLIC_POSTHOG_API_KEY || "") !== ""
	);
}
