// SHIELD: custom AI hosts — AI sites an organisation adds to the browser
// extension's coverage: its own AI portals (ai.corp.example.com) and public
// AI sites the built-in list does not name. Each entry is a host and what
// happens when someone opens it (allow, warn, block). Prompt protection and
// file-upload checks run on every entry that is not blocked.
//
// An entry is a hostname, or a wildcard subdomain pattern (`*.corp.example.com`).
// Both cover the host and every subdomain of it, as the built-in list does and
// as Chrome's `*://*.host/*` match pattern does. An IPv4 address is accepted
// for a portal without a name, and covers that address only. Nothing else is:
// no scheme, path, port, query or user, no wildcard anywhere but the front,
// and nothing so broad that it covers a whole public suffix (`*.com`,
// `co.uk`), a shared hosting domain (`github.io`) or a site already in the
// built-in list.
//
// Pure: no database, no Node-only imports; the policy screen validates with it
// too, and the server validates again on every write.

import { AI_WEB_HOSTS,type AiToolAction, isAiToolAction } from "@/lib/platform/collector/ai-guard";

export type CustomAiHost = { host: string; action: AiToolAction };

/** More entries than this is not a list anyone keeps by hand, and each one is a content-script match. */
export const MAX_CUSTOM_AI_HOSTS = 50;
const MAX_HOST_LENGTH = 253;

/**
 * AI sites the extension already covers (its built-in list and the hosts it
 * holds permission for, extension/src/shared/hosts.json). A custom entry may
 * not name one of these or a subdomain of one, nor cover one.
 */
export const BUILT_IN_AI_HOSTS: readonly string[] = Array.from(
	new Set([
		...Object.values(AI_WEB_HOSTS).flat(),
		"platform.openai.com",
		"console.anthropic.com",
		"makersuite.google.com",
		"copilot.github.com",
		"m365.cloud.microsoft",
	])
).sort();

/**
 * Suffixes under which unrelated parties register names. An entry equal to
 * one, or a wildcard over one, would cover everyone's sites. Covers the
 * multi-label public suffixes and shared hosting domains people are most
 * likely to type; single-label suffixes (`com`, `io`) are refused by the
 * two-label rule.
 */
export const BROAD_SUFFIXES: ReadonlySet<string> = new Set([
	// Country second levels
	"co.uk", "org.uk", "ac.uk", "gov.uk", "ltd.uk", "plc.uk", "me.uk", "net.uk", "nhs.uk",
	"com.au", "net.au", "org.au", "edu.au", "gov.au",
	"co.nz", "org.nz", "govt.nz",
	"co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
	"co.kr", "or.kr", "go.kr",
	"com.br", "net.br", "org.br", "gov.br",
	"co.in", "net.in", "org.in", "gov.in", "ac.in",
	"com.cn", "net.cn", "org.cn", "gov.cn",
	"com.hk", "com.sg", "com.tw", "com.mx", "com.ar", "com.tr", "com.my", "com.ph", "com.pk", "com.sa", "com.eg", "com.ng",
	"co.za", "org.za", "gov.za", "co.il", "org.il", "co.id", "or.id", "co.th", "in.th",
	"gc.ca", "gov.ca", "europa.eu",
	// Shared hosting, cloud and tunnel domains
	"github.io", "gitlab.io", "pages.dev", "workers.dev", "netlify.app", "vercel.app", "web.app", "firebaseapp.com",
	"herokuapp.com", "appspot.com", "azurewebsites.net", "cloudapp.net", "cloudfront.net", "amazonaws.com",
	"s3.amazonaws.com", "elasticbeanstalk.com", "blogspot.com", "wordpress.com", "glitch.me", "repl.co", "replit.app",
	"onrender.com", "fly.dev", "railway.app", "ngrok.io", "ngrok-free.app", "trycloudflare.com", "loca.lt",
	"hf.space", "streamlit.app", "gradio.live", "azurestaticapps.net", "azureedge.net", "googleusercontent.com",
	"sharepoint.com", "my.salesforce.com", "force.com", "notion.site", "webflow.io", "framer.app",
]);

export type CustomHostReason =
	| "empty"
	| "too_long"
	| "scheme"
	| "path"
	| "port"
	| "wildcard"
	| "characters"
	| "single_label"
	| "too_broad"
	| "built_in"
	| "duplicate";

export type CustomHostsError =
	| { error: "not_list" }
	| { error: "too_many" }
	| { error: "invalid_entry"; index: number }
	| { error: "invalid_action"; index: number; host: string }
	| { error: "invalid_host"; index: number; host: string; reason: CustomHostReason };

const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const LABEL = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/** An IPv4 address with every part 0–255. */
function isIpv4(host: string): boolean {
	const m = IPV4.exec(host);
	return !!m && m.slice(1).every((part) => Number(part) <= 255 && String(Number(part)) === part);
}

/** A name in ASCII (punycode for an internationalised one), or null when it cannot be. */
function toAscii(name: string): string | null {
	if (/^[\x21-\x7e]*$/.test(name)) return name;
	try {
		// The WHATWG URL parser applies IDNA, here and in the browser alike.
		return new URL(`http://${name}/`).hostname || null;
	} catch {
		return null;
	}
}

/** Whether `host` is `base` or a subdomain of it. */
export function isWithin(host: string, base: string): boolean {
	return host === base || host.endsWith(`.${base}`);
}

/**
 * One entry, normalised: lower-case, no trailing dot, punycode, and a
 * wildcard written as `*.base`. The reason it is refused otherwise.
 */
export function normaliseCustomHost(input: unknown): { ok: true; host: string } | { ok: false; reason: CustomHostReason } {
	if (typeof input !== "string") return { ok: false, reason: "empty" };
	let value = input.trim().toLowerCase();
	if (!value) return { ok: false, reason: "empty" };
	if (value.length > MAX_HOST_LENGTH + 2) return { ok: false, reason: "too_long" };
	if (/^[a-z][a-z0-9+.-]*:\/\//.test(value) || value.includes("://")) return { ok: false, reason: "scheme" };
	if (/[/?#\\]/.test(value)) return { ok: false, reason: "path" };
	if (value.includes("@")) return { ok: false, reason: "characters" };
	if (value.includes(":")) return { ok: false, reason: "port" };
	if (/\s/.test(value)) return { ok: false, reason: "characters" };
	value = value.replace(/\.$/, "");

	const wildcard = value.startsWith("*.");
	const rest = wildcard ? value.slice(2) : value;
	if (rest.includes("*")) return { ok: false, reason: "wildcard" };

	if (isIpv4(rest)) {
		// An address names one machine; a wildcard over it means nothing.
		return wildcard ? { ok: false, reason: "wildcard" } : { ok: true, host: rest };
	}

	const base = toAscii(rest);
	if (!base) return { ok: false, reason: "characters" };
	if (base.length > MAX_HOST_LENGTH) return { ok: false, reason: "too_long" };
	const labels = base.split(".");
	if (!labels.every((label) => LABEL.test(label))) return { ok: false, reason: "characters" };
	if (labels.length < 2) return { ok: false, reason: "single_label" };
	// A numeric top-level label is an address typed wrong, not a name.
	if (/^\d+$/.test(labels[labels.length - 1])) return { ok: false, reason: "characters" };
	// Equal to a public suffix or shared hosting domain: everyone's sites.
	// (`example.co.uk` is fine; `co.uk` and `*.co.uk` are not.)
	if (BROAD_SUFFIXES.has(base)) return { ok: false, reason: "too_broad" };
	// Already covered by its own adapter and rules, or covering one of them.
	if (BUILT_IN_AI_HOSTS.some((builtIn) => isWithin(base, builtIn) || isWithin(builtIn, base))) {
		return { ok: false, reason: "built_in" };
	}
	return { ok: true, host: wildcard ? `*.${base}` : base };
}

/** The host an entry covers, without its wildcard: `*.corp.example.com` → `corp.example.com`. */
export function baseOfCustomHost(host: string): string {
	return host.startsWith("*.") ? host.slice(2) : host;
}

const isPlainObject = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

/**
 * A list of entries from a request. Every entry must be `{ host, action }`
 * with a valid host and action; two entries for the same host are refused.
 */
export function parseCustomAiHosts(input: unknown): { ok: true; hosts: CustomAiHost[] } | ({ ok: false } & CustomHostsError) {
	if (!Array.isArray(input)) return { ok: false, error: "not_list" };
	if (input.length > MAX_CUSTOM_AI_HOSTS) return { ok: false, error: "too_many" };
	const out: CustomAiHost[] = [];
	const seen = new Set<string>();
	for (let index = 0; index < input.length; index++) {
		const entry = input[index];
		if (!isPlainObject(entry) || Object.keys(entry).some((k) => k !== "host" && k !== "action")) return { ok: false, error: "invalid_entry", index };
		const host = typeof entry.host === "string" ? entry.host.trim().slice(0, 300) : "";
		const parsed = normaliseCustomHost(entry.host);
		if (!parsed.ok) return { ok: false, error: "invalid_host", index, host, reason: parsed.reason };
		if (!isAiToolAction(entry.action)) return { ok: false, error: "invalid_action", index, host: parsed.host };
		const base = baseOfCustomHost(parsed.host);
		if (seen.has(base)) return { ok: false, error: "invalid_host", index, host: parsed.host, reason: "duplicate" };
		seen.add(base);
		out.push({ host: parsed.host, action: entry.action });
	}
	return { ok: true, hosts: out };
}

/**
 * Entries as stored. Never refuses: an entry that no longer validates (the
 * built-in list grew to include it, say) is dropped, and an unknown action
 * reads as block, as every other stored setting does.
 */
export function storedCustomAiHosts(value: unknown): CustomAiHost[] {
	if (!Array.isArray(value)) return [];
	const out: CustomAiHost[] = [];
	const seen = new Set<string>();
	for (const entry of value.slice(0, MAX_CUSTOM_AI_HOSTS)) {
		if (!isPlainObject(entry)) continue;
		const parsed = normaliseCustomHost(entry.host);
		if (!parsed.ok) continue;
		const base = baseOfCustomHost(parsed.host);
		if (seen.has(base)) continue;
		seen.add(base);
		out.push({ host: parsed.host, action: isAiToolAction(entry.action) ? entry.action : "block" });
	}
	return out;
}

/** FNV-1a, 32 bits: a short, stable id that needs no Node or WebCrypto. */
function fnv1a(text: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < text.length; i++) {
		hash ^= text.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, "0");
}

/** The vendor id a custom host goes by in the device policy's `aiHosts` and `aiTools`. */
export function customVendorId(host: string): string {
	return `custom-${fnv1a(baseOfCustomHost(host))}`;
}

/**
 * What the device policy carries for the browser extension:
 *
 * - `aiHosts`: the built-in hosts, plus one vendor per custom host, so the
 *   extension's site rules cover it like any other AI tool;
 * - `aiTools`: the policy's tool actions, plus each custom host's own;
 * - `customAiHosts`: the custom hosts prompt protection and upload checks run
 *   on (every entry not blocked), as base hosts.
 */
export function deviceAiHosts(
	builtIn: Readonly<Record<string, readonly string[]>>,
	aiTools: Readonly<Record<string, AiToolAction>>,
	custom: readonly CustomAiHost[]
): { aiHosts: Record<string, string[]>; aiTools: Record<string, AiToolAction>; customAiHosts: string[] } {
	const aiHosts: Record<string, string[]> = Object.fromEntries(Object.entries(builtIn).map(([vendor, hosts]) => [vendor, [...hosts]]));
	const tools: Record<string, AiToolAction> = { ...aiTools };
	const protectedHosts: string[] = [];
	for (const entry of custom) {
		const base = baseOfCustomHost(entry.host);
		const vendor = customVendorId(entry.host);
		aiHosts[vendor] = [...(aiHosts[vendor] ?? []), base].sort();
		// One vendor per host; a hash collision takes the stricter action.
		const strictness = { allow: 0, warn: 1, block: 2 } as const;
		tools[vendor] = tools[vendor] && strictness[tools[vendor]] > strictness[entry.action] ? tools[vendor] : entry.action;
		if (entry.action !== "block") protectedHosts.push(base);
	}
	return { aiHosts, aiTools: tools, customAiHosts: Array.from(new Set(protectedHosts)).sort() };
}
