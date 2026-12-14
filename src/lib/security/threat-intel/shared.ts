// SHIELD: threat intel — what the server and the screens share: indicator and
// feed kinds, the built-in free feeds, limits and the shapes the routes
// return. Client-safe: no server imports.
//
// An indicator of compromise (IOC) is an address, a network, a domain, a URL
// or a file hash someone says is bad, with how sure they are (confidence
// 0-100), where it came from (a feed or "manual") and when it stops counting
// (expiry). Indicators come from:
//
//   taxii    a TAXII 2.1 collection (STIX 2.1 indicator objects)
//   csv/txt  a list at an https URL: one value per line, or a CSV with a
//            value column (and optional type, confidence, description)
//   jsonl    JSON lines with a cidr / ip / value field (Spamhaus DROP)
//   builtin  one of the free feeds below, whose terms allow commercial use
//   manual   pasted by a person
//
// Matching (match.ts) is done in memory against bounded recent aggregates of
// the environment's own traffic; IP and network indicators of a feed marked
// "enforce at Edge" also join Edge's deny list as the policy is served.

export { THREAT_INTEL_PATH } from "@/lib/security/automation/links";
export const THREAT_INTEL_API = "/api/security/threat-intel";

export const INDICATOR_TYPES = ["ip", "cidr", "domain", "url", "md5", "sha1", "sha256"] as const;
export type IndicatorType = (typeof INDICATOR_TYPES)[number];
export const isIndicatorType = (v: unknown): v is IndicatorType => typeof v === "string" && (INDICATOR_TYPES as readonly string[]).includes(v);

export const FEED_KINDS = ["taxii", "csv", "txt", "jsonl", "builtin"] as const;
export type FeedKind = (typeof FEED_KINDS)[number];
export const isFeedKind = (v: unknown): v is FeedKind => typeof v === "string" && (FEED_KINDS as readonly string[]).includes(v);

/** Where in the environment's own data an indicator was seen. */
export const MATCH_FIELDS = ["edge_client", "edge_network", "edge_host", "egress_domain", "lookup"] as const;
export type MatchField = (typeof MATCH_FIELDS)[number];

export type BuiltinFeed = {
	key: string;
	name: string;
	url: string;
	format: "txt" | "jsonl";
	confidence: number;
	refreshMinutes: number;
	/** The license or terms that let a commercial product use it, in short. */
	license: string;
	termsUrl: string;
};

/**
 * Free feeds whose terms allow commercial use, checked 2026-11-18. Feeds that
 * need a paid subscription for commercial use (abuse.ch URLhaus and ThreatFox,
 * Spamhaus DBL/ZEN) are deliberately left out. Spamhaus asks for at most one
 * download a day and credit to the Spamhaus Project; the refresh is set so.
 */
export const BUILTIN_FEEDS: readonly BuiltinFeed[] = Object.freeze([
	{
		key: "feodo_recommended",
		name: "abuse.ch Feodo Tracker (botnet C2, recommended)",
		url: "https://feodotracker.abuse.ch/downloads/ipblocklist_recommended.txt",
		format: "txt",
		confidence: 85,
		refreshMinutes: 360,
		license: "CC0 — free for commercial and non-commercial use (abuse.ch terms of use, section 3.4)",
		termsUrl: "https://abuse.ch/terms-of-use/",
	},
	{
		key: "spamhaus_drop_v4",
		name: "Spamhaus DROP (IPv4)",
		url: "https://www.spamhaus.org/drop/drop_v4.json",
		format: "jsonl",
		confidence: 90,
		refreshMinutes: 1440,
		license: "Free for any use; credit the Spamhaus Project; download at most once a day",
		termsUrl: "https://www.spamhaus.org/blocklists/do-not-route-or-peer/",
	},
	{
		key: "spamhaus_drop_v6",
		name: "Spamhaus DROP (IPv6)",
		url: "https://www.spamhaus.org/drop/drop_v6.json",
		format: "jsonl",
		confidence: 90,
		refreshMinutes: 1440,
		license: "Free for any use; credit the Spamhaus Project; download at most once a day",
		termsUrl: "https://www.spamhaus.org/blocklists/do-not-route-or-peer/",
	},
]);

export const builtinFeed = (key: string) => BUILTIN_FEEDS.find((f) => f.key === key) ?? null;

export const THREAT_INTEL_LIMITS = {
	name: 120,
	description: 300,
	url: 2048,
	collection: 128,
	credential: 512,
	feedsPerEnvironment: 25,
	/** Indicators kept from one feed; the rest of a larger feed is dropped (newest first for TAXII). */
	indicatorsPerFeed: 50_000,
	/** Indicators one paste may add. */
	manualPerRequest: 1000,
	manualPerEnvironment: 10_000,
	/** A feed body larger than this is refused. */
	maxFeedBytes: 8 * 1024 * 1024,
	fetchTimeoutMs: 20_000,
	/** TAXII pages read in one refresh. */
	taxiiPages: 20,
	minRefreshMinutes: 60,
	maxRefreshMinutes: 7 * 24 * 60,
	minTtlDays: 1,
	maxTtlDays: 365,
	/** IP and network indicators sent to Edge's deny list, highest confidence first. */
	edgeEntries: 2000,
	/** Edge only takes indicators at least this sure. */
	edgeMinConfidence: 70,
	/** Matching reads this far back. */
	matchWindowMinutes: 15,
	/** Distinct values read per kind in one match pass. */
	matchValues: 5000,
	/** A match raises an alert at most once per indicator and place in this many hours. */
	alertEveryHours: 24,
	matchesListed: 200,
	indicatorsListed: 200,
	retentionDays: 90,
} as const;

export type FeedView = {
	id: string;
	name: string;
	kind: FeedKind;
	url: string;
	collection: string;
	hasCredential: boolean;
	enabled: boolean;
	enforceAtEdge: boolean;
	defaultConfidence: number;
	ttlDays: number;
	refreshMinutes: number;
	lastFetchedAt: string | null;
	lastStatus: string;
	lastError: string | null;
	indicatorCount: number;
	license: string | null;
};

export type IndicatorView = {
	id: string;
	type: IndicatorType;
	value: string;
	confidence: number;
	source: string;
	description: string;
	lastSeenAt: string;
	expiresAt: string | null;
	manual: boolean;
};

export type MatchView = {
	id: string;
	indicatorId: string;
	type: IndicatorType;
	value: string;
	field: MatchField;
	confidence: number;
	source: string;
	count: number;
	firstAt: string;
	lastAt: string;
};

/** SHIELD: threat intel outcome-first — what in the environment was involved in a match. */
export const INVOLVED_KINDS = ["app", "agent", "computer"] as const;
export type InvolvedKind = (typeof INVOLVED_KINDS)[number];
export const isInvolvedKind = (v: unknown): v is InvolvedKind => typeof v === "string" && (INVOLVED_KINDS as readonly string[]).includes(v);

/** The windows "Seen in your traffic" counts matches over, in days. */
export const ACTIVITY_WINDOWS = [1, 7, 30] as const;

/**
 * One indicator seen in the environment's traffic, with the detection it
 * raised (an alert: its detail page), what was involved and whether it was
 * stopped, as the match pass recorded them on that detection. `blocked` is
 * null when nothing says (an older detection, or a place that cannot block).
 */
export type MatchActivity = MatchView & {
	alertId: string | null;
	involved: string | null;
	involvedKind: InvolvedKind | null;
	blocked: boolean | null;
};

export type ThreatIntelActivity = {
	/** Indicators matched (one per indicator and place) with a sighting in the last 1, 7 and 30 days. */
	counts: { day: number; week: number; month: number };
	items: MatchActivity[];
	/** Live indicators the matcher checks: manual ones and those of feeds that are on. */
	indicatorsChecked: number;
	feedsOn: number;
	generatedAt: string;
};

export type ThreatIntelOverview = {
	feeds: FeedView[];
	builtins: BuiltinFeed[];
	counts: { indicators: number; manual: number; expiringSoon: number; matches24h: number; edgeEntries: number };
	matches: MatchView[];
	canManage: boolean;
};

/** Severity of an alert a match raises, from the indicator's confidence. */
export function matchSeverity(confidence: number): "critical" | "warning" | "info" {
	if (confidence >= 80) return "critical";
	if (confidence >= 50) return "warning";
	return "info";
}

export const THREAT_INTEL_ALERT_KIND = "threat_intel.match";
