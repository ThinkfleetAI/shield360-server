// SHIELD: inline enrichment links — public lookups for an indicator shown on
// a security screen: a CVE at OSV.dev and in CISA's Known Exploited
// Vulnerabilities catalog, a GitHub advisory (GHSA) at GitHub and OSV.dev, a
// file hash, a public IP address or a domain at VirusTotal, and a public IP at
// AbuseIPDB. Pure and browser-safe.
//
// Only the indicator itself goes into the URL, and only after it is
// validated for its kind: nothing else from the page (no app, user, path or
// tenant). Private, loopback, link-local and other reserved addresses get no
// links: they mean nothing outside the network and would leak its layout.

export const INDICATOR_KINDS = ["cve", "ghsa", "ipv4", "ipv6", "md5", "sha1", "sha256", "domain"] as const;
export type IndicatorKind = (typeof INDICATOR_KINDS)[number];

export const ENRICHMENT_SOURCES = ["osv", "cisa_kev", "github", "virustotal", "abuseipdb"] as const;
export type EnrichmentSource = (typeof ENRICHMENT_SOURCES)[number];

export type IndicatorLink = { source: EnrichmentSource; href: string };
export type Indicator = { kind: IndicatorKind; value: string };

const CVE = /^CVE-\d{4}-\d{4,7}$/i;
const GHSA = /^GHSA(-[23456789cfghjmpqrvwx]{4}){3}$/i;
const HEX = /^[0-9a-f]+$/i;
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/i;
const TLD = /^[a-z]{2,24}$/i;

/** A dotted IPv4 address with four 0-255 parts and no leading zeros; null otherwise. */
function ipv4Parts(value: string): number[] | null {
	const parts = value.split(".");
	if (parts.length !== 4) return null;
	const out: number[] = [];
	for (const p of parts) {
		if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
		const n = Number(p);
		if (n > 255) return null;
		out.push(n);
	}
	return out;
}

/** Private, loopback, link-local, shared, documentation, multicast and reserved IPv4 ranges. */
export function isNonPublicIpv4(parts: number[]): boolean {
	const [a, b, c] = parts;
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 0 && (c === 0 || c === 2)) ||
		(a === 192 && b === 168) ||
		(a === 198 && (b === 18 || b === 19)) ||
		(a === 198 && b === 51 && c === 100) ||
		(a === 203 && b === 0 && c === 113) ||
		a >= 224
	);
}

/** An IPv6 address (no zone, no embedded IPv4), expanded to eight 16-bit groups; null otherwise. */
function ipv6Groups(value: string): number[] | null {
	if (value.length > 39 || !/^[0-9a-f:]+$/i.test(value) || value.includes(":::")) return null;
	const halves = value.split("::");
	if (halves.length > 2) return null;
	const split = (s: string) => (s ? s.split(":") : []);
	const head = split(halves[0]);
	const tail = halves.length === 2 ? split(halves[1]) : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 ? head.length !== 8 : missing < 1) return null;
	const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
	if (groups.some((g) => !/^[0-9a-f]{1,4}$/i.test(g))) return null;
	return groups.map((g) => parseInt(g, 16));
}

/** Loopback, unspecified, unique local, link-local, multicast, documentation and mapped/translated IPv6 ranges. */
export function isNonPublicIpv6(groups: number[]): boolean {
	const [a, b] = groups;
	const zeroTo = (i: number) => groups.slice(0, i).every((g) => g === 0);
	return (
		zeroTo(8) ||
		(zeroTo(7) && groups[7] === 1) ||
		(zeroTo(5) && groups[5] === 0xffff) ||
		(a & 0xfe00) === 0xfc00 ||
		(a & 0xffc0) === 0xfe80 ||
		(a & 0xff00) === 0xff00 ||
		(a === 0x2001 && b === 0x0db8) ||
		a === 0x0064
	);
}

/** A public DNS name: at least two labels, an alphabetic top-level label, 253 characters at most. */
function isDomain(value: string): boolean {
	if (value.length > 253 || !value.includes(".")) return false;
	const labels = value.replace(/\.$/, "").split(".");
	if (labels.length < 2 || !labels.every((l) => LABEL.test(l))) return false;
	const tld = labels[labels.length - 1];
	return TLD.test(tld) && !["local", "internal", "localhost", "lan", "home", "corp", "test", "invalid", "example"].includes(tld.toLowerCase());
}

/**
 * The indicator a value is, of the kinds allowed; null when it is none of
 * them (or a non-public address). The value is trimmed and normalized (upper
 * case CVE/GHSA, lower case hashes and domains).
 */
export function detectIndicator(raw: string, kinds: readonly IndicatorKind[] = INDICATOR_KINDS): Indicator | null {
	if (typeof raw !== "string") return null;
	const value = raw.trim();
	if (!value || value.length > 253) return null;
	const allow = (k: IndicatorKind) => kinds.includes(k);
	if (allow("cve") && CVE.test(value)) return { kind: "cve", value: value.toUpperCase() };
	if (allow("ghsa") && GHSA.test(value)) return { kind: "ghsa", value: `GHSA${value.slice(4).toLowerCase()}` };
	if (HEX.test(value)) {
		const kind = value.length === 32 ? "md5" : value.length === 40 ? "sha1" : value.length === 64 ? "sha256" : null;
		return kind && allow(kind) ? { kind, value: value.toLowerCase() } : null;
	}
	const v4 = ipv4Parts(value);
	if (v4) return allow("ipv4") && !isNonPublicIpv4(v4) ? { kind: "ipv4", value } : null;
	if (value.includes(":")) {
		const v6 = ipv6Groups(value);
		return v6 && allow("ipv6") && !isNonPublicIpv6(v6) ? { kind: "ipv6", value: value.toLowerCase() } : null;
	}
	if (allow("domain") && isDomain(value)) return { kind: "domain", value: value.replace(/\.$/, "").toLowerCase() };
	return null;
}

const enc = encodeURIComponent;

/** The lookups for a validated indicator. */
export function linksForIndicator(indicator: Indicator): IndicatorLink[] {
	const v = enc(indicator.value);
	switch (indicator.kind) {
		case "cve":
			return [
				{ source: "osv", href: `https://osv.dev/vulnerability/${v}` },
				{ source: "cisa_kev", href: `https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search_api_fulltext=${v}` },
			];
		case "ghsa":
			return [
				{ source: "github", href: `https://github.com/advisories/${v}` },
				{ source: "osv", href: `https://osv.dev/vulnerability/${v}` },
			];
		case "md5":
		case "sha1":
		case "sha256":
			return [{ source: "virustotal", href: `https://www.virustotal.com/gui/file/${v}` }];
		case "ipv4":
		case "ipv6":
			return [
				{ source: "virustotal", href: `https://www.virustotal.com/gui/ip-address/${v}` },
				{ source: "abuseipdb", href: `https://www.abuseipdb.com/check/${v}` },
			];
		case "domain":
			return [{ source: "virustotal", href: `https://www.virustotal.com/gui/domain/${v}` }];
	}
}

/** The lookups for a raw value, or [] when it is not an indicator of the allowed kinds. */
export function enrichmentLinks(raw: string, kinds?: readonly IndicatorKind[]): IndicatorLink[] {
	const indicator = detectIndicator(raw, kinds);
	return indicator ? linksForIndicator(indicator) : [];
}

/**
 * Kinds safe to detect in free-form facts: a dotted name there is often a
 * package or a class, not a domain, and 32 or 40 hex characters are as often
 * a trace id or a commit as an MD5 or SHA-1 (and a trace id must not leave).
 */
export const FACT_INDICATOR_KINDS: readonly IndicatorKind[] = ["cve", "ghsa", "ipv4", "ipv6", "sha256"];
