import net from "net";
import { BUILTIN_FEEDS, isFeedKind, isIndicatorType, THREAT_INTEL_LIMITS as L, type FeedKind, type IndicatorType } from "./shared";

// SHIELD: threat intel — turning text into indicators, and request bodies
// into feeds and manual lists. Pure: no database, no network. Everything a
// feed says is untrusted: every value is normalised and checked here, and a
// value that is not a well-formed indicator is dropped, never stored as given.

export type ParsedIndicator = {
	type: IndicatorType;
	value: string;
	confidence?: number;
	description?: string;
	/** From the feed (STIX valid_until); otherwise the feed's TTL applies. */
	expiresAt?: Date | null;
};

export type ParseResult = { indicators: ParsedIndicator[]; skipped: number; truncated: boolean };

const DOMAIN_LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;
const HEX = /^[0-9a-f]+$/;
const HASH_TYPES: Record<number, IndicatorType> = { 32: "md5", 40: "sha1", 64: "sha256" };

/** Undoes the usual defanging (hxxp://, example[.]com, 1.2.3[.]4). */
export function refang(raw: string): string {
	return raw
		.trim()
		.replace(/^hxxp(s?):\/\//i, "http$1://")
		.replace(/\[\.\]|\(\.\)|\{\.\}/g, ".")
		.replace(/\[:\]/g, ":")
		.replace(/\[\/\]/g, "/");
}

/** An address in its one spelling: lower case, an IPv4-mapped IPv6 address as IPv4. */
export function canonicalIp(raw: string): string | null {
	const v = raw.trim().toLowerCase();
	const family = net.isIP(v);
	if (!family) return null;
	if (family === 6) {
		const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(v);
		if (mapped && net.isIPv4(mapped[1])) return mapped[1];
		const groups = expandIPv6(v);
		return groups ? compressIPv6(groups) : null;
	}
	return v
		.split(".")
		.map((o) => String(Number(o)))
		.join(".");
}

/** The eight groups of an IPv6 address, or null. */
export function expandIPv6(ip: string): number[] | null {
	let s = ip.toLowerCase();
	const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s);
	if (v4) {
		if (!net.isIPv4(v4[1])) return null;
		const o = v4[1].split(".").map(Number);
		s = s.slice(0, -v4[1].length) + `${((o[0] << 8) | o[1]).toString(16)}:${((o[2] << 8) | o[3]).toString(16)}`;
	}
	const halves = s.split("::");
	if (halves.length > 2) return null;
	const head = halves[0] ? halves[0].split(":") : [];
	const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
	const missing = 8 - head.length - tail.length;
	if (halves.length === 1 && missing !== 0) return null;
	if (halves.length === 2 && missing < 1) return null;
	const groups = [...head, ...Array(halves.length === 2 ? missing : 0).fill("0"), ...tail];
	if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
	return groups.map((g) => parseInt(g, 16));
}

function compressIPv6(groups: number[]): string {
	// The longest run of zero groups (two or more) becomes "::".
	let best = -1;
	let bestLen = 0;
	for (let i = 0; i < 8; ) {
		if (groups[i] !== 0) {
			i++;
			continue;
		}
		let j = i;
		while (j < 8 && groups[j] === 0) j++;
		if (j - i > bestLen && j - i >= 2) {
			best = i;
			bestLen = j - i;
		}
		i = j;
	}
	const hex = groups.map((g) => g.toString(16));
	if (best < 0) return hex.join(":");
	return `${hex.slice(0, best).join(":")}::${hex.slice(best + bestLen).join(":")}`;
}

/** An address as a number, with its width: 32 bits or 128. */
export function ipToBigInt(ip: string): { value: bigint; bits: 32 | 128 } | null {
	if (net.isIPv4(ip)) {
		const o = ip.split(".").map(Number);
		return { value: BigInt(((o[0] << 24) >>> 0) + (o[1] << 16) + (o[2] << 8) + o[3]), bits: 32 };
	}
	const groups = net.isIPv6(ip) ? expandIPv6(ip) : null;
	if (!groups) return null;
	return { value: groups.reduce((acc, g) => (acc << BigInt(16)) | BigInt(g), BigInt(0)), bits: 128 };
}

/** A network in its one spelling: the network address (host bits cleared) and the prefix. */
export function canonicalCidr(raw: string): string | null {
	const [addr, len, extra] = raw.trim().toLowerCase().split("/");
	if (extra !== undefined || len === undefined || !/^\d{1,3}$/.test(len)) return null;
	const ip = canonicalIp(addr);
	if (!ip) return null;
	const n = ipToBigInt(ip);
	if (!n) return null;
	const prefix = Number(len);
	if (prefix > n.bits) return null;
	if (prefix === n.bits) return ip;
	const hostBits = BigInt(n.bits - prefix);
	const network = (n.value >> hostBits) << hostBits;
	return `${bigIntToIp(network, n.bits)}/${prefix}`;
}

export function bigIntToIp(value: bigint, bits: 32 | 128): string {
	if (bits === 32) {
		const v = Number(value);
		return [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255].join(".");
	}
	const groups: number[] = [];
	for (let i = 7; i >= 0; i--) groups.push(Number((value >> BigInt(i * 16)) & BigInt(0xffff)));
	return compressIPv6(groups);
}

export function canonicalDomain(raw: string): string | null {
	let v = raw.trim().toLowerCase();
	if (v.endsWith(".")) v = v.slice(0, -1);
	if (v.startsWith("*.")) v = v.slice(2);
	if (!v || v.length > 253 || !v.includes(".") || net.isIP(v)) return null;
	const labels = v.split(".");
	if (!labels.every((l) => DOMAIN_LABEL.test(l))) return null;
	// The top-level label is never all digits.
	if (/^\d+$/.test(labels[labels.length - 1])) return null;
	return v;
}

/** A URL as matched: scheme and host lower-cased, no fragment, no credentials. */
export function canonicalUrl(raw: string): string | null {
	let url: URL;
	try {
		url = new URL(raw.trim());
	} catch {
		return null;
	}
	if (url.protocol !== "http:" && url.protocol !== "https:") return null;
	if (url.username || url.password) return null;
	if (!canonicalDomain(url.hostname) && !canonicalIp(url.hostname.replace(/^\[|\]$/g, ""))) return null;
	url.hash = "";
	const out = url.toString();
	return out.length <= L.url ? out : null;
}

export function canonicalHash(raw: string): { type: IndicatorType; value: string } | null {
	const v = raw.trim().toLowerCase();
	const type = HASH_TYPES[v.length];
	return type && HEX.test(v) ? { type, value: v } : null;
}

/**
 * One indicator from a value, of the type given or the one it looks like.
 * Null for anything that is not a well-formed indicator of that type.
 */
export function normaliseIndicator(raw: unknown, type?: IndicatorType | null): { type: IndicatorType; value: string } | null {
	if (typeof raw !== "string") return null;
	const v = refang(raw);
	if (!v || v.length > L.url) return null;
	const as = (t: IndicatorType): { type: IndicatorType; value: string } | null => {
		switch (t) {
			case "ip": {
				const ip = canonicalIp(v);
				return ip ? { type: "ip", value: ip } : null;
			}
			case "cidr": {
				const c = canonicalCidr(v);
				if (!c) return null;
				return { type: c.includes("/") ? "cidr" : "ip", value: c };
			}
			case "domain": {
				const d = canonicalDomain(v);
				return d ? { type: "domain", value: d } : null;
			}
			case "url": {
				const u = canonicalUrl(v);
				return u ? { type: "url", value: u } : null;
			}
			default: {
				const h = canonicalHash(v);
				return h && h.type === t ? h : null;
			}
		}
	};
	if (type) return as(type);
	if (v.includes("/") && !v.includes("://")) return as("cidr");
	if (/^https?:\/\//i.test(v)) return as("url");
	if (net.isIP(v)) return as("ip");
	const hash = canonicalHash(v);
	if (hash) return hash;
	return as("domain");
}

const clampConfidence = (v: unknown): number | undefined => {
	const n = typeof v === "string" && v.trim() ? Number(v) : v;
	return typeof n === "number" && Number.isFinite(n) ? Math.max(0, Math.min(100, Math.round(n))) : undefined;
};

const COMMENT = /^\s*(#|;|\/\/)/;

/** Splits one CSV line, honouring double quotes. */
export function splitCsvLine(line: string): string[] {
	const out: string[] = [];
	let cur = "";
	let quoted = false;
	for (let i = 0; i < line.length; i++) {
		const c = line[i];
		if (quoted) {
			if (c === '"' && line[i + 1] === '"') {
				cur += '"';
				i++;
			} else if (c === '"') quoted = false;
			else cur += c;
		} else if (c === '"') quoted = true;
		else if (c === ",") {
			out.push(cur.trim());
			cur = "";
		} else cur += c;
	}
	out.push(cur.trim());
	return out;
}

const VALUE_HEADERS = ["indicator", "value", "ioc", "ip", "ip_address", "dst_ip", "address", "cidr", "network", "domain", "host", "url", "hash", "sha256", "md5", "sha1"];

/** A plain list (one value per line, comments allowed) or a CSV with a header. */
export function parseList(text: string, format: "csv" | "txt", max: number = L.indicatorsPerFeed): ParseResult {
	const lines = text.split(/\r?\n/);
	const out: ParsedIndicator[] = [];
	const seen = new Set<string>();
	let skipped = 0;
	let truncated = false;
	let columns: { value: number; type: number; confidence: number; description: number } | null = null;
	const push = (p: ParsedIndicator) => {
		const key = `${p.type}|${p.value}`;
		if (seen.has(key)) return;
		if (out.length >= max) {
			truncated = true;
			return;
		}
		seen.add(key);
		out.push(p);
	};
	for (const raw of lines) {
		if (truncated) break;
		const line = raw.trim();
		if (!line || COMMENT.test(line)) continue;
		if (format === "txt") {
			// A value, then anything after whitespace, ';' or '#' (Spamhaus "1.2.3.0/24 ; SBL123").
			const value = line.split(/[\s;#]/)[0];
			const n = normaliseIndicator(value);
			if (n) push(n);
			else skipped++;
			continue;
		}
		const cells = splitCsvLine(line);
		if (!columns) {
			const lower = cells.map((c) => c.toLowerCase().replace(/^"|"$/g, ""));
			const value = lower.findIndex((c) => VALUE_HEADERS.includes(c));
			if (value >= 0) {
				columns = {
					value,
					type: lower.findIndex((c) => c === "type" || c === "indicator_type"),
					confidence: lower.findIndex((c) => c === "confidence" || c === "score"),
					description: lower.findIndex((c) => c === "description" || c === "comment" || c === "malware" || c === "threat"),
				};
				continue;
			}
			// No header: the first cell that is an indicator, on every line.
			columns = { value: -1, type: -1, confidence: -1, description: -1 };
		}
		if (columns.value < 0) {
			const found = cells.map((c) => normaliseIndicator(c)).find(Boolean);
			if (found) push(found);
			else skipped++;
			continue;
		}
		const typeCell = columns.type >= 0 ? cells[columns.type]?.toLowerCase() : "";
		const type = isIndicatorType(typeCell) ? typeCell : null;
		const n = normaliseIndicator(cells[columns.value], type);
		if (!n) {
			skipped++;
			continue;
		}
		push({
			...n,
			...(columns.confidence >= 0 ? { confidence: clampConfidence(cells[columns.confidence]) } : {}),
			...(columns.description >= 0 && cells[columns.description] ? { description: cells[columns.description].slice(0, L.description) } : {}),
		});
	}
	return { indicators: out, skipped, truncated };
}

/** JSON lines, each with a cidr, ip, indicator or value field (Spamhaus DROP); metadata lines are ignored. */
export function parseJsonLines(text: string, max: number = L.indicatorsPerFeed): ParseResult {
	const out: ParsedIndicator[] = [];
	const seen = new Set<string>();
	let skipped = 0;
	let truncated = false;
	for (const raw of text.split(/\r?\n/)) {
		const line = raw.trim();
		if (!line) continue;
		let row: unknown;
		try {
			row = JSON.parse(line);
		} catch {
			skipped++;
			continue;
		}
		if (!row || typeof row !== "object" || Array.isArray(row)) {
			skipped++;
			continue;
		}
		const r = row as Record<string, unknown>;
		if (r.type === "metadata") continue;
		const value = r.cidr ?? r.ip ?? r.indicator ?? r.value ?? r.domain ?? r.url;
		const n = normaliseIndicator(value);
		if (!n) {
			skipped++;
			continue;
		}
		const key = `${n.type}|${n.value}`;
		if (seen.has(key)) continue;
		if (out.length >= max) {
			truncated = true;
			break;
		}
		seen.add(key);
		out.push({ ...n, ...(typeof r.sblid === "string" ? { description: r.sblid.slice(0, L.description) } : {}) });
	}
	return { indicators: out, skipped, truncated };
}

// ------------------------------------------------------------------ STIX 2.1

/**
 * The comparisons of a STIX pattern this reads: equality (or ISSUBSET for a
 * network) on an address, domain, URL or file hash, joined by OR. A pattern
 * with AND, FOLLOWEDBY or any other object is about a combination of things
 * and is skipped rather than half-read.
 */
const COMPARISON = /\[?\s*(ipv4-addr|ipv6-addr|domain-name|url|file):(value|hashes\.(?:'[^']+'|[A-Za-z0-9-]+))\s*(=|ISSUBSET)\s*'((?:[^'\\]|\\.)*)'\s*\]?/g;

const STIX_HASH: Record<string, IndicatorType> = { md5: "md5", "sha-1": "sha1", sha1: "sha1", "sha-256": "sha256", sha256: "sha256" };

export function parseStixPattern(pattern: string): { type: IndicatorType; value: string }[] {
	if (pattern.length > 4096 || /\b(AND|FOLLOWEDBY|WITHIN|REPEATS|START|STOP)\b/.test(pattern)) return [];
	const out: { type: IndicatorType; value: string }[] = [];
	const leftover = pattern.replace(COMPARISON, (_m, object: string, path: string, op: string, raw: string) => {
		const value = raw.replace(/\\(.)/g, "$1");
		let n: { type: IndicatorType; value: string } | null = null;
		if (object === "ipv4-addr" || object === "ipv6-addr") n = normaliseIndicator(value, op === "ISSUBSET" || value.includes("/") ? "cidr" : "ip");
		else if (op !== "=") n = null;
		else if (object === "domain-name") n = normaliseIndicator(value, "domain");
		else if (object === "url") n = normaliseIndicator(value, "url");
		else if (object === "file" && path.startsWith("hashes.")) {
			const algo = STIX_HASH[path.slice(7).replace(/'/g, "").toLowerCase()];
			n = algo ? normaliseIndicator(value, algo) : null;
		}
		if (n) out.push(n);
		return " ";
	});
	// Anything but OR and brackets left over is a comparison this does not read.
	if (leftover.replace(/\bOR\b/g, "").replace(/[\s[\]()]/g, "")) return [];
	return out;
}

const iso = (v: unknown): Date | null => {
	if (typeof v !== "string") return null;
	const d = new Date(v);
	return Number.isFinite(d.getTime()) ? d : null;
};

/** Indicators in STIX 2.1 objects (a bundle's objects, or a TAXII envelope's). Revoked and expired ones are skipped. */
export function parseStixObjects(objects: unknown, now: Date, max: number = L.indicatorsPerFeed): ParseResult & { newestAdded: string | null } {
	const out: ParsedIndicator[] = [];
	const seen = new Set<string>();
	let skipped = 0;
	let truncated = false;
	let newestAdded: string | null = null;
	for (const obj of Array.isArray(objects) ? objects : []) {
		if (!obj || typeof obj !== "object") continue;
		const o = obj as Record<string, unknown>;
		if (o.type !== "indicator") continue;
		const modified = typeof o.modified === "string" ? o.modified : typeof o.created === "string" ? o.created : null;
		if (modified && (!newestAdded || modified > newestAdded)) newestAdded = modified;
		if (o.revoked === true || (o.pattern_type !== undefined && o.pattern_type !== "stix") || typeof o.pattern !== "string") {
			skipped++;
			continue;
		}
		const validUntil = iso(o.valid_until);
		if (validUntil && validUntil.getTime() <= now.getTime()) {
			skipped++;
			continue;
		}
		const found = parseStixPattern(o.pattern);
		if (!found.length) {
			skipped++;
			continue;
		}
		const description = (typeof o.name === "string" ? o.name : typeof o.description === "string" ? o.description : "").slice(0, L.description);
		for (const n of found) {
			const key = `${n.type}|${n.value}`;
			if (seen.has(key)) continue;
			if (out.length >= max) {
				truncated = true;
				break;
			}
			seen.add(key);
			out.push({ ...n, confidence: clampConfidence(o.confidence), ...(description ? { description } : {}), expiresAt: validUntil });
		}
		if (truncated) break;
	}
	return { indicators: out, skipped, truncated, newestAdded };
}

/** A STIX bundle as a whole document. */
export function parseStixBundle(text: string, now: Date, max?: number): ParseResult {
	let doc: unknown;
	try {
		doc = JSON.parse(text);
	} catch {
		return { indicators: [], skipped: 0, truncated: false };
	}
	const objects = doc && typeof doc === "object" ? (doc as Record<string, unknown>).objects : undefined;
	const { indicators, skipped, truncated } = parseStixObjects(objects, now, max);
	return { indicators, skipped, truncated };
}

// ------------------------------------------------------------ request bodies

type Result<T> = { ok: true; value: T } | { ok: false; field: string };

export type FeedInput = {
	name: string;
	kind: FeedKind;
	url: string;
	collection: string;
	/** undefined: keep the stored one; null: remove it. */
	credential?: { username?: string; password?: string; apiKey?: string } | null;
	enabled: boolean;
	enforceAtEdge: boolean;
	defaultConfidence: number;
	ttlDays: number;
	refreshMinutes: number;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const intIn = (v: unknown, min: number, max: number, fallback: number): number | null => {
	if (v === undefined || v === null || v === "") return fallback;
	return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : null;
};
const CONTROL = /[\u0000-\u001f\u007f]/;

/**
 * A feed from a request body. The URL must be https and carry no
 * credentials (it is checked again, with DNS, when fetched). A built-in feed
 * takes its URL, format and refresh from the catalogue, never the body.
 */
export function parseFeedInput(body: unknown): Result<FeedInput> {
	if (!isObject(body)) return { ok: false, field: "body" };
	if (!isFeedKind(body.kind)) return { ok: false, field: "kind" };
	const kind = body.kind;
	let url = "";
	let collection = "";
	let name = typeof body.name === "string" ? body.name.trim() : "";
	let refreshDefault = 360;
	let confidenceDefault = 50;
	if (kind === "builtin") {
		const b = BUILTIN_FEEDS.find((f) => f.key === body.collection);
		if (!b) return { ok: false, field: "collection" };
		url = b.url;
		collection = b.key;
		name = name || b.name;
		refreshDefault = b.refreshMinutes;
		confidenceDefault = b.confidence;
	} else {
		if (typeof body.url !== "string") return { ok: false, field: "url" };
		const raw = body.url.trim();
		let parsed: URL;
		try {
			parsed = new URL(raw);
		} catch {
			return { ok: false, field: "url" };
		}
		if (parsed.protocol !== "https:" || parsed.username || parsed.password || raw.length > L.url || CONTROL.test(raw)) return { ok: false, field: "url" };
		url = parsed.toString();
		if (kind === "taxii") {
			if (typeof body.collection !== "string" || !/^[A-Za-z0-9._~:-]{1,128}$/.test(body.collection.trim())) return { ok: false, field: "collection" };
			collection = body.collection.trim();
			// A TAXII API root ends in a slash.
			if (!url.endsWith("/")) url = `${url}/`;
		}
	}
	if (!name || name.length > L.name || CONTROL.test(name)) return { ok: false, field: "name" };

	let credential: FeedInput["credential"];
	if (body.credential === null) credential = null;
	else if (body.credential !== undefined) {
		if (!isObject(body.credential) || kind === "builtin") return { ok: false, field: "credential" };
		const c: { username?: string; password?: string; apiKey?: string } = {};
		for (const key of ["username", "password", "apiKey"] as const) {
			const v = body.credential[key];
			if (v === undefined || v === null || v === "") continue;
			if (typeof v !== "string" || v.length > L.credential || CONTROL.test(v)) return { ok: false, field: "credential" };
			c[key] = v;
		}
		if (c.password && !c.username) return { ok: false, field: "credential" };
		credential = Object.keys(c).length ? c : null;
	}

	const defaultConfidence = intIn(body.defaultConfidence, 0, 100, confidenceDefault);
	if (defaultConfidence === null) return { ok: false, field: "defaultConfidence" };
	const ttlDays = intIn(body.ttlDays, L.minTtlDays, L.maxTtlDays, 30);
	if (ttlDays === null) return { ok: false, field: "ttlDays" };
	const refreshMinutes = intIn(body.refreshMinutes, L.minRefreshMinutes, L.maxRefreshMinutes, refreshDefault);
	if (refreshMinutes === null) return { ok: false, field: "refreshMinutes" };
	// Spamhaus asks for at most one download a day.
	const builtin = kind === "builtin" ? BUILTIN_FEEDS.find((f) => f.key === collection) : null;
	const refresh = builtin ? Math.max(refreshMinutes, builtin.refreshMinutes) : refreshMinutes;
	if (body.enabled !== undefined && typeof body.enabled !== "boolean") return { ok: false, field: "enabled" };
	if (body.enforceAtEdge !== undefined && typeof body.enforceAtEdge !== "boolean") return { ok: false, field: "enforceAtEdge" };
	return {
		ok: true,
		value: {
			name,
			kind,
			url,
			collection,
			...(credential !== undefined ? { credential } : {}),
			enabled: body.enabled !== false,
			enforceAtEdge: body.enforceAtEdge === true,
			defaultConfidence,
			ttlDays,
			refreshMinutes: refresh,
		},
	};
}

export type ManualInput = { indicators: ParsedIndicator[]; confidence: number; description: string; expiresInDays: number | null; rejected: string[] };

/** Indicators pasted by a person: a list (array or newline text), an optional type, confidence, note and expiry. */
export function parseManualInput(body: unknown): Result<ManualInput> {
	if (!isObject(body)) return { ok: false, field: "body" };
	const raw = Array.isArray(body.values) ? body.values : typeof body.values === "string" ? body.values.split(/[\r\n,]+/) : null;
	if (!raw) return { ok: false, field: "values" };
	const values = raw.filter((v): v is string => typeof v === "string").map((v) => v.trim()).filter(Boolean);
	if (!values.length || values.length > L.manualPerRequest) return { ok: false, field: "values" };
	const type = body.type === undefined || body.type === null || body.type === "" ? null : body.type;
	if (type !== null && !isIndicatorType(type)) return { ok: false, field: "type" };
	const confidence = intIn(body.confidence, 0, 100, 75);
	if (confidence === null) return { ok: false, field: "confidence" };
	const description = body.description === undefined || body.description === null ? "" : typeof body.description === "string" ? body.description.trim() : null;
	if (description === null || description.length > L.description || CONTROL.test(description)) return { ok: false, field: "description" };
	const expiresInDays = body.expiresInDays === undefined || body.expiresInDays === null || body.expiresInDays === "" ? null : intIn(body.expiresInDays, 1, L.maxTtlDays, 30);
	if (body.expiresInDays !== undefined && body.expiresInDays !== null && body.expiresInDays !== "" && expiresInDays === null) return { ok: false, field: "expiresInDays" };
	const indicators: ParsedIndicator[] = [];
	const rejected: string[] = [];
	const seen = new Set<string>();
	for (const v of values) {
		const n = normaliseIndicator(v, type);
		if (!n) {
			rejected.push(v.slice(0, 80));
			continue;
		}
		const key = `${n.type}|${n.value}`;
		if (!seen.has(key)) {
			seen.add(key);
			indicators.push(n);
		}
	}
	if (!indicators.length) return { ok: false, field: "values" };
	return { ok: true, value: { indicators, confidence, description, expiresInDays, rejected: rejected.slice(0, 20) } };
}

/** When an indicator stops counting: the feed's own date, or its TTL from now. */
export function expiryOf(p: ParsedIndicator, ttlDays: number, now: Date): Date {
	if (p.expiresAt && p.expiresAt.getTime() > now.getTime()) return p.expiresAt;
	return new Date(now.getTime() + ttlDays * 86_400_000);
}

export const isExpired = (expiresAt: Date | null | undefined, now: Date) => !!expiresAt && expiresAt.getTime() <= now.getTime();
