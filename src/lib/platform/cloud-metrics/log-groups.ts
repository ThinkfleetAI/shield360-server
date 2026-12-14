import { isAwsRegion } from "./catalog";

// SHIELD: Investigate an issue — the CloudWatch log groups an AWS cloud
// metrics connection lets an investigation read, live and bounded. Opt-in:
// a connection with none is never asked for logs. Each entry is a log group
// name, optionally prefixed with its region ("eu-west-1:/aws/lambda/checkout");
// without one the connection's first region is used. Pure and client-safe.

export const MAX_LOG_GROUPS = 20;
const NAME = /^[.\-_/#A-Za-z0-9]{1,512}$/;

export type LogGroupRef = { region: string | null; name: string };

/** Entries of the stored comma-separated setting. */
export function logGroupEntries(value: unknown): string[] {
	const list = Array.isArray(value) ? value : typeof value === "string" ? value.split(",") : [];
	return list.map((v) => String(v).trim()).filter(Boolean);
}

export function parseLogGroup(entry: string): LogGroupRef | null {
	const colon = entry.indexOf(":");
	const region = colon > 0 ? entry.slice(0, colon) : null;
	const name = colon > 0 ? entry.slice(colon + 1) : entry;
	if (region !== null && !isAwsRegion(region)) return null;
	return NAME.test(name) ? { region, name } : null;
}

/** An error to show, or null when every entry is a log group (or there are none). */
export function validateLogGroups(value: unknown): string | null {
	const entries = logGroupEntries(value);
	if (entries.length > MAX_LOG_GROUPS) return `Name at most ${MAX_LOG_GROUPS} log groups.`;
	if (entries.some((e) => !parseLogGroup(e))) return "Log groups are names like /aws/lambda/checkout, optionally region:name.";
	return null;
}
