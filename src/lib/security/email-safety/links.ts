import getMessage from "@/constants/messages";
import {
	BRANDS,
	asciiHost,
	brandNamedIn,
	hostIsUnder,
	isBrandDomain,
	isIpLiteral,
	lookalikeOf,
	registrableDomain,
	unicodeHost,
} from "./domains";
import { signal } from "./signal";
import type { LinkInput, LinkSource, Signal } from "./types";
import { EMAIL_SAFETY_LIMITS as L } from "./types";

// SHIELD: email safety — what a link's address alone gives away, before any
// lookup: where it really goes compared with what it shows, script and file
// schemes, raw addresses, user-info tricks, punycode and homoglyphs,
// lookalikes of the organization's own, frequent and well-known domains,
// brand names in subdomains, shorteners, open redirects (unwrapping the
// mail gateways' own safe-link wrappers silently), risky suffixes, OAuth
// consent links asking for broad scopes for an unknown app, and device-code
// sign-in pages. The query string is read here, on our side, and never sent
// anywhere: lookups (reputation.ts, rdap.ts, expand.ts) get the host or the
// address with its query and fragment stripped.

export const SHORTENERS = new Set([
	"bit.ly", "bitly.com", "tinyurl.com", "t.co", "goo.gl", "ow.ly", "is.gd", "buff.ly", "rebrand.ly", "cutt.ly", "shorturl.at", "tiny.cc", "rb.gy",
	"s.id", "t.ly", "v.gd", "shorte.st", "adf.ly", "bl.ink", "lnkd.in", "trib.al", "qrco.de", "qr.codes", "tiny.one", "y2u.be", "soo.gd", "clck.ru",
	"u.to", "x.co", "short.io", "surl.li", "linktr.ee", "bit.do", "urlz.fr", "2u.pw", "1url.com", "han.gl",
]);

/** Gateways that rewrite links for scanning; their target is unwrapped, not flagged. */
const SAFE_LINK_WRAPPERS: { host: RegExp; param: string }[] = [
	{ host: /(^|\.)safelinks\.protection\.outlook\.com$/, param: "url" },
	{ host: /(^|\.)urldefense\.(com|proofpoint\.com)$/, param: "u" },
	{ host: /(^|\.)protect-[a-z0-9-]+\.mimecast\.com$/, param: "domain" },
];

const REDIRECT_PARAMS = ["url", "u", "redirect", "redirect_url", "redirecturl", "next", "target", "dest", "destination", "continue", "return", "returnurl", "return_to", "goto", "r", "link", "out", "to", "q", "rurl", "forward"];

const RISKY_TLDS = new Set(["top", "xyz", "click", "link", "country", "gq", "tk", "ml", "cf", "ga", "work", "support", "rest", "cam", "icu", "buzz", "monster", "sbs", "cfd", "quest", "zip", "mov", "lol", "beauty", "hair", "bond"]);
const VERY_RISKY_TLDS = new Set(["zip", "mov"]);

const OAUTH_AUTHORIZE: { host: RegExp; path: RegExp; provider: "microsoft" | "google" }[] = [
	{ host: /^login\.(microsoftonline|microsoft|live|windows)\.(com|net)$/, path: /\/(oauth2\/(v2\.0\/)?authorize|adminconsent|oauth20_authorize\.srf)/i, provider: "microsoft" },
	{ host: /^accounts\.google\.com$/, path: /\/(o\/oauth2\/(v2\/)?auth|signin\/oauth)/i, provider: "google" },
];

/** Scopes that hand over mail, files or the directory. */
const BROAD_SCOPES = [
	/mail\.(read|readwrite|send)/i, /files\.(read|readwrite)(\.all)?/i, /sites\.(read|readwrite|fullcontrol)\.all/i, /directory\.(read|readwrite|accessasuser)\.all/i,
	/user\.readwrite\.all/i, /full_access_as_user/i, /mailboxsettings\.readwrite/i, /contacts\.readwrite/i, /notes\.readwrite\.all/i, /offline_access/i,
	/https:\/\/mail\.google\.com\/?/i, /\/auth\/(drive|gmail|admin|contacts|cloud-platform)/i, /https:\/\/outlook\.office(365)?\.com\/\.default/i, /\.default\b/i,
];

const DEVICE_CODE_PAGES: { host: RegExp; path: RegExp }[] = [
	{ host: /(^|\.)microsoft\.com$/, path: /^\/devicelogin/i },
	{ host: /^aka\.ms$/, path: /^\/devicelogin/i },
	{ host: /^login\.microsoftonline\.com$/, path: /\/oauth2\/deviceauth|\/devicelogin/i },
	{ host: /(^|\.)google\.com$/, path: /^\/device\b/i },
];

const LOGIN_PATH = /(log-?in|sign-?in|account|verify|password|auth|secure|webmail|owa)/i;

export type LinkContext = {
	/** The organization's own domains. */
	orgDomains: string[];
	/** Domains the organization protected or often writes to. */
	protectedDomains: string[];
	/** OAuth client ids the organization approved. */
	approvedOauthAppIds: string[];
};

export type ParsedLink = {
	index: number;
	source: LinkSource;
	/** Scheme, host and path: no user info, query or fragment. */
	display: string;
	scheme: string;
	host: string;
	domain: string;
	/** The address with query and fragment stripped: what lookups may see. */
	stripped: string;
	/** Where an unwrapped or redirecting link really lands, statically. */
	target: { host: string; domain: string; stripped: string } | null;
	isShortener: boolean;
	/** The domain the link's text shows, when the text is an address. */
	shown: string | null;
	signals: Signal[];
};

const clip = (value: string, max: number) => (value.length > max ? `${value.slice(0, max - 1)}…` : value);

/** Scheme, host and path of a URL, with its query and fragment removed. */
export function stripUrl(url: URL): string {
	return `${url.protocol}//${url.host}${url.pathname}`;
}

function parse(href: string): URL | null {
	const raw = href.trim().slice(0, L.hrefChars);
	if (!raw) return null;
	try {
		return new URL(raw);
	} catch {
		try {
			return /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(raw) ? new URL(`http://${raw}`) : null;
		} catch {
			return null;
		}
	}
}

/** The domain a link's visible text shows, when the text is itself an address. */
export function shownDomain(text: string | undefined): string | null {
	const t = (text || "").trim().replace(/[<>()[\]"']/g, "");
	if (!t || t.length > 200 || /\s/.test(t)) return null;
	const match = t.match(/^(?:[a-z][a-z0-9+.-]*:\/\/)?(?:www\.)?([a-z0-9¡-￿](?:[a-z0-9¡-￿-]*[a-z0-9¡-￿])?(?:\.[a-z0-9¡-￿-]+)*\.[a-z¡-￿]{2,})(?::\d+)?(?:[/?#]|$)/i);
	if (!match) return null;
	const host = asciiHost(match[1]);
	return host ? registrableDomain(host) : null;
}

function nestedTarget(url: URL, host: string): { url: URL; wrapper: boolean } | null {
	for (const w of SAFE_LINK_WRAPPERS) {
		if (!w.host.test(host)) continue;
		const value = url.searchParams.get(w.param);
		if (!value) return null;
		// Proofpoint v2 encodes "-" for "%" and "_" for "/".
		const decoded = host.includes("urldefense") && !/^https?:/i.test(value) ? value.replace(/-/g, "%").replace(/_/g, "/") : value;
		let inner: URL | null = null;
		try {
			inner = parse(decodeURIComponent(decoded));
		} catch {
			inner = parse(decoded);
		}
		if (!inner && w.param === "domain") inner = parse(`https://${value}`);
		return inner ? { url: inner, wrapper: true } : null;
	}
	for (const name of REDIRECT_PARAMS) {
		const value = url.searchParams.get(name);
		if (!value || !/^(https?:)?\/\//i.test(value.trim())) continue;
		if (name === "q" && !/(^|\.)google\.[a-z.]+$/.test(host)) continue;
		const inner = parse(value.trim().startsWith("//") ? `https:${value.trim()}` : value.trim());
		if (inner) return { url: inner, wrapper: false };
	}
	return null;
}

function oauthSignals(url: URL, host: string, index: number, ctx: LinkContext): Signal[] {
	const m = getMessage();
	const match = OAUTH_AUTHORIZE.find((o) => o.host.test(host) && o.path.test(url.pathname));
	if (!match) return [];
	const clientId = (url.searchParams.get("client_id") || "").trim();
	const scope = `${url.searchParams.get("scope") || ""} ${url.searchParams.get("resource") || ""}`;
	const admin = /adminconsent/i.test(url.pathname) || url.searchParams.get("prompt") === "admin_consent";
	const approved = !!clientId && ctx.approvedOauthAppIds.some((id) => id.toLowerCase() === clientId.toLowerCase());
	if (approved) return [];
	const broad = BROAD_SCOPES.filter((re) => re.test(scope)).length;
	const app = clientId ? clip(clientId, 40) : m.EMAIL_UNKNOWN_APP;
	if (broad > 0 || admin) return [signal("oauth_consent_phish", "critical", m.EMAIL_SIGNAL.oauth_consent_phish(app, match.provider === "google" ? "Google" : "Microsoft 365", admin), "dont_click", index)];
	return [signal("oauth_consent_phish", "medium", m.EMAIL_SIGNAL.oauth_sign_in(app), "verify_by_phone", index)];
}

/** Every finding about one address, with the link index for the result. */
function staticChecks(url: URL, index: number, text: string | undefined, ctx: LinkContext, nested: boolean): { signals: Signal[]; host: string; domain: string; isShortener: boolean } {
	const m = getMessage();
	const S = m.EMAIL_SIGNAL;
	const out: Signal[] = [];
	const scheme = url.protocol.replace(/:$/, "").toLowerCase();
	if (scheme === "javascript" || scheme === "data" || scheme === "vbscript") {
		out.push(signal("link_script_scheme", "critical", S.link_script_scheme(scheme), "dont_click", index));
		return { signals: out, host: "", domain: "", isShortener: false };
	}
	if (scheme === "file" || scheme === "smb") {
		out.push(signal("link_file_scheme", "high", S.link_file_scheme(), "dont_click", index));
		return { signals: out, host: asciiHost(url.hostname), domain: "", isShortener: false };
	}
	const host = asciiHost(url.hostname);
	const domain = registrableDomain(host);
	if (!host) return { signals: out, host, domain, isShortener: false };

	if (url.username || url.password) {
		out.push(signal("link_userinfo", "high", S.link_userinfo(clip(decodeURIComponent(url.username), 60), host), "dont_click", index));
	}
	if (isIpLiteral(host)) {
		out.push(signal("link_raw_ip", "high", S.link_raw_ip(host), "dont_click", index));
		return { signals: out, host, domain, isShortener: false };
	}
	const shown = nested ? null : shownDomain(text);
	if (shown && shown !== domain && !(SHORTENERS.has(domain) || SAFE_LINK_WRAPPERS.some((w) => w.host.test(host)))) {
		out.push(signal("link_text_mismatch", "high", S.link_text_mismatch(shown, domain), "dont_click", index));
	}
	const known = [...ctx.orgDomains, ...ctx.protectedDomains, ...Object.values(BRANDS).flat()];
	const ownOrKnown = known.some((d) => hostIsUnder(host, registrableDomain(d)));
	const unicode = unicodeHost(host);
	const look = ownOrKnown ? null : lookalikeOf(domain, [...ctx.orgDomains, ...ctx.protectedDomains, ...Object.values(BRANDS).map((list) => list[0])]);
	if (look?.how === "homoglyph") out.push(signal("link_homoglyph", "critical", S.link_homoglyph(unicode, look.of), "dont_click", index));
	else if (look) out.push(signal("link_lookalike", "high", S.link_lookalike(domain, look.of), "dont_click", index));
	else if (host.includes("xn--")) out.push(signal("link_punycode", "medium", S.link_punycode(unicode, host), "dont_click", index));

	if (!ownOrKnown && !look) {
		const brand = brandNamedIn(host);
		if (brand && !isBrandDomain(brand, domain)) out.push(signal("link_brand_in_subdomain", "high", S.link_brand_in_subdomain(host, brand), "dont_click", index));
	}
	const sub = host.split(".").length - domain.split(".").length;
	if (sub >= 4) out.push(signal("link_many_subdomains", "low", S.link_many_subdomains(host), "dont_click", index));
	const tld = domain.split(".").pop() || "";
	if (RISKY_TLDS.has(tld) && !ownOrKnown) out.push(signal("link_risky_tld", VERY_RISKY_TLDS.has(tld) ? "medium" : "low", S.link_risky_tld(domain), "dont_click", index));
	if (scheme === "http" && LOGIN_PATH.test(url.pathname) && !ownOrKnown) out.push(signal("link_insecure_login", "medium", S.link_insecure_login(host), "dont_click", index));
	out.push(...oauthSignals(url, host, index, ctx));
	if (DEVICE_CODE_PAGES.some((d) => d.host.test(host) && d.path.test(url.pathname))) out.push(signal("device_code_lure", "high", S.device_code_link(host), "dont_click", index));
	const isShortener = SHORTENERS.has(domain) || SHORTENERS.has(host);
	return { signals: out, host, domain, isShortener };
}

/** A link's static findings, unwrapping safe-link wrappers and following open redirects one level. */
export function analyzeLink(input: LinkInput, index: number, ctx: LinkContext): ParsedLink | null {
	const m = getMessage();
	const url = parse(input.href);
	if (!url) return null;
	const scheme = url.protocol.replace(/:$/, "").toLowerCase();
	if (scheme === "mailto" || scheme === "tel" || scheme === "sms" || scheme === "cid") return null;
	const outer = staticChecks(url, index, input.text, ctx, false);
	const signals = [...outer.signals];
	let target: ParsedLink["target"] = null;
	if (scheme === "http" || scheme === "https") {
		const nested = nestedTarget(url, outer.host);
		if (nested) {
			const innerScheme = nested.url.protocol.replace(/:$/, "");
			const inner = staticChecks(nested.url, index, undefined, ctx, true);
			target = { host: inner.host, domain: inner.domain, stripped: innerScheme === "http" || innerScheme === "https" ? stripUrl(nested.url) : `${innerScheme}:` };
			if (nested.wrapper) {
				// The gateway's wrapper is not the destination: judge the target as the link.
				const shown = shownDomain(input.text);
				if (shown && inner.domain && shown !== inner.domain) signals.push(signal("link_text_mismatch", "high", m.EMAIL_SIGNAL.link_text_mismatch(shown, inner.domain), "dont_click", index));
			} else if (inner.domain && inner.domain !== outer.domain) {
				signals.push(signal("link_open_redirect", "medium", m.EMAIL_SIGNAL.link_open_redirect(outer.domain, inner.domain), "dont_click", index));
			}
			signals.push(...inner.signals);
		}
	}
	const host = target?.host || outer.host;
	const domain = target?.domain || outer.domain;
	return {
		index,
		source: input.source ?? "body",
		display: clip(scheme === "http" || scheme === "https" ? stripUrl(url) : `${scheme}:`, 160),
		scheme,
		host,
		domain,
		stripped: target?.stripped || (scheme === "http" || scheme === "https" ? stripUrl(url) : `${scheme}:`),
		target,
		isShortener: outer.isShortener && !target,
		shown: shownDomain(input.text),
		signals: dedupe(signals),
	};
}

function dedupe(signals: Signal[]): Signal[] {
	const seen = new Set<string>();
	return signals.filter((s) => {
		const key = `${s.code}|${s.text}`;
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** The links of an email, de-duplicated by address, capped. */
export function analyzeLinks(links: LinkInput[], ctx: LinkContext): ParsedLink[] {
	const out: ParsedLink[] = [];
	const seen = new Set<string>();
	for (const link of links) {
		if (out.length >= L.links) break;
		const key = `${link.href.trim()}|${(link.text || "").trim()}`;
		if (seen.has(key)) continue;
		seen.add(key);
		const parsed = analyzeLink({ ...link, text: link.text?.slice(0, L.linkTextChars) }, out.length, ctx);
		if (parsed) out.push(parsed);
	}
	return out;
}
