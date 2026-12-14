import { BROWSER_KEY_PATTERN } from "@/lib/platform/browser-rum/shared";

// SHIELD: self-monitoring — Shield360 measures its own console with its own
// browser monitoring (sdk/web), so page speed is watched the way customers
// watch theirs: page loads, route changes, Web Vitals, request timing and
// errors under Telemetry → Browser.
//
// Off unless an operator sets SHIELD360_SELF_RUM_KEY to a public browser key
// (Settings → Browser keys, origin = this console's address). A self-hosted
// install therefore reports nowhere by default. The script is the Web SDK's
// script-tag bundle, built into the image at public/_shield360/web.js, so it
// loads from this origin and needs no CSP change.

export const SELF_MONITORING_SCRIPT_PATH = "/_shield360/web.js";
const DEFAULT_SERVICE = "shield360-console";
const SERVICE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/;

export type SelfMonitoringScript = {
	src: string;
	key: string;
	endpoint: string;
	service: string;
	environment?: string;
	version?: string;
	sampleRate?: string;
};

const origin = (value: string | undefined): string | null => {
	if (!value) return null;
	try {
		const url = new URL(value.trim());
		return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
	} catch {
		return null;
	}
};

const label = (value: string | undefined): string | undefined => {
	const v = value?.trim();
	return v && SERVICE_PATTERN.test(v) ? v : undefined;
};

/** The script tag's settings, or null when self-monitoring is off or misconfigured. */
export function selfMonitoringScript(env: Record<string, string | undefined> = process.env): SelfMonitoringScript | null {
	const key = env.SHIELD360_SELF_RUM_KEY?.trim();
	// Only a public browser key: anything else (a secret API key pasted by
	// mistake above all) never reaches a page.
	if (!key || !BROWSER_KEY_PATTERN.test(key)) return null;
	const endpoint = origin(env.SHIELD360_SELF_RUM_ENDPOINT) ?? origin(env.NEXTAUTH_URL);
	if (!endpoint) return null;
	const rate = Number(env.SHIELD360_SELF_RUM_SAMPLE_RATE);
	return {
		src: SELF_MONITORING_SCRIPT_PATH,
		key,
		endpoint,
		service: label(env.SHIELD360_SELF_RUM_SERVICE) ?? DEFAULT_SERVICE,
		environment: label(env.SHIELD360_SELF_RUM_ENVIRONMENT),
		version: label(env.SHIELD360_VERSION),
		sampleRate: Number.isFinite(rate) && rate >= 0 && rate <= 1 && env.SHIELD360_SELF_RUM_SAMPLE_RATE?.trim() ? String(rate) : undefined,
	};
}
