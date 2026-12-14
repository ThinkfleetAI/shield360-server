import { parseAIApp, type EdgeAIAppSettings } from "@/lib/platform/edge/ai-app-settings";
// SHIELD: per-route request limits.
import { parseEdgeLimits, type EdgeLimits } from "@/lib/platform/edge/request-limits";

// SHIELD: Shield360 Edge WAF settings managed in the console (WAF & RASP →
// WAF), stored per
// environment (edge_settings.waf) and delivered to enrolled instances with
// the platform policy as edgeWaf (cli/internal/edge/platform_waf.go). Every
// value is checked here as strictly as Edge checks it, so what is saved is
// what Edge applies. Browser-safe: the console uses it to check input too;
// the policy section is rendered by waf-policy.ts on the server.

export const EDGE_WAF_MODES = ["monitor", "block"] as const;
export type EdgeWafMode = (typeof EDGE_WAF_MODES)[number];
/** What happens to a client: report, the browser check, or block (cli/internal/edge/protect_config.go validClientAction). */
export const EDGE_CLIENT_ACTIONS = ["monitor", "challenge", "block"] as const;
export type EdgeClientAction = (typeof EDGE_CLIENT_ACTIONS)[number];

/** A route's overrides. null keeps the instance's own file. */
export type EdgeWafRouteSettings = {
	enabled: boolean | null;
	mode: EdgeWafMode | null;
	paranoiaLevel: number | null;
	inboundThreshold: number | null;
	/** Requests a second per client IP (burst: bucket size); null keeps the instance's. 0 turns it off. */
	rateLimit: EdgeRateLimit | null;
	/** SHIELD: AI app firewall — named routes only; never in defaults. */
	aiApp: EdgeAIAppSettings | null;
	/** SHIELD: AI attack agents (cli/internal/edge/agents.go): the LLM tripwire and deter. */
	aiAgents: EdgeAIAgentsSettings | null;
	/** SHIELD: visitor identity (cli/internal/edge/identity.go): the s360_sid security session cookie. */
	securityCookie: boolean | null;
	/** SHIELD: per-route exemptions (cli/internal/edge/route_exemptions.go): automatic actions set to monitor or off on this route. */
	exemptions?: EdgeRouteExemptions | null;
	/** SHIELD: trusted device keys (cli/internal/edge/devices.go): off, optional or required; null keeps the file's. */
	devices?: EdgeDeviceMode | null;
	/** With devices required: the path prefixes that refuse unsigned requests (null or empty: the whole route). */
	devicePaths?: string[] | null;
};

/** SHIELD: per-route exemptions — each null keeps the instance's file and the global settings. */
export const EDGE_EXEMPTION_KINDS = ["decoys", "ipBan", "honeypots", "reputation"] as const;
export type EdgeExemptionKind = (typeof EDGE_EXEMPTION_KINDS)[number];
export const EDGE_EXEMPTION_MODES = ["monitor", "off"] as const;
export type EdgeExemptionMode = (typeof EDGE_EXEMPTION_MODES)[number];
export type EdgeRouteExemptions = Record<EdgeExemptionKind, EdgeExemptionMode | null>;

/** SHIELD: trusted device keys — a route's device mode (cli/internal/edge/devices.go). */
export const EDGE_DEVICE_MODES = ["off", "optional", "required"] as const;
export type EdgeDeviceMode = (typeof EDGE_DEVICE_MODES)[number];
export const MAX_EDGE_DEVICE_PATHS = 50;

/**
 * SHIELD: AI attack agents (cli/internal/edge/agents.go PlatformAIAgents).
 * null keeps the instance's own file. The tripwire places text only an LLM
 * agent acts on in the route's HTML (off by default); deter answers a marked
 * agent 429 with a long Retry-After instead of 403, on routes in block mode.
 */
export type EdgeAIAgentsSettings = { tripwire: boolean | null; deter: boolean | null; retryAfterSeconds: number | null; behaviorBlock?: boolean | null };
export const EDGE_AGENT_RETRY_AFTER = { min: 60, max: 86400, default: 300 } as const;

export type EdgeRateLimit = { requestsPerSecond: number; burst: number };

/** Decoys: a client that requests one is marked suspicious for the TTL. */
export type EdgeDeception = {
	action: EdgeClientAction | null;
	ttlMinutes: number | null;
	/** Added to each instance's own decoy paths. */
	paths: string[];
};

/** The automatic IP ban: `threshold` findings within the window ban a client for `banMinutes`. */
export type EdgeReputation = { threshold: number; windowMinutes: number; banMinutes: number; action: EdgeClientAction };

/** A threat list: one IP or CIDR per line, fetched over HTTPS from a public address. */
export type EdgeFeed = { name: string; url: string; action: EdgeClientAction; refreshHours: number };

/**
 * SHIELD: search engine crawler verification and browser check paths
 * (cli/internal/edge/bots.go, challenge.go). null keeps each instance's own.
 */
export type EdgeBots = {
	verify: boolean | null;
	fakeAction: EdgeClientAction | null;
	/** Paths every client passes the browser check for, by route name ("*": every route without its own entry). */
	challengePaths: Record<string, string[]>;
};

/**
 * SHIELD: country and network owner rules (cli/internal/edge/geo.go). Edge
 * reads the database itself: DB-IP Lite (no account) or MaxMind GeoLite2
 * (account ID here, license key only in Edge's environment).
 */
export const EDGE_GEO_SOURCES = ["off", "dbip", "maxmind"] as const;
export type EdgeGeoSource = (typeof EDGE_GEO_SOURCES)[number];
export const EDGE_GEO_ACTIONS = ["allow", "monitor", "challenge", "block"] as const;
export type EdgeGeoAction = (typeof EDGE_GEO_ACTIONS)[number];
export type EdgeGeoRule = {
	action: EdgeGeoAction;
	/** ISO 3166 two-letter codes, upper case. */
	countries: string[];
	/** Network owner numbers (AS15169 is 15169). */
	asns: number[];
	/** Matches every client in none of the listed countries and networks. */
	except: boolean;
	/** Route names; empty for every route. */
	routes: string[];
};
export type EdgeGeo = {
	/** null keeps each instance's own. */
	source: EdgeGeoSource | null;
	maxmindAccountId: string | null;
	/** null keeps each instance's own rules; [] clears them. */
	rules: EdgeGeoRule[] | null;
};
export const MAX_EDGE_GEO_RULES = 100;
const MAX_GEO_COUNTRIES = 300;
const MAX_GEO_ASNS = 1000;
const COUNTRY = /^[A-Z]{2}$/;
const ASN_TOKEN = /^AS([1-9]\d{0,9})$/i;
const MAXMIND_ID = /^\d{1,12}$/;

export type EdgeWafExclusion = {
	/** A route name, or "*" for every route. */
	route: string;
	rules: number[];
	pathPrefix?: string;
	methods?: string[];
	targets?: string[];
	/** Why it exists (shown in the console, not sent to Edge). */
	note?: string;
};

export type EdgeWafSettings = {
	defaults: EdgeWafRouteSettings;
	routes: Record<string, EdgeWafRouteSettings>;
	exclusions: EdgeWafExclusion[];
	/** Rule pack ids that are on. */
	rulePacks: string[];
	access: { allow: string[]; deny: string[] };
	// SHIELD: blocking controls (cli/internal/edge/platform_protect.go).
	deception: EdgeDeception;
	/** null keeps each instance's own setting. */
	reputation: EdgeReputation | null;
	feeds: EdgeFeed[];
	bots: EdgeBots;
	geo: EdgeGeo;
	/** SHIELD: virtual patching — the environment's own approved packs (patch-feed/org-patches.ts), set only as the policy is served (rules/serve.ts); never stored. */
	envPacks?: { id: string; rules: string[] }[];
	/** SHIELD: virtual patching — pack modes from the rule set (rules/compile.ts applyEdge), set only as the policy is served; never stored. */
	packModes?: Record<string, "monitor" | "block">;
	/** SHIELD: per-route request limits (request-limits.ts), by route name ("*": every app route). Absent: none. */
	limits?: EdgeLimits;
};

/** A virtual patch for Edge. title/description come with feed packs; bundled ones use EDGE_WAF_PACK_TITLES. */
export type EdgeRulePack = { id: string; cve: string; rules: string[]; title?: string; description?: string };

// SHIELD: virtual patching — the pack catalog is bundled plus the CVE
// protection feed (lib/security/patch-feed/effective.ts getEdgeRulePacks).
// Settings hold pack ids in Edge's id format; the settings route refuses an
// id the catalog does not have, and the policy (waf-policy.ts) sends only
// packs in the catalog, so a withdrawn pack id left in settings is inert
// rather than making the stored settings unreadable.
export const MAX_EDGE_RULE_PACKS = 200;
const PACK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const MAX_EDGE_WAF_ROUTES = 64;
export const MAX_EDGE_WAF_EXCLUSIONS = 500;
export const MAX_EDGE_WAF_CIDRS = 5000;
export const MAX_EDGE_DECOYS = 100;
export const MAX_EDGE_FEEDS = 20;
export const MAX_EDGE_CHALLENGE_PATHS = 50;
/** Where Edge's check page posts its answer; never a challenge path itself. */
export const EDGE_CHALLENGE_ANSWER_PATH = "/.well-known/shield360-challenge";

/** Threat lists offered with one click; any other HTTPS list can be added. */
export const EDGE_FEED_PRESETS: EdgeFeed[] = [
	{ name: "spamhaus-drop", url: "https://www.spamhaus.org/drop/drop.txt", action: "block", refreshHours: 12 },
	{ name: "spamhaus-dropv6", url: "https://www.spamhaus.org/drop/dropv6.txt", action: "block", refreshHours: 12 },
	{ name: "tor-exits", url: "https://check.torproject.org/torbulkexitlist", action: "monitor", refreshHours: 6 },
];
const MAX_RULES_PER_EXCLUSION = 50;
const MAX_TARGETS = 32;
const MAX_NOTE = 200;

const ROUTE = /^(\*|[a-z0-9][a-z0-9_-]{0,31})$/; // Edge route names (cli/internal/edge/config.go)
// The same checks as Edge (cli/internal/edge/protect_config.go).
const TARGET = /^(ARGS|ARGS_NAMES|ARGS_GET|ARGS_POST|REQUEST_COOKIES|REQUEST_COOKIES_NAMES|REQUEST_HEADERS|REQUEST_HEADERS_NAMES|FILES|XML)(:[A-Za-z0-9_.\-[\]]{1,128})?$/;
const PATH = /^\/[A-Za-z0-9._~!$&()*+,;=:@%/-]*$/;
const METHOD = /^[A-Z]{3,10}$/;

/**
 * A route's own settings when they reach Edge: a route with any value replaces
 * the defaults whole (cli/internal/edge/platform_waf.go effectiveWAF, and
 * waf-policy.ts drops an entry with none), so nothing merges field by field.
 */
export function routeWafOverride(settings: Pick<EdgeWafSettings, "routes">, route: string): EdgeWafRouteSettings | null {
	const own = settings.routes[route];
	return own && Object.values(own).some((v) => v !== null) ? own : null;
}

export const emptyRouteSettings = (): EdgeWafRouteSettings => ({ enabled: null, mode: null, paranoiaLevel: null, inboundThreshold: null, rateLimit: null, aiApp: null, aiAgents: null, securityCookie: null, devices: null, devicePaths: null, exemptions: null });

export const emptyEdgeWaf = (): EdgeWafSettings => ({
	defaults: emptyRouteSettings(),
	routes: {},
	exclusions: [],
	rulePacks: [],
	access: { allow: [], deny: [] },
	deception: { action: null, ttlMinutes: null, paths: [] },
	reputation: null,
	feeds: [],
	bots: { verify: null, fakeAction: null, challengePaths: {} },
	geo: { source: null, maxmindAccountId: null, rules: null },
});

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

const IPV4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;

function ipFamily(addr: string): 0 | 4 | 6 {
	if (IPV4.test(addr)) return 4;
	if (!addr.includes(":") || !/^[0-9A-Fa-f:.]+$/.test(addr)) return 0;
	const groups = addr.split("::");
	if (groups.length > 2) return 0;
	const parts = (g: string) => (g === "" ? [] : g.split(":"));
	const head = parts(groups[0]);
	const tail = groups.length === 2 ? parts(groups[1]) : [];
	const all = [...head, ...tail];
	let words = 0;
	for (let i = 0; i < all.length; i++) {
		const p = all[i];
		if (i === all.length - 1 && p.includes(".")) {
			if (!IPV4.test(p)) return 0;
			words += 2;
		} else if (/^[0-9A-Fa-f]{1,4}$/.test(p)) {
			words += 1;
		} else {
			return 0;
		}
	}
	if (groups.length === 2 ? words > 7 : words !== 8) return 0;
	return 6;
}

/** An IP address or a CIDR. */
export function isAddressOrCidr(value: string): boolean {
	const [addr, len, extra] = value.split("/");
	if (extra !== undefined) return false;
	const family = ipFamily(addr);
	if (!family) return false;
	if (len === undefined) return true;
	if (!/^\d{1,3}$/.test(len)) return false;
	return Number(len) <= (family === 4 ? 32 : 128);
}

function parseRouteSettings(v: unknown): EdgeWafRouteSettings | null {
	if (!isObject(v)) return null;
	const out = emptyRouteSettings();
	if (v.enabled !== undefined && v.enabled !== null) {
		if (typeof v.enabled !== "boolean") return null;
		out.enabled = v.enabled;
	}
	if (v.mode !== undefined && v.mode !== null) {
		if (!(EDGE_WAF_MODES as readonly unknown[]).includes(v.mode)) return null;
		out.mode = v.mode as EdgeWafMode;
	}
	if (v.paranoiaLevel !== undefined && v.paranoiaLevel !== null) {
		if (!Number.isInteger(v.paranoiaLevel) || (v.paranoiaLevel as number) < 1 || (v.paranoiaLevel as number) > 4) return null;
		out.paranoiaLevel = v.paranoiaLevel as number;
	}
	if (v.inboundThreshold !== undefined && v.inboundThreshold !== null) {
		const t = v.inboundThreshold as number;
		if (!Number.isInteger(t) || t < 1 || t > 1000) return null;
		out.inboundThreshold = t;
	}
	if (v.rateLimit !== undefined && v.rateLimit !== null) {
		const r = parseRateLimit(v.rateLimit);
		if (!r) return null;
		out.rateLimit = r;
	}
	if (v.aiApp !== undefined && v.aiApp !== null) {
		const a = parseAIApp(v.aiApp);
		if (!a) return null;
		out.aiApp = a;
	}
	if (v.aiAgents !== undefined && v.aiAgents !== null) {
		const a = parseAIAgents(v.aiAgents);
		if (!a) return null;
		out.aiAgents = a;
	}
	if (v.securityCookie !== undefined && v.securityCookie !== null) {
		if (typeof v.securityCookie !== "boolean") return null;
		out.securityCookie = v.securityCookie;
	}
	// SHIELD: per-route exemptions — checked as Edge checks them (cli/internal/edge/route_exemptions.go).
	if (v.exemptions !== undefined && v.exemptions !== null) {
		const e = parseExemptions(v.exemptions);
		if (e === undefined) return null;
		out.exemptions = e;
	}
	// SHIELD: trusted device keys — checked as Edge checks it (cli/internal/edge/devices.go effectiveDevices).
	if (v.devices !== undefined && v.devices !== null) {
		if (!(EDGE_DEVICE_MODES as readonly unknown[]).includes(v.devices)) return null;
		out.devices = v.devices as EdgeDeviceMode;
	}
	if (v.devicePaths !== undefined && v.devicePaths !== null) {
		const paths = parseDevicePaths(v.devicePaths);
		if (!paths || (paths.length > 0 && out.devices !== "required")) return null;
		out.devicePaths = paths.length ? paths : null;
	}
	return out;
}

/** SHIELD: per-route exemptions — undefined when malformed, null when nothing is set. */
export function parseExemptions(v: unknown): EdgeRouteExemptions | null | undefined {
	if (!isObject(v)) return undefined;
	const out: EdgeRouteExemptions = { decoys: null, ipBan: null, honeypots: null, reputation: null };
	for (const key of Object.keys(v)) if (!(EDGE_EXEMPTION_KINDS as readonly string[]).includes(key)) return undefined;
	for (const kind of EDGE_EXEMPTION_KINDS) {
		const m = v[kind];
		if (m === undefined || m === null) continue;
		if (!(EDGE_EXEMPTION_MODES as readonly unknown[]).includes(m)) return undefined;
		out[kind] = m as EdgeExemptionMode;
	}
	return Object.values(out).every((x) => x === null) ? null : out;
}

/** SHIELD: trusted device keys — path prefixes, each starting with "/" (cli/internal/edge/devices.go validDevicePaths). */
export function parseDevicePaths(v: unknown): string[] | null {
	if (!Array.isArray(v) || v.length > MAX_EDGE_DEVICE_PATHS) return null;
	for (const p of v) if (typeof p !== "string" || p.length > 512 || !PATH.test(p)) return null;
	return v as string[];
}

/** SHIELD: AI attack agents — checked as Edge checks it (cli/internal/edge/agents.go effectiveAgents). */
export function parseAIAgents(v: unknown): EdgeAIAgentsSettings | null {
	if (!isObject(v)) return null;
	const out: EdgeAIAgentsSettings = { tripwire: null, deter: null, retryAfterSeconds: null, behaviorBlock: null };
	// SHIELD: behaviorBlock — behavior marks alone refuse only when on (Edge default off).
	for (const key of ["tripwire", "deter", "behaviorBlock"] as const) {
		const b = v[key];
		if (b === undefined || b === null) continue;
		if (typeof b !== "boolean") return null;
		out[key] = b;
	}
	if (v.retryAfterSeconds !== undefined && v.retryAfterSeconds !== null) {
		if (!isInt(v.retryAfterSeconds, EDGE_AGENT_RETRY_AFTER.min, EDGE_AGENT_RETRY_AFTER.max)) return null;
		out.retryAfterSeconds = v.retryAfterSeconds;
	}
	return Object.values(out).every((x) => x === null) ? null : out;
}

const isInt = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const isMode = (v: unknown): v is EdgeWafMode => (EDGE_WAF_MODES as readonly unknown[]).includes(v);
const isClientAction = (v: unknown): v is EdgeClientAction => (EDGE_CLIENT_ACTIONS as readonly unknown[]).includes(v);

function parseRateLimit(v: unknown): EdgeRateLimit | null {
	if (!isObject(v)) return null;
	const rps = v.requestsPerSecond;
	if (typeof rps !== "number" || !Number.isFinite(rps) || rps < 0 || rps > 100_000) return null;
	const burst = v.burst === undefined ? 0 : v.burst;
	if (!isInt(burst, 0, 1_000_000)) return null;
	return { requestsPerSecond: rps, burst };
}

/** A decoy path: starts with /, is not / alone, no query, fragment or spaces (as Edge checks). */
export const isDecoyPath = (p: string) => p.length <= 256 && p.startsWith("/") && p !== "/" && !/[?#\s]/.test(p);
const FEED_NAME = /^[a-z0-9][a-z0-9_-]{0,63}$/;

function parseDeception(v: unknown): EdgeDeception | null {
	if (!isObject(v)) return null;
	const out: EdgeDeception = { action: null, ttlMinutes: null, paths: [] };
	if (v.action !== undefined && v.action !== null) {
		if (!isClientAction(v.action)) return null;
		out.action = v.action;
	}
	if (v.ttlMinutes !== undefined && v.ttlMinutes !== null) {
		if (!isInt(v.ttlMinutes, 1, 7 * 24 * 60)) return null;
		out.ttlMinutes = v.ttlMinutes;
	}
	const paths = parseStrings(v.paths, MAX_EDGE_DECOYS, isDecoyPath);
	if (!paths) return null;
	out.paths = paths;
	return out;
}

function parseReputation(v: unknown): EdgeReputation | null | undefined {
	if (v === null) return null;
	if (!isObject(v)) return undefined;
	if (!isInt(v.threshold, 0, 10_000) || !isInt(v.windowMinutes, 1, 24 * 60) || !isInt(v.banMinutes, 1, 30 * 24 * 60) || !isClientAction(v.action)) return undefined;
	return { threshold: v.threshold, windowMinutes: v.windowMinutes, banMinutes: v.banMinutes, action: v.action };
}

export function parseFeed(v: unknown): EdgeFeed | null {
	if (!isObject(v)) return null;
	if (typeof v.name !== "string" || !FEED_NAME.test(v.name)) return null;
	if (typeof v.url !== "string" || v.url.length > 2048) return null;
	let url: URL;
	try {
		url = new URL(v.url);
	} catch {
		return null;
	}
	if (url.protocol !== "https:" || url.username || url.password) return null;
	if (!isClientAction(v.action) || !isInt(v.refreshHours, 1, 7 * 24)) return null;
	return { name: v.name, url: v.url, action: v.action, refreshHours: v.refreshHours };
}

/** A browser check path: a path prefix as Edge checks it, not the check's own answer path. */
export const isChallengePath = (p: string) => p.length <= 256 && PATH.test(p) && !p.startsWith(EDGE_CHALLENGE_ANSWER_PATH);

function parseBots(v: unknown): EdgeBots | null {
	if (!isObject(v)) return null;
	const out: EdgeBots = { verify: null, fakeAction: null, challengePaths: {} };
	if (v.verify !== undefined && v.verify !== null) {
		if (typeof v.verify !== "boolean") return null;
		out.verify = v.verify;
	}
	if (v.fakeAction !== undefined && v.fakeAction !== null) {
		if (!isClientAction(v.fakeAction)) return null;
		out.fakeAction = v.fakeAction;
	}
	if (v.challengePaths !== undefined) {
		if (!isObject(v.challengePaths) || Object.keys(v.challengePaths).length > MAX_EDGE_WAF_ROUTES + 1) return null;
		for (const [route, paths] of Object.entries(v.challengePaths)) {
			if (!ROUTE.test(route)) return null;
			const list = parseStrings(paths, MAX_EDGE_CHALLENGE_PATHS, isChallengePath);
			if (!list) return null;
			if (list.length) out.challengePaths[route] = list;
		}
	}
	return out;
}

/** Challenge paths as text, one per line: "/login" for every route, "web /login" for one route. */
export function challengePathsToText(paths: Record<string, string[]>): string {
	return Object.entries(paths)
		.flatMap(([route, list]) => list.map((p) => (route === "*" ? p : `${route} ${p}`)))
		.join("\n");
}

/** The text back to challenge paths, or the first line that is not valid. */
export function challengePathsFromText(text: string): { paths: Record<string, string[]> } | { invalid: string } {
	const paths: Record<string, string[]> = {};
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		const parts = line.split(/\s+/);
		const [route, path] = parts.length === 1 ? ["*", parts[0]] : parts.length === 2 ? [parts[0], parts[1]] : ["", ""];
		if (!ROUTE.test(route) || !isChallengePath(path)) return { invalid: line };
		const list = (paths[route] ??= []);
		if (!list.includes(path)) list.push(path);
		if (list.length > MAX_EDGE_CHALLENGE_PATHS) return { invalid: line };
	}
	return { paths };
}

const isAsn = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 4294967295;

function parseGeoRule(v: unknown): EdgeGeoRule | null {
	if (!isObject(v)) return null;
	if (!(EDGE_GEO_ACTIONS as readonly unknown[]).includes(v.action)) return null;
	const countries = parseStrings(v.countries, MAX_GEO_COUNTRIES, (s) => COUNTRY.test(s), (s) => s.toUpperCase());
	const routes = parseStrings(v.routes, MAX_EDGE_WAF_ROUTES, (s) => s !== "*" && ROUTE.test(s));
	if (!countries || !routes) return null;
	const asns: number[] = [];
	if (v.asns !== undefined) {
		if (!Array.isArray(v.asns) || v.asns.length > MAX_GEO_ASNS || !v.asns.every(isAsn)) return null;
		for (const a of v.asns) if (!asns.includes(a)) asns.push(a);
	}
	if (!countries.length && !asns.length) return null;
	if (v.except !== undefined && typeof v.except !== "boolean") return null;
	return { action: v.action as EdgeGeoAction, countries, asns, except: v.except === true, routes };
}

function parseGeo(v: unknown): EdgeGeo | null {
	if (!isObject(v)) return null;
	const out: EdgeGeo = { source: null, maxmindAccountId: null, rules: null };
	if (v.source !== undefined && v.source !== null) {
		if (!(EDGE_GEO_SOURCES as readonly unknown[]).includes(v.source)) return null;
		out.source = v.source as EdgeGeoSource;
	}
	if (v.maxmindAccountId !== undefined && v.maxmindAccountId !== null && v.maxmindAccountId !== "") {
		if (typeof v.maxmindAccountId !== "string" || !MAXMIND_ID.test(v.maxmindAccountId)) return null;
		out.maxmindAccountId = v.maxmindAccountId;
	}
	if (out.source === "maxmind" && !out.maxmindAccountId) return null;
	if (v.rules !== undefined && v.rules !== null) {
		if (!Array.isArray(v.rules) || v.rules.length > MAX_EDGE_GEO_RULES) return null;
		const rules: EdgeGeoRule[] = [];
		for (const r of v.rules) {
			const rule = parseGeoRule(r);
			if (!rule) return null;
			rules.push(rule);
		}
		out.rules = rules;
	}
	return out;
}

/**
 * Geo rules as text, one per line: "[route,route:] action [except] CODES",
 * where a code is a country (US) or a network owner (AS15169). For example
 * "block KP IR", "web: challenge except US CA", "allow AS64500".
 */
export function geoRulesToText(rules: EdgeGeoRule[] | null): string {
	return (rules ?? [])
		.map((r) =>
			[r.routes.length ? `${r.routes.join(",")}:` : "", r.action, r.except ? "except" : "", ...r.countries, ...r.asns.map((a) => `AS${a}`)].filter(Boolean).join(" "),
		)
		.join("\n");
}

/** The text back to rules (null when empty), or the first line that is not valid. */
export function geoRulesFromText(text: string): { rules: EdgeGeoRule[] | null } | { invalid: string } {
	const rules: EdgeGeoRule[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.trim();
		if (!line) continue;
		let rest = line;
		let routes: string[] = [];
		const colon = rest.indexOf(":");
		if (colon >= 0) {
			routes = rest.slice(0, colon).split(",").map((s) => s.trim()).filter(Boolean);
			rest = rest.slice(colon + 1);
		}
		const tokens = rest.trim().split(/\s+/).filter(Boolean);
		const action = (tokens.shift() ?? "").toLowerCase();
		const except = tokens[0]?.toLowerCase() === "except";
		if (except) tokens.shift();
		const countries: string[] = [];
		const asns: number[] = [];
		for (const t of tokens) {
			const asn = ASN_TOKEN.exec(t);
			if (asn) asns.push(Number(asn[1]));
			else countries.push(t.toUpperCase());
		}
		const rule = parseGeoRule({ action, countries, asns, except, routes });
		if (!rule || (colon >= 0 && !routes.length) || rules.length >= MAX_EDGE_GEO_RULES) return { invalid: line };
		rules.push(rule);
	}
	return { rules: rules.length ? rules : null };
}

function parseStrings(v: unknown, max: number, ok: (s: string) => boolean, map: (s: string) => string = (s) => s): string[] | null {
	if (v === undefined) return [];
	if (!Array.isArray(v) || v.length > max) return null;
	const out: string[] = [];
	for (const item of v) {
		if (typeof item !== "string") return null;
		const s = map(item.trim());
		if (!ok(s)) return null;
		if (!out.includes(s)) out.push(s);
	}
	return out;
}

export function parseExclusion(v: unknown): EdgeWafExclusion | null {
	if (!isObject(v)) return null;
	if (typeof v.route !== "string" || !ROUTE.test(v.route)) return null;
	if (!Array.isArray(v.rules) || v.rules.length === 0 || v.rules.length > MAX_RULES_PER_EXCLUSION) return null;
	const rules: number[] = [];
	for (const r of v.rules) {
		if (!Number.isInteger(r) || r <= 0 || r > 99_999_999) return null;
		if (!rules.includes(r)) rules.push(r);
	}
	const out: EdgeWafExclusion = { route: v.route, rules };
	if (v.pathPrefix !== undefined && v.pathPrefix !== "") {
		if (typeof v.pathPrefix !== "string" || v.pathPrefix.length > 512 || !PATH.test(v.pathPrefix)) return null;
		out.pathPrefix = v.pathPrefix;
	}
	const methods = parseStrings(v.methods, 10, (s) => METHOD.test(s), (s) => s.toUpperCase());
	const targets = parseStrings(v.targets, MAX_TARGETS, (s) => TARGET.test(s));
	if (!methods || !targets) return null;
	if (methods.length) out.methods = methods;
	if (targets.length) out.targets = targets;
	if (v.note !== undefined && v.note !== "") {
		if (typeof v.note !== "string") return null;
		out.note = v.note.trim().slice(0, MAX_NOTE);
	}
	return out;
}

/** A WAF settings body, or null when anything in it is malformed. */
export function parseEdgeWaf(v: unknown): EdgeWafSettings | null {
	if (!isObject(v)) return null;
	const out = emptyEdgeWaf();
	if (v.defaults !== undefined) {
		const d = parseRouteSettings(v.defaults);
		// Edge applies AI app settings to named routes only.
		if (!d || d.aiApp) return null;
		out.defaults = d;
	}
	if (v.routes !== undefined) {
		if (!isObject(v.routes) || Object.keys(v.routes).length > MAX_EDGE_WAF_ROUTES) return null;
		for (const [name, value] of Object.entries(v.routes)) {
			if (name === "*" || !ROUTE.test(name)) return null;
			const r = parseRouteSettings(value);
			if (!r) return null;
			out.routes[name] = r;
		}
	}
	if (v.exclusions !== undefined) {
		if (!Array.isArray(v.exclusions) || v.exclusions.length > MAX_EDGE_WAF_EXCLUSIONS) return null;
		for (const e of v.exclusions) {
			const x = parseExclusion(e);
			if (!x) return null;
			out.exclusions.push(x);
		}
	}
	const packs = parseStrings(v.rulePacks, MAX_EDGE_RULE_PACKS, (s) => PACK_ID.test(s));
	if (!packs) return null;
	out.rulePacks = packs;
	if (v.access !== undefined) {
		if (!isObject(v.access)) return null;
		const allow = parseStrings(v.access.allow, MAX_EDGE_WAF_CIDRS, isAddressOrCidr);
		const deny = parseStrings(v.access.deny, MAX_EDGE_WAF_CIDRS, isAddressOrCidr);
		if (!allow || !deny) return null;
		out.access = { allow, deny };
	}
	if (v.deception !== undefined) {
		const d = parseDeception(v.deception);
		if (!d) return null;
		out.deception = d;
	}
	if (v.reputation !== undefined) {
		const r = parseReputation(v.reputation);
		if (r === undefined) return null;
		out.reputation = r;
	}
	if (v.feeds !== undefined) {
		if (!Array.isArray(v.feeds) || v.feeds.length > MAX_EDGE_FEEDS) return null;
		const names = new Set<string>();
		for (const f of v.feeds) {
			const feed = parseFeed(f);
			if (!feed || names.has(feed.name)) return null;
			names.add(feed.name);
			out.feeds.push(feed);
		}
	}
	if (v.bots !== undefined) {
		const b = parseBots(v.bots);
		if (!b) return null;
		out.bots = b;
	}
	if (v.geo !== undefined) {
		const g = parseGeo(v.geo);
		if (!g) return null;
		out.geo = g;
	}
	// SHIELD: per-route request limits — checked as Edge checks them (cli/internal/edge/request_limits.go).
	if (v.limits !== undefined && v.limits !== null) {
		const l = parseEdgeLimits(v.limits);
		if (!l) return null;
		if (Object.keys(l).length) out.limits = l;
	}
	return out;
}

/** Stored JSON back to settings; anything unreadable is dropped, never thrown. */
export function readStoredEdgeWaf(stored: unknown): EdgeWafSettings {
	return parseEdgeWaf(stored) ?? emptyEdgeWaf();
}
