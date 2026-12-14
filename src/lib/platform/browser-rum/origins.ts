import { hostAllowed, normaliseHost } from "@/lib/platform/bot-check/hostnames";
import { BROWSER_LIMITS } from "./shared";

// SHIELD: browser monitoring (RUM) — a key's origin allow-list. An entry is
// a scheme, a host and an optional port: "https://shop.example.com",
// "https://*.example.com" (subdomains, not example.com itself) or
// "http://localhost:3000". Only https is allowed, except for localhost and
// 127.0.0.1 during development. An empty list allows nothing.

type Parsed = { scheme: "http" | "https"; host: string; port: string };

const LOCAL = new Set(["localhost", "127.0.0.1"]);

function parse(value: string): Parsed | null {
	const match = /^(https?):\/\/(\*\.)?([^/:?#\s]+)(?::(\d{1,5}))?\/?$/i.exec(value.trim());
	if (!match) return null;
	const scheme = match[1].toLowerCase() as Parsed["scheme"];
	const host = normaliseHost(match[3]);
	if (!host) return null;
	const port = match[4] && Number(match[4]) > 0 && Number(match[4]) < 65536 ? String(Number(match[4])) : match[4] ? null : "";
	if (port === null) return null;
	const wildcard = Boolean(match[2]);
	if (wildcard && !host.includes(".")) return null;
	if (scheme === "http" && !LOCAL.has(host)) return null;
	return { scheme, host: wildcard ? `*.${host}` : host, port };
}

/** An allow-list entry as stored, or null when it is not one. */
export function normaliseOrigin(value: unknown): string | null {
	if (typeof value !== "string" || !value || value.length > BROWSER_LIMITS.origin) return null;
	const parsed = parse(value);
	if (!parsed) return null;
	const defaultPort = parsed.scheme === "https" ? "443" : "80";
	const port = parsed.port && parsed.port !== defaultPort ? `:${parsed.port}` : "";
	return `${parsed.scheme}://${parsed.host}${port}`;
}

/** Whether a request's Origin header is on the list. "null" and absent origins never are. */
export function originAllowed(origin: string | null, allowed: readonly string[]): boolean {
	if (!origin || origin === "null") return false;
	let url: URL;
	try {
		url = new URL(origin);
	} catch {
		return false;
	}
	if (url.origin !== origin.replace(/\/$/, "")) return false;
	const scheme = url.protocol.replace(":", "");
	const host = normaliseHost(url.hostname);
	if (!host) return false;
	const port = url.port;
	return allowed.some((entry) => {
		const parsed = parse(entry);
		if (!parsed || parsed.scheme !== scheme) return false;
		const defaultPort = parsed.scheme === "https" ? "443" : "80";
		const entryPort = parsed.port && parsed.port !== defaultPort ? parsed.port : "";
		if (entryPort !== port) return false;
		return hostAllowed(host, [parsed.host]);
	});
}
