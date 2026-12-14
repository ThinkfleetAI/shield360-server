import { BOT_CHECK_LIMITS } from "./types";

// SHIELD: Shield360 Bot Check — the allow list of host names. An entry is an
// exact host ("www.example.com", "localhost") or "*.example.com", which covers
// subdomains but not example.com itself. An empty list allows nothing.

const LABEL = "[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?";
const HOST = new RegExp(`^(?=.{1,${BOT_CHECK_LIMITS.hostname}}$)${LABEL}(?:\\.${LABEL})*$`);

/** A host name as compared: lower case, punycode, no port; null when it is not one. */
export function normaliseHost(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const raw = value.trim().toLowerCase();
	if (!raw || raw.length > BOT_CHECK_LIMITS.hostname || /[/:@?#\s]/.test(raw)) return null;
	try {
		const host = new URL(`https://${raw}`).hostname;
		return HOST.test(host) ? host : null;
	} catch {
		return null;
	}
}

/** An allow-list entry as stored; null when it is neither a host nor a one-level wildcard. */
export function normaliseEntry(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const raw = value.trim().toLowerCase();
	if (!raw.startsWith("*.")) return normaliseHost(raw);
	const base = normaliseHost(raw.slice(2));
	// "*.com" would allow the internet.
	return base && base.includes(".") ? `*.${base}` : null;
}

export function hostAllowed(host: string, allowed: readonly string[]): boolean {
	return allowed.some((entry) => (entry.startsWith("*.") ? host.endsWith(entry.slice(1)) && host.length > entry.length - 1 : entry === host));
}

/**
 * The host a browser vouches for: Origin, then Referer for a same-origin
 * request, which sends no Origin. Null from a page with an opaque origin (a
 * sandboxed frame sends "null", and usually no Referer) and from anything that
 * is not a browser: such a caller can only claim a host (see challenge.ts).
 */
export function requestHost(headers: Headers): string | null {
	for (const name of ["origin", "referer"]) {
		const value = headers.get(name);
		if (!value || value === "null") continue;
		try {
			return normaliseHost(new URL(value).hostname);
		} catch {
			return null;
		}
	}
	return null;
}
