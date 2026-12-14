import { domainToASCII, domainToUnicode } from "url";

// SHIELD: email safety — domain helpers: the registrable domain of a host,
// homoglyph skeletons, lookalike distance and the brands phishing most often
// imitates. Pure functions: no network.

/** Second-level suffixes under which the registrable domain has three labels. */
const MULTI_PART_SUFFIXES = new Set([
	"co.uk", "org.uk", "ac.uk", "gov.uk", "ltd.uk", "plc.uk", "me.uk", "net.uk",
	"com.au", "net.au", "org.au", "edu.au", "gov.au",
	"co.nz", "org.nz", "net.nz",
	"co.jp", "ne.jp", "or.jp", "ac.jp", "go.jp",
	"co.in", "net.in", "org.in", "co.za", "org.za",
	"com.br", "net.br", "org.br", "com.mx", "com.ar", "com.co",
	"com.sg", "com.hk", "com.tw", "com.cn", "net.cn", "org.cn",
	"co.kr", "or.kr", "com.tr", "com.my", "com.ph", "com.vn", "co.id", "co.il", "com.sa", "com.eg", "com.ng", "co.ke",
]);

/**
 * Hosting platforms where anyone can take a subdomain: the subdomain is the
 * owner, so it counts as the registrable domain.
 */
const SHARED_HOSTING_SUFFIXES = [
	"github.io", "herokuapp.com", "azurewebsites.net", "web.app", "firebaseapp.com", "netlify.app", "vercel.app", "pages.dev", "workers.dev",
	"blogspot.com", "ngrok.io", "ngrok-free.app", "glitch.me", "repl.co", "replit.app", "s3.amazonaws.com", "blob.core.windows.net",
	"weebly.com", "wixsite.com", "godaddysites.com", "square.site", "webflow.io", "framer.app", "ipfs.io", "r2.dev", "onrender.com",
	"fly.dev", "surge.sh", "translate.goog", "sharepoint.com", "myshopify.com", "notion.site", "gitbook.io", "carrd.co", "000webhostapp.com",
];

export const FREEMAIL_DOMAINS = new Set([
	"gmail.com", "googlemail.com", "outlook.com", "hotmail.com", "live.com", "msn.com", "yahoo.com", "ymail.com", "aol.com", "icloud.com", "me.com",
	"mail.com", "gmx.com", "gmx.de", "gmx.net", "proton.me", "protonmail.com", "zoho.com", "yandex.com", "yandex.ru", "mail.ru", "qq.com", "163.com",
	"web.de", "tutanota.com", "fastmail.com", "hey.com",
]);

/** Brands phishing imitates most, with every domain each one really uses. */
export const BRANDS: Record<string, string[]> = {
	microsoft: ["microsoft.com", "microsoftonline.com", "office.com", "office365.com", "live.com", "outlook.com", "sharepoint.com", "onedrive.com", "azure.com", "windows.net", "msft.net", "aka.ms", "microsoft365.com", "cloud.microsoft", "msauth.net", "msftauth.net", "bing.com", "skype.com"],
	google: ["google.com", "gmail.com", "youtube.com", "googleusercontent.com", "gstatic.com", "withgoogle.com", "google.co.uk", "goo.gl", "googleapis.com", "g.co"],
	paypal: ["paypal.com", "paypal.me", "paypalobjects.com"],
	apple: ["apple.com", "icloud.com", "me.com"],
	amazon: ["amazon.com", "amazon.co.uk", "amazonaws.com", "amazon.de", "a2z.com"],
	docusign: ["docusign.com", "docusign.net"],
	dropbox: ["dropbox.com", "dropboxusercontent.com", "db.tt"],
	adobe: ["adobe.com", "adobesign.com", "acrobat.com", "adobelogin.com"],
	linkedin: ["linkedin.com", "lnkd.in"],
	netflix: ["netflix.com"],
	dhl: ["dhl.com", "dhl.de"],
	fedex: ["fedex.com"],
	ups: ["ups.com"],
	okta: ["okta.com", "oktacdn.com", "okta-emea.com"],
	salesforce: ["salesforce.com", "force.com"],
	zoom: ["zoom.us", "zoom.com"],
	slack: ["slack.com"],
	facebook: ["facebook.com", "fb.com", "meta.com", "instagram.com"],
	github: ["github.com"],
	intuit: ["intuit.com", "quickbooks.com"],
	wellsfargo: ["wellsfargo.com"],
	bankofamerica: ["bankofamerica.com"],
	chase: ["chase.com"],
	coinbase: ["coinbase.com"],
};

/** Words in a host, a title or a display name that name a brand. */
export const BRAND_KEYWORDS: Record<string, string> = {
	microsoft: "microsoft", office365: "microsoft", microsoft365: "microsoft", outlook: "microsoft", onedrive: "microsoft", sharepoint: "microsoft", azure: "microsoft",
	google: "google", gmail: "google", paypal: "paypal", apple: "apple", icloud: "apple", amazon: "amazon", docusign: "docusign", dropbox: "dropbox",
	adobe: "adobe", linkedin: "linkedin", netflix: "netflix", dhl: "dhl", fedex: "fedex", okta: "okta", salesforce: "salesforce", zoom: "zoom",
	facebook: "facebook", instagram: "facebook", github: "github", quickbooks: "intuit", intuit: "intuit", wellsfargo: "wellsfargo",
	bankofamerica: "bankofamerica", coinbase: "coinbase",
};

/** Lower-case ASCII (punycode) form of a host, or "" when it is not one. */
export function asciiHost(host: string): string {
	const h = host.trim().toLowerCase().replace(/\.$/, "").replace(/^\[|\]$/g, "");
	if (!h) return "";
	return domainToASCII(h) || "";
}

export const unicodeHost = (host: string) => domainToUnicode(asciiHost(host)) || host;

export function isIpLiteral(host: string): boolean {
	const h = host.replace(/^\[|\]$/g, "");
	if (/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) return true;
	// Decimal, hex and octal spellings browsers accept (http://3232235521/).
	if (/^(0x[0-9a-f]+|\d{8,10})$/i.test(h)) return true;
	return h.includes(":") && /^[0-9a-f:.]+$/i.test(h);
}

/** The registrable domain ("example.co.uk" for "a.b.example.co.uk"). */
export function registrableDomain(host: string): string {
	const h = asciiHost(host);
	if (!h || isIpLiteral(h)) return h;
	for (const suffix of SHARED_HOSTING_SUFFIXES) {
		if (h === suffix) return h;
		if (h.endsWith(`.${suffix}`)) {
			const rest = h.slice(0, -suffix.length - 1).split(".");
			return `${rest[rest.length - 1]}.${suffix}`;
		}
	}
	const labels = h.split(".");
	if (labels.length <= 2) return h;
	const lastTwo = labels.slice(-2).join(".");
	return MULTI_PART_SUFFIXES.has(lastTwo) ? labels.slice(-3).join(".") : lastTwo;
}

/** The domain without its public suffix: "micros0ft" for "micros0ft.co.uk". */
export function domainLabel(domain: string): string {
	const labels = domain.split(".");
	if (labels.length <= 1) return domain;
	const lastTwo = labels.slice(-2).join(".");
	return labels.slice(0, MULTI_PART_SUFFIXES.has(lastTwo) ? -2 : -1).join(".");
}

const HOMOGLYPHS: Record<string, string> = {
	"а": "a", "е": "e", "о": "o", "р": "p", "с": "c", "у": "y", "х": "x", "і": "i", "ј": "j", "ԁ": "d", "ɡ": "g", "ӏ": "l", "ѕ": "s", "һ": "h", "ԝ": "w",
	"ο": "o", "α": "a", "ν": "v", "ρ": "p", "τ": "t", "κ": "k", "ι": "i", "ε": "e", "ɑ": "a", "ı": "i", "ℓ": "l", "ꮃ": "w", "ս": "u", "ց": "g", "ⅼ": "l",
	"á": "a", "à": "a", "â": "a", "ä": "a", "ã": "a", "å": "a", "é": "e", "è": "e", "ê": "e", "ë": "e", "í": "i", "ì": "i", "î": "i", "ï": "i",
	"ó": "o", "ò": "o", "ô": "o", "ö": "o", "õ": "o", "ú": "u", "ù": "u", "û": "u", "ü": "u", "ç": "c", "ñ": "n", "ý": "y", "ś": "s", "ź": "z", "ż": "z", "ł": "l",
};

/** A host with look-alike Unicode letters replaced by the ASCII letter they imitate. */
export function homoglyphSkeleton(host: string): string {
	const u = unicodeHost(host).normalize("NFKC").toLowerCase();
	let out = "";
	for (const ch of u) out += HOMOGLYPHS[ch] ?? ch;
	return out;
}

/** ASCII tricks: 0 for o, 1 and I for l, rn for m, vv for w. */
export function confusableSkeleton(label: string): string {
	return label.toLowerCase().replace(/rn/g, "m").replace(/vv/g, "w").replace(/0/g, "o").replace(/[1i|]/g, "l").replace(/5/g, "s").replace(/[-_]/g, "");
}

/** Optimal string alignment distance (Levenshtein with transpositions). */
export function editDistance(a: string, b: string, max = 3): number {
	if (a === b) return 0;
	if (Math.abs(a.length - b.length) > max) return max + 1;
	const rows: number[][] = [];
	for (let i = 0; i <= a.length; i++) rows.push([i, ...new Array(b.length).fill(0)]);
	for (let j = 0; j <= b.length; j++) rows[0][j] = j;
	for (let i = 1; i <= a.length; i++) {
		for (let j = 1; j <= b.length; j++) {
			const cost = a[i - 1] === b[j - 1] ? 0 : 1;
			let v = Math.min(rows[i - 1][j] + 1, rows[i][j - 1] + 1, rows[i - 1][j - 1] + cost);
			if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, rows[i - 2][j - 2] + 1);
			rows[i][j] = v;
		}
	}
	return rows[a.length][b.length];
}

export type Lookalike = { of: string; how: "homoglyph" | "edit" | "tld" | "confusable" };

/**
 * Whether a domain imitates one of the given domains without being it:
 * homoglyphs, the same name under another suffix, ASCII tricks (micros0ft,
 * rnicrosoft) or one or two typos.
 */
export function lookalikeOf(domain: string, protectedDomains: readonly string[]): Lookalike | null {
	const d = registrableDomain(domain);
	if (!d) return null;
	const label = domainLabel(d);
	const skeleton = homoglyphSkeleton(d);
	for (const raw of protectedDomains) {
		const p = registrableDomain(raw);
		if (!p || p === d) continue;
		const pLabel = domainLabel(p);
		if (pLabel.length < 4) continue;
		if (d.startsWith("xn--") || d.includes(".xn--") || /[^\x00-\x7f]/.test(unicodeHost(d))) {
			if (skeleton === homoglyphSkeleton(p) || domainLabel(skeleton) === pLabel) return { of: p, how: "homoglyph" };
		}
		if (label === pLabel) return { of: p, how: "tld" };
		if (confusableSkeleton(label) === confusableSkeleton(pLabel)) return { of: p, how: "confusable" };
		const allowed = pLabel.length >= 10 ? 2 : pLabel.length >= 5 ? 1 : 0;
		if (allowed > 0 && editDistance(label, pLabel, allowed) <= allowed) return { of: p, how: "edit" };
	}
	return null;
}

/** The brand a host's labels name ("microsoft" in "microsoft-login.secure-auth.net"), if any. */
export function brandNamedIn(text: string): string | null {
	const tokens = homoglyphSkeleton(text).split(/[^a-z0-9]+/).filter(Boolean);
	const joined = tokens.join("");
	for (const token of tokens) {
		const brand = BRAND_KEYWORDS[confusableSkeleton(token)] ?? BRAND_KEYWORDS[token];
		if (brand) return brand;
	}
	// "micro-soft", "pay-pal": names split by punctuation.
	for (const [keyword, brand] of Object.entries(BRAND_KEYWORDS)) if (keyword.length >= 6 && joined.includes(keyword)) return brand;
	return null;
}

export const isBrandDomain = (brand: string, domain: string) => (BRANDS[brand] ?? []).some((d) => domain === d || domain.endsWith(`.${d}`));

export const allBrandDomains = () => Object.values(BRANDS).flat();

/** A host of the given registrable domain or any of its subdomains. */
export const hostIsUnder = (host: string, domain: string) => host === domain || host.endsWith(`.${domain}`);
