import { createHash } from "crypto";
import { brandNamedIn, isBrandDomain, registrableDomain } from "./domains";
import { fetchPublic, LinkFetchError, type FetchOptions, type FetchFailure } from "./fetcher";

// SHIELD: email safety — the lookups a link may get beyond its address:
//
//   domain age   RDAP (the registries' public lookup) for the registrable
//                domain only, through the hardened fetcher, cached a day.
//   expansion    opt-in per organization: follow the redirect chain from
//                Shield360's servers and read only the landing page's title,
//                form actions, whether it asks for a password, and its icon's
//                host. Never runs script. Cached six hours, per environment.
//
// Both caches live in memory (per server process) and hold no email content:
// a domain's age, or for a stripped address its final host and page facts,
// keyed by a hash.

type Entry<T> = { value: T; expires: number };

export class TtlCache<T> {
	private map = new Map<string, Entry<T>>();
	constructor(private readonly max = 5_000) {}
	get(key: string, now = Date.now()): T | undefined {
		const hit = this.map.get(key);
		if (!hit) return undefined;
		if (hit.expires <= now) {
			this.map.delete(key);
			return undefined;
		}
		return hit.value;
	}
	set(key: string, value: T, ttlMs: number, now = Date.now()) {
		if (this.map.size >= this.max) {
			const first = this.map.keys().next().value;
			if (first !== undefined) this.map.delete(first);
		}
		this.map.set(key, { value, expires: now + ttlMs });
	}
	clear() {
		this.map.clear();
	}
}

const hash = (value: string) => createHash("sha256").update(value).digest("hex");

// ---------------------------------------------------------------- domain age

export type DomainAge = { ageDays: number | null; failure?: FetchFailure | "no_date" };

const ageCache = new TtlCache<DomainAge>();
const DAY = 86_400_000;

/** Registration date from an RDAP domain answer. */
export function registrationDate(body: unknown): Date | null {
	const events = (body as { events?: { eventAction?: string; eventDate?: string }[] })?.events;
	if (!Array.isArray(events)) return null;
	const reg = events.find((e) => e?.eventAction === "registration");
	const d = reg?.eventDate ? new Date(reg.eventDate) : null;
	return d && !Number.isNaN(d.getTime()) ? d : null;
}

/** How many days ago a domain was registered. Only the registrable domain is sent. */
export async function domainAge(domain: string, options: FetchOptions = {}, now = new Date()): Promise<DomainAge> {
	const d = registrableDomain(domain);
	if (!d || !/^[a-z0-9.-]+$/.test(d)) return { ageDays: null, failure: "bad_url" };
	const key = hash(d);
	const cached = ageCache.get(key, now.getTime());
	if (cached) return cached;
	let result: DomainAge;
	try {
		const page = await fetchPublic(`https://rdap.org/domain/${d}`, { ...options, accept: "application/rdap+json, application/json" });
		let parsed: unknown = null;
		try {
			parsed = JSON.parse(page.body);
		} catch {
			parsed = null;
		}
		const registered = page.status === 200 ? registrationDate(parsed) : null;
		result = registered ? { ageDays: Math.max(0, Math.floor((now.getTime() - registered.getTime()) / DAY)) } : { ageDays: null, failure: "no_date" };
	} catch (err) {
		result = { ageDays: null, failure: err instanceof LinkFetchError ? err.failure : "unreachable" };
	}
	ageCache.set(key, result, result.ageDays === null ? 60 * 60_000 : DAY, now.getTime());
	return result;
}

// ---------------------------------------------------------------- expansion

export type LandingPage = {
	finalHost: string;
	hops: number;
	title: string;
	formHosts: string[];
	asksPassword: boolean;
	iconHost: string | null;
	/** The brand the page claims to be, when its title names one it is not hosted by. */
	impersonates: string | null;
};

export type Expansion = { page: LandingPage | null; failure?: FetchFailure };

const expansionCache = new TtlCache<Expansion>();

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(2).find((v) => v !== undefined) ?? null;

function hostOf(value: string | null, base: URL): string | null {
	if (value === null) return null;
	try {
		const u = new URL(value.trim() || base.toString(), base);
		return u.protocol === "http:" || u.protocol === "https:" ? u.hostname.toLowerCase() : null;
	} catch {
		return null;
	}
}

/** What a landing page shows, read as text: never parsed by a browser, never run. */
export function readLandingPage(html: string, finalUrl: URL, hops: number): LandingPage {
	const head = html.slice(0, 200_000);
	const title = (head.match(/<title[^>]*>([\s\S]{0,300}?)<\/title>/i)?.[1] || "").replace(/\s+/g, " ").replace(/<[^>]+>/g, "").trim().slice(0, 120);
	const forms = Array.from(head.matchAll(/<form\b[^>]*>/gi)).map((m) => hostOf(attr(m[0], "action") ?? "", finalUrl)).filter((h): h is string => !!h);
	const asksPassword = /<input\b[^>]*type\s*=\s*["']?password/i.test(head);
	const icon = Array.from(head.matchAll(/<link\b[^>]*>/gi)).find((m) => /rel\s*=\s*["']?[^"'>]*icon/i.test(m[0]));
	const iconHost = icon ? hostOf(attr(icon[0], "href"), finalUrl) : null;
	const finalHost = finalUrl.hostname.toLowerCase();
	const finalDomain = registrableDomain(finalHost);
	const brand = brandNamedIn(title) ?? (iconHost ? brandNamedIn(iconHost) : null);
	const impersonates = brand && !isBrandDomain(brand, finalDomain) ? brand : null;
	return { finalHost, hops, title, formHosts: Array.from(new Set(forms)).slice(0, 5), asksPassword, iconHost, impersonates };
}

/** Follows a stripped address and reads its landing page; cached per environment. */
export async function expandLink(databaseConfigId: string, stripped: string, options: FetchOptions = {}, now = Date.now()): Promise<Expansion> {
	const key = hash(`${databaseConfigId}|${stripped}`);
	const cached = expansionCache.get(key, now);
	if (cached) return cached;
	let result: Expansion;
	try {
		const page = await fetchPublic(stripped, options);
		const html = /html|text\/plain|^$/i.test(page.contentType) ? page.body : "";
		result = { page: readLandingPage(html, page.finalUrl, page.hops.length - 1) };
	} catch (err) {
		result = { page: null, failure: err instanceof LinkFetchError ? err.failure : "unreachable" };
	}
	expansionCache.set(key, result, result.page ? 6 * 60 * 60_000 : 30 * 60_000, now);
	return result;
}

/** For tests. */
export function clearLookupCaches() {
	ageCache.clear();
	expansionCache.clear();
}
