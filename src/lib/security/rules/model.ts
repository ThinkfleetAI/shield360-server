import { isAddressOrCidr, MAX_EDGE_WAF_CIDRS, parseEdgeWaf, type EdgeGeoRule, type EdgeWafExclusion } from "@/lib/platform/edge/waf-settings";
// SHIELD: Edge firewall rules — an address Edge's packet firewall accepts (the same check Edge makes).
import { edgeAcceptsCidr } from "@/lib/platform/edge/firewall";
import { appNameOf } from "@/lib/security/app-identity";
// SHIELD: crawler rules — Edge's crawler categories and the crawlers it names.
import { CRAWLER_CATEGORIES, crawlerOf, type CrawlerCategory } from "@/lib/security/crawlers/catalog";
import { compileRuleExpr } from "@/lib/security/rasp/rule-expr";
// SHIELD: behavior learning — the anomaly condition's subjects and confidence bounds.
import { PROTECT_CONFIDENCE, PROTECT_SUBJECTS, type ProtectSubject } from "@/lib/behavior/traffic/shared";
// SHIELD: one rules engine — threshold rules count what response rules counted, with their limits.
import {
	parseFilter,
	RESPONSE_DEFAULTS,
	RESPONSE_GROUPS,
	RESPONSE_LIMITS,
	RESPONSE_MODES,
	RESPONSE_TRIGGERS,
	TRIGGER_GROUPS,
	type ResponseGroup,
	type ResponseMode,
	type ResponseTrigger,
} from "@/lib/platform/response-rules/shared";

// SHIELD: security rules engine — one rule model for every layer (Security →
// Application security → Rules). A rule reads like an AWS security-group or
// AWS WAF entry:
//
//   threat     what it is about: plain traffic, any attack, an attack
//              category, one managed rule (an OWASP CRS rule id), a bot class
//              or a request rate
//   source     who sends it: anyone, address ranges, countries and network
//              owners, or the organization's own people
//   target     which apps (none: every app), paths and methods
//   action     block, challenge, allow (an exception), monitor (count) or
//              disable (one managed rule)
//   enforcedAt auto (the compiler picks every layer that can enforce it), or
//              one pinned layer
//
// Rules are ordered: within a layer the first match wins, so an exception
// placed above a block is checked first (AWS WAF priorities). compile.ts turns
// a rule set into each layer's own config; nothing here enforces anything.
//
// Extension points (see the PR that added this file): `source.kind`,
// `action.type` and `threat.kind` are discriminated unions. Until a kind
// exists here, a rule that uses it is refused with `unsupported_kind`, never
// ignored.
//
// SHIELD: identity-aware access — `{ kind: "identity" }` (who is signed in,
// through which provider, in which groups) is a source, and
// `{ type: "require_sign_in", signIn }` an action. Both are enforced by Edge
// only (the licensed auth proxy): RASP and the SDKs see requests after Edge
// and cannot send a person to sign in. Exceptions placed above a sign-in rule
// ("allow /health") follow the first-match order evaluate.ts implements.
//
// Pure and client-safe: the routes, the compiler and the editor read it.

// SHIELD: network layer — port and protocol rules, enforced by the cloud
// firewall connector alone (AWS security groups first). Edge and RASP see
// HTTP only: a port rule is "not applicable" there, never widened to them.
// SHIELD: Defend — sdk_defend is the app-protection API (shield360/defend), decided in the app from a signed policy.
// SHIELD: host agent — what an attack does once on the machine, after the fact (host.ts).
// SHIELD: Edge firewall rules — edge_firewall is Shield360 Edge's stateful packet firewall (cli/internal/edge/netfw).
export const RULE_LAYERS = ["edge", "rasp", "sdk_guard", "network", "host", "sdk_defend", "edge_firewall"] as const;
export type RuleLayer = (typeof RULE_LAYERS)[number];

/** auto: every layer that can enforce the rule; otherwise only the one named. */
export const ENFORCED_AT = ["auto", "edge", "rasp"] as const;
export type EnforcedAt = (typeof ENFORCED_AT)[number];

/** Attack categories a rule may name. Each layer maps them to its own checks (compile.ts). */
export const ATTACK_CATEGORIES = [
	"sql_injection",
	"nosql_injection",
	"xss",
	"command_injection",
	"code_injection",
	"template_injection",
	"path_traversal",
	"ssrf",
	"deserialization",
	"xxe",
	"prompt_injection",
	// SHIELD: RASP checks in the rules engine — what the app itself does when
	// attacked, so only RASP sees most of them (compile.ts says per layer).
	// Picked by name only: "any attack" keeps its set (compile.ts ALL_RASP_TYPES).
	"shell_spawn",
	"file_write",
	"outbound",
	"deception",
	"virtual_patch",
	// SHIELD: uploads — a file upload that could plant a backdoor (sdk/rasp/README.md "Uploads").
	"upload_backdoor",
] as const;
export type AttackCategory = (typeof ATTACK_CATEGORIES)[number];

export const BOT_CLASSES = ["fake_crawler"] as const;
export type BotClass = (typeof BOT_CLASSES)[number];

/** The threats a rule is built from in the editor's condition builder. */
export const STRUCTURED_THREAT_KINDS = ["any_request", "any_attack", "attack", "managed_rule", "bot", "rate", "port"] as const;

/** SHIELD: network layer — the protocols a port rule names. */
export const NETWORK_PROTOCOLS = ["tcp", "udp"] as const;
export type NetworkProtocol = (typeof NETWORK_PROTOCOLS)[number];
/**
 * Rules kept as their layer writes them: a RASP expression (the SDK's own
 * language, the old RASP custom rules) and an Edge entry (the lists the WAF
 * settings used to hold). They compile to exactly what they say, in one
 * layer, so importing the old custom rules changes nothing they did.
 */
export const RAW_THREAT_KINDS = ["rasp_expression", "edge_entry"] as const;
// SHIELD: behavior learning — abnormal behavior for a client or route, as the
// learning engine scores it (lib/behavior/traffic). No layer can test it
// inline: the engine decides it minutes after the traffic and acts through
// the response actions Edge enforces (protect.ts), so compile.ts compiles it
// nowhere and says so.
export const BEHAVIOR_THREAT_KINDS = ["abnormal_behavior"] as const;
// SHIELD: Edge firewall rules — a security-group style rule for Edge's stateful
// packet firewall (cli/internal/edge/netfw): direction, protocol, ports or an
// ICMP type, the peer (the rule's source addresses, or named IP sets), and
// allow, deny (block) or log (monitor). Once the Edge screen's own table; the
// policy builder sends these rules to Edge in the same edgeNetworkFirewall
// section as before (lib/platform/edge/network-firewall.ts).
export const EDGE_FIREWALL_THREAT_KINDS = ["edge_firewall"] as const;
export const THREAT_KINDS = [...STRUCTURED_THREAT_KINDS, ...RAW_THREAT_KINDS, ...BEHAVIOR_THREAT_KINDS, ...EDGE_FIREWALL_THREAT_KINDS] as const;
export type ThreatKind = (typeof THREAT_KINDS)[number];

/** What an Edge entry holds: one of the WAF settings' own lists, as Edge reads it. */
export const EDGE_ENTRY_TYPES = ["access", "geo", "exclusions", "challenge_paths"] as const;
export type EdgeEntryType = (typeof EDGE_ENTRY_TYPES)[number];
export type EdgeEntry =
	| { type: "access"; list: "allow" | "deny"; cidrs: string[] }
	| { type: "geo"; rules: EdgeGeoRule[] }
	| { type: "exclusions"; exclusions: EdgeWafExclusion[] }
	| { type: "challenge_paths"; paths: Record<string, string[]> };

/** SHIELD: Edge firewall rules — what an Edge firewall rule matches, besides its source addresses. */
export const FIREWALL_DIRECTIONS = ["inbound", "outbound"] as const;
export type FirewallDirection = (typeof FIREWALL_DIRECTIONS)[number];
export const FIREWALL_PROTOCOLS = ["tcp", "udp", "icmp", "icmpv6", "all"] as const;
export type FirewallProtocol = (typeof FIREWALL_PROTOCOLS)[number];
/** Edge's own limits (cli/internal/edge/netfw), so a rule Edge would refuse is refused here. */
export const EDGE_FIREWALL_LIMITS = { cidrs: 128, ipSets: 8, countries: 50, signedInGroups: 16, instances: 32, maxPriority: 99_999, maxNewPerMinute: 100_000 } as const;
/** An IP set name (Rules → Protection settings → Edge firewall). */
export const IP_SET_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** The id Edge counts a rule by (letters, digits, _ and -; netfw rule ids). */
export const EDGE_FIREWALL_ID = /^[A-Za-z0-9_-]{1,48}$/;
export type EdgeFirewallThreat = {
	kind: "edge_firewall";
	direction: FirewallDirection;
	protocol: FirewallProtocol;
	/** tcp/udp only; null for every port. */
	fromPort: number | null;
	toPort: number | null;
	/** icmp/icmpv6 only; null for every type. */
	icmpType: number | null;
	/** Lower first; the first match decides (per direction, as Edge orders them). */
	priority: number;
	/** IP sets (named address lists) the peer may be in, besides the rule's source addresses. */
	ipSets: string[];
	/** Two-letter country codes of the peer (Edge's geo database). */
	countries: string[];
	/** Inbound allow only: only addresses a signed-in member of one of these groups opened (empty: anyone signed in; null: no sign-in). */
	signedInGroups: string[] | null;
	/** Inbound allow only: new connections a source may open per minute (null: no limit). */
	newPerMinute: number | null;
	/** Edge instance ids the rule is sent to; empty: every Edge instance of the environment. */
	instances: string[];
	/** The id Edge counts it by, kept from the Edge screen's rule it was moved from; null: the rule's own id. */
	edgeId: string | null;
};

export type Threat =
	| { kind: "any_request" }
	| { kind: "any_attack" }
	| { kind: "attack"; category: AttackCategory }
	/** An OWASP CRS rule id as Edge embeds it (942100). */
	| { kind: "managed_rule"; ruleId: number }
	| { kind: "bot"; botClass: BotClass }
	/** Requests a second per client address (burst: bucket size). */
	| { kind: "rate"; requestsPerSecond: number; burst: number }
	/** SHIELD: network layer — connections to a port or port range (22, 8000-8100), at the cloud firewall. */
	| { kind: "port"; protocol: NetworkProtocol; fromPort: number; toPort: number }
	/**
	 * A RASP custom rule in the SDK's expression language (rasp/rule-expr.ts).
	 * `raspId`: the id the SDKs report it by (custom.<raspId>), kept from the
	 * custom rule it was imported from; null: s360-<rule id>.
	 */
	| { kind: "rasp_expression"; expression: string; raspId: string | null }
	/** One of Edge's own lists, sent as it is. */
	| { kind: "edge_entry"; entry: EdgeEntry }
	/** SHIELD: behavior learning — an anomaly for a client or route, at or above a confidence (0.8–0.99). */
	| { kind: "abnormal_behavior"; subject: ProtectSubject; minConfidence: number }
	/** SHIELD: Edge firewall rules. */
	| EdgeFirewallThreat;

// SHIELD: client type — who is calling, as Defend's classifier says (sdk client-type): a person, a verified
// agent, unverified automation, or a suspected AI agent. Enforced where the client is classified: Defend.
// SHIELD: AI attack agents — `scanner` and `ai_attack_agent` are subtypes of `unverified_automation`.
export const CLIENT_TYPES = ["human", "verified_agent", "unverified_automation", "suspected_ai_agent", "ai_attack_agent", "scanner"] as const;
export type ClientType = (typeof CLIENT_TYPES)[number];

/**
 * SHIELD: AI attack agents — whether a rule's client types cover a classified
 * client (sdk/rasp/testdata/ai-attack-agents.json, clientTypeRules): a rule
 * naming `unverified_automation` also matches `scanner` and `ai_attack_agent`,
 * so rules written before those types existed keep matching attack tools; a
 * rule naming a subtype matches only it. Every SDK's Defend does the same.
 */
export function clientTypeMatches(ruleTypes: readonly string[], clientType: string | null | undefined): boolean {
	if (!clientType) return false;
	if (ruleTypes.includes(clientType)) return true;
	return (clientType === "scanner" || clientType === "ai_attack_agent") && ruleTypes.includes("unverified_automation");
}

// SHIELD: crawler rules — what Edge's crawler verification found: categories, the crawler's name, verified/unverified/spoofed.
export const CRAWLER_VERIFICATIONS = ["verified", "unverified", "spoofed"] as const;
export type CrawlerVerification = (typeof CRAWLER_VERIFICATIONS)[number];
/** The categories each verification means (Edge's categorize: a verified crawler has its own category). */
export const CATEGORIES_OF_VERIFICATION: Record<CrawlerVerification, readonly CrawlerCategory[]> = {
	verified: ["search_crawler", "ai_search_assistant", "ai_training_crawler", "verified_bot"],
	unverified: ["unverified_bot"],
	spoofed: ["fake_crawler"],
};

export const SOURCE_KINDS = ["any", "cidr", "geo", "our_people", "identity", "client_type", "crawler"] as const;
export type SourceKind = (typeof SOURCE_KINDS)[number];

export type Source =
	| { kind: "any" }
	/** IPv4 or IPv6 addresses and ranges. 0.0.0.0/0 and ::/0 together are "any". */
	| { kind: "cidr"; cidrs: string[] }
	/** Countries (ISO 3166 two-letter) and network owners (AS numbers); `except`: everyone outside them. */
	| { kind: "geo"; countries: string[]; asns: number[]; except: boolean }
	/** Addresses people of the organization used Shield360 from in the last 7 days. */
	| { kind: "our_people" }
	/**
	 * SHIELD: identity-aware access — who is signed in at Edge. signedIn false:
	 * nobody is (users, groups and domains are then empty); true: someone
	 * signed in through one of `providers` (empty: any), and when any of
	 * users, groups or email domains is named, one of them.
	 */
	| { kind: "identity"; providers: string[]; signedIn: boolean; users: string[]; groups: string[]; emailDomains: string[] }
	/** SHIELD: client type — one or more client types (CLIENT_TYPES). */
	| { kind: "client_type"; clientTypes: ClientType[] }
	/**
	 * SHIELD: crawler rules — crawlers as Edge's verification found them. Each
	 * list empty: any; every list given must match (verification narrows the
	 * categories). Any request only; enforced at Edge.
	 */
	| { kind: "crawler"; categories: CrawlerCategory[]; names: string[]; verification: CrawlerVerification[] };

/** SHIELD: identity-aware access — what a require-sign-in rule asks for. */
export type SignInSettings = {
	/** Identity provider ids (Security → Identity providers); one or more. */
	providers: string[];
	/** Who may pass once signed in; all empty: anyone who signs in. */
	users: string[];
	groups: string[];
	emailDomains: string[];
	/** How long a session lasts before the person signs in again. */
	sessionMinutes: number;
	/** Paths where a session older than reauthMinutes must sign in again. */
	reauthPaths: string[];
	reauthMinutes: number;
	/** The provider cannot be reached: let people through (recorded) instead of refusing. */
	failOpen: boolean;
};

export type Target = {
	/** App names (service.name); empty for every app. */
	apps: string[];
	/** Path prefixes, matched on a segment boundary (/api covers /api/x, never /apiary). Empty for every path. */
	paths: string[];
	/** Upper-case methods; empty for every method. */
	methods: string[];
};

/** alert: a RASP expression that reports and raises an alert (a monitor only records). */
export const ACTION_TYPES = ["block", "challenge", "allow", "monitor", "disable", "alert", "require_sign_in"] as const;
export type ActionType = (typeof ACTION_TYPES)[number];
/** signIn: set exactly when type is require_sign_in. */
export type Action = { type: ActionType; signIn?: SignInSettings };

// SHIELD: one rules engine — when a rule acts. Every time (absent: what every
// rule did before) compiles to the layers as written. A threshold acts when
// something happens `count` times within `windowSeconds`, counted per client
// address, network owner or agent key: the response rules' trigger, now a
// rule of the rule set. Threshold rules compile to no layer
// (layerRules below); the threshold evaluator (threshold.ts, the response
// rules' engine) reads them and acts through response actions Edge enforces,
// with the same guardrails, TTLs, cooldowns, approvals and AI judge.
export const TRIGGER_KINDS = ["every_time", "threshold"] as const;
export type TriggerKind = (typeof TRIGGER_KINDS)[number];
/** What a threshold counts (response rules' triggers) and per what. */
export const THRESHOLD_MEASURES = RESPONSE_TRIGGERS;
export const THRESHOLD_PER = RESPONSE_GROUPS;
/** What a threshold rule may do: Edge's lists hold addresses, so only per client address can it challenge or block. */
export const THRESHOLD_ACTIONS = ["alert", "challenge", "block"] as const;
export type ThresholdTrigger = {
	kind: "threshold";
	measure: ResponseTrigger;
	/** WAF categories or RASP attack types counted (response-rules TRIGGER_FILTERS); empty: all. */
	filter: string[];
	count: number;
	windowSeconds: number;
	per: ResponseGroup;
	/** monitor records what it would have done; enforce acts. */
	mode: ResponseMode;
	/** How long a challenge or block lasts (minutes). Every one ends by itself. */
	durationMinutes: number;
	cooldownMinutes: number;
	/** A challenge or block waits for a person first. */
	requireApproval: boolean;
	/** false: never ask the organization's AI judge for this rule (true: as the organization's AI setting says). */
	aiJudge: boolean;
};
export type RuleTrigger = { kind: "every_time" } | ThresholdTrigger;

export type SecurityRule = {
	id: string;
	name: string;
	enabled: boolean;
	threat: Threat;
	source: Source;
	target: Target;
	action: Action;
	enforcedAt: EnforcedAt;
	note: string;
	/** SHIELD: one rules engine — set only for threshold rules; absent: every time. */
	trigger?: ThresholdTrigger;
	/** Set by the server when the rule changes; never trusted from a request. */
	changedAt: string | null;
	changedByUserId: string | null;
};

/** Managed rule groups that already exist in Edge (rule-packs.json, crawler verification). null: as the WAF settings say. */
export type ManagedGroups = {
	packs: Record<string, boolean>;
	crawlerVerify: boolean | null;
	/**
	 * SHIELD: virtual patching — a mode per pack (cli/internal/edge/pack_modes.go): monitor never
	 * interrupts a request; block follows each route's WAF mode. Absent: the pack follows the route.
	 */
	packModes?: Record<string, EdgePackMode>;
};

/** SHIELD: virtual patching — an Edge rule pack's own mode. */
export type EdgePackMode = "monitor" | "block";
export const EDGE_PACK_MODES: readonly EdgePackMode[] = ["monitor", "block"];

export type SecurityRuleSet = { rules: SecurityRule[]; groups: ManagedGroups };

export const RULE_LIMITS = {
	// Room for every imported RASP custom rule (64) beside the rules people write,
	// SHIELD: and for the threshold rules (50, the response rules' old limit).
	// SHIELD: Edge firewall rules — and for the Edge screen's firewall rules (500, its own limit) moved into it.
	rules: 750,
	name: 120,
	note: 200,
	cidrs: 50,
	paths: 10,
	path: 256,
	methods: 10,
	apps: 32,
	countries: 50,
	asns: 50,
	maxRequestsPerSecond: 100_000,
	maxBurst: 1_000_000,
	// SHIELD: identity-aware access.
	providers: 10,
	users: 100,
	groups: 50,
	group: 256,
	emailDomains: 20,
	reauthPaths: 10,
	minSessionMinutes: 5,
	maxSessionMinutes: 1440,
	maxReauthMinutes: 1440,
	// SHIELD: crawler rules — crawler names a rule may list (Edge's own limit).
	crawlerNames: 32,
	// SHIELD: one rules engine — the response rules' own limit, inside the rule set.
	thresholdRules: RESPONSE_LIMITS.rulesPerEnvironment,
} as const;

/** SHIELD: identity-aware access — an identity provider id, as rules name it. */
export const PROVIDER_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const EMAIL = /^[^\s@,]{1,64}@[^\s@,]{1,189}\.[^\s@,]{1,63}$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/;

export const RULE_ID = /^[a-z0-9][a-z0-9_-]{0,31}$/;
/** A RASP custom rule id (rasp/custom-rules.ts RASP_CUSTOM_RULE_ID). */
const RASP_ID = /^[a-z0-9][a-z0-9_-]{0,47}$/;
const METHOD = /^[A-Z]{3,10}$/;
const COUNTRY = /^[A-Z]{2}$/;
// A path prefix: no quotes, backslashes, spaces, `*`, `?` or `#`, so it is safe inside every layer's config.
const PATH = /^\/[A-Za-z0-9._~!$&()+,;=:@%/-]*$/;
const CONTROL = /[\u0000-\u001f\u007f]/;
const PACK_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;

export const emptyTarget = (): Target => ({ apps: [], paths: [], methods: [] });
export const emptyGroups = (): ManagedGroups => ({ packs: {}, crawlerVerify: null });
export const emptyRuleSet = (): SecurityRuleSet => ({ rules: [], groups: emptyGroups() });

/** Why a rule or rule set is refused. Codes; messages are in en.ts (SR_PROBLEMS). */
export type RuleProblem =
	| "invalid"
	| "id"
	| "duplicate_id"
	| "name"
	| "note"
	| "enabled"
	| "unsupported_kind"
	| "threat"
	| "category"
	| "managed_rule"
	| "rate"
	| "source"
	| "cidr"
	| "country"
	| "asn"
	| "target"
	| "app"
	| "path"
	| "method"
	| "action"
	| "action_threat"
	| "enforced_at"
	| "expression"
	| "raw_scope"
	| "edge_entry"
	| "too_many"
	| "groups"
	| "identity"
	| "sign_in"
	| "client_type"
	// SHIELD: crawler rules — a value Edge does not know, a scope it cannot have, or an allow for clients not verified.
	| "crawler"
	// SHIELD: network layer.
	| "port"
	| "port_scope"
	// SHIELD: behavior learning.
	| "behavior"
	// SHIELD: one rules engine — a threshold that is not valid, or written with a scope it cannot have.
	| "trigger"
	| "trigger_scope"
	// SHIELD: Edge firewall rules — a field Edge would refuse, or a scope it cannot have.
	| "edge_firewall"
	| "edge_firewall_scope";

export type RuleParse = { ok: true; rule: SecurityRule } | { ok: false; problem: RuleProblem; field?: string };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);

/** A path prefix as stored: a trailing `/*` or `*` and one trailing slash dropped (`/api/chat/*` is `/api/chat`). */
export function normalisePath(raw: string): string | null {
	let p = raw.trim();
	if (p.endsWith("/*")) p = p.slice(0, -2);
	else if (p.endsWith("*")) p = p.slice(0, -1);
	if (p.length > 1 && p.endsWith("/")) p = p.slice(0, -1);
	if (!p) p = "/";
	if (p.length > RULE_LIMITS.path || !PATH.test(p) || /\/\.{1,2}(\/|$)/.test(p)) return null;
	return p;
}

/** The same address however it is spelt: lower case, a full-length prefix dropped. */
export function canonicalCidr(address: string): string {
	const [ip, len] = address.trim().toLowerCase().split("/");
	const full = ip.includes(":") ? "128" : "32";
	return len === undefined || len === full ? ip : `${ip}/${len}`;
}

/** 0.0.0.0/0 and ::/0: every address of that family. */
export const isWholeFamily = (cidr: string) => cidr === "0.0.0.0/0" || cidr === "::/0";

function list<T>(raw: unknown, max: number, item: (v: unknown) => T | null): T[] | null {
	if (raw === undefined || raw === null) return [];
	if (!Array.isArray(raw) || raw.length > max) return null;
	const out: T[] = [];
	for (const v of raw) {
		const x = item(v);
		if (x === null) return null;
		if (!out.includes(x)) out.push(x);
	}
	return out;
}

function parseThreat(raw: unknown): Threat | RuleProblem {
	if (!isObject(raw) || typeof raw.kind !== "string") return "threat";
	if (!oneOf(THREAT_KINDS, raw.kind)) return "unsupported_kind";
	switch (raw.kind) {
		case "any_request":
		case "any_attack":
			return { kind: raw.kind };
		case "attack":
			return oneOf(ATTACK_CATEGORIES, raw.category) ? { kind: "attack", category: raw.category } : "category";
		case "managed_rule": {
			const id = raw.ruleId;
			return typeof id === "number" && Number.isInteger(id) && id >= 900000 && id <= 999999 ? { kind: "managed_rule", ruleId: id } : "managed_rule";
		}
		case "bot":
			return oneOf(BOT_CLASSES, raw.botClass) ? { kind: "bot", botClass: raw.botClass } : "threat";
		case "rate": {
			const rps = raw.requestsPerSecond;
			const burst = raw.burst === undefined ? 0 : raw.burst;
			if (typeof rps !== "number" || !Number.isFinite(rps) || rps <= 0 || rps > RULE_LIMITS.maxRequestsPerSecond) return "rate";
			if (typeof burst !== "number" || !Number.isInteger(burst) || burst < 0 || burst > RULE_LIMITS.maxBurst) return "rate";
			return { kind: "rate", requestsPerSecond: rps, burst };
		}
		// SHIELD: network layer.
		case "port": {
			const port = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= 65535;
			const to = raw.toPort === undefined ? raw.fromPort : raw.toPort;
			if (!oneOf(NETWORK_PROTOCOLS, raw.protocol) || !port(raw.fromPort) || !port(to) || (to as number) < (raw.fromPort as number)) return "port";
			return { kind: "port", protocol: raw.protocol, fromPort: raw.fromPort as number, toPort: to as number };
		}
		case "rasp_expression": {
			if (typeof raw.expression !== "string" || !compileRuleExpr(raw.expression).ok) return "expression";
			const raspId = raw.raspId === undefined || raw.raspId === null ? null : raw.raspId;
			if (raspId !== null && (typeof raspId !== "string" || !RASP_ID.test(raspId))) return "expression";
			return { kind: "rasp_expression", expression: raw.expression, raspId };
		}
		case "edge_entry": {
			const entry = parseEdgeEntry(raw.entry);
			return entry ?? "edge_entry";
		}
		// SHIELD: Edge firewall rules.
		case "edge_firewall":
			return parseEdgeFirewall(raw) ?? "edge_firewall";
		// SHIELD: behavior learning.
		case "abnormal_behavior": {
			const c = raw.minConfidence;
			if (!oneOf(PROTECT_SUBJECTS, raw.subject) || typeof c !== "number" || !Number.isFinite(c) || c < PROTECT_CONFIDENCE.min || c > PROTECT_CONFIDENCE.max) return "behavior";
			return { kind: "abnormal_behavior", subject: raw.subject, minConfidence: c };
		}
	}
	return "unsupported_kind";
}

/** SHIELD: Edge firewall rules — every field checked as Edge checks it (cli/internal/edge/netfw config.go). */
function parseEdgeFirewall(raw: Record<string, unknown>): EdgeFirewallThreat | null {
	const int = (v: unknown, lo: number, hi: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi;
	if (!oneOf(FIREWALL_DIRECTIONS, raw.direction) || !oneOf(FIREWALL_PROTOCOLS, raw.protocol)) return null;
	if (!int(raw.priority, 1, EDGE_FIREWALL_LIMITS.maxPriority)) return null;
	const ported = raw.protocol === "tcp" || raw.protocol === "udp";
	const fromPort = raw.fromPort ?? null;
	const toPort = raw.toPort ?? fromPort;
	if (ported) {
		if (fromPort !== null && (!int(fromPort, 1, 65535) || !int(toPort, fromPort, 65535))) return null;
		if (fromPort === null && toPort !== null) return null;
	} else if (fromPort !== null || (raw.toPort ?? null) !== null) return null;
	const icmpType = raw.icmpType ?? null;
	if (icmpType !== null && (!(raw.protocol === "icmp" || raw.protocol === "icmpv6") || !int(icmpType, 0, 255))) return null;
	const ipSets = list(raw.ipSets, EDGE_FIREWALL_LIMITS.ipSets, (v) => (typeof v === "string" && IP_SET_NAME.test(v) ? v : null));
	const countries = list(raw.countries, EDGE_FIREWALL_LIMITS.countries, (v) => (typeof v === "string" && COUNTRY.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null));
	const instances = list(raw.instances, EDGE_FIREWALL_LIMITS.instances, (v) => (typeof v === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(v) ? v : null));
	if (!ipSets || !countries || !instances) return null;
	const inboundAllow = raw.direction === "inbound";
	let signedInGroups: string[] | null = null;
	if (raw.signedInGroups !== undefined && raw.signedInGroups !== null) {
		const groups = list(raw.signedInGroups, EDGE_FIREWALL_LIMITS.signedInGroups, (v) => (typeof v === "string" && v.length > 0 && v.length <= 128 && !/[,\u0000-\u001f]/.test(v) ? v : null));
		if (!groups || !inboundAllow) return null;
		signedInGroups = groups;
	}
	const npm = raw.newPerMinute ?? null;
	if (npm !== null && (!inboundAllow || !int(npm, 1, EDGE_FIREWALL_LIMITS.maxNewPerMinute))) return null;
	const edgeId = raw.edgeId ?? null;
	if (edgeId !== null && (typeof edgeId !== "string" || !EDGE_FIREWALL_ID.test(edgeId))) return null;
	return {
		kind: "edge_firewall",
		direction: raw.direction,
		protocol: raw.protocol,
		fromPort: ported ? (fromPort as number | null) : null,
		toPort: ported && fromPort !== null ? (toPort as number) : null,
		icmpType: icmpType as number | null,
		priority: raw.priority,
		ipSets,
		countries,
		signedInGroups,
		newPerMinute: npm as number | null,
		instances,
		edgeId: edgeId as string | null,
	};
}

/** SHIELD: Edge firewall rules — the id Edge counts a rule by. */
export const edgeFirewallIdOf = (rule: SecurityRule): string | null => (rule.threat.kind === "edge_firewall" ? (rule.threat.edgeId ?? rule.id) : null);

/** An Edge entry, checked by the WAF settings' own parser (the same limits the settings had). */
function parseEdgeEntry(raw: unknown): Threat | null {
	if (!isObject(raw) || !oneOf(EDGE_ENTRY_TYPES, raw.type)) return null;
	switch (raw.type) {
		case "access": {
			if (raw.list !== "allow" && raw.list !== "deny") return null;
			if (!Array.isArray(raw.cidrs) || !raw.cidrs.length || raw.cidrs.length > MAX_EDGE_WAF_CIDRS) return null;
			const waf = parseEdgeWaf({ access: { allow: [], deny: raw.cidrs } });
			return waf ? { kind: "edge_entry", entry: { type: "access", list: raw.list, cidrs: waf.access.deny } } : null;
		}
		case "geo": {
			const waf = Array.isArray(raw.rules) && raw.rules.length ? parseEdgeWaf({ geo: { rules: raw.rules } }) : null;
			return waf?.geo.rules?.length ? { kind: "edge_entry", entry: { type: "geo", rules: waf.geo.rules } } : null;
		}
		case "exclusions": {
			const waf = Array.isArray(raw.exclusions) && raw.exclusions.length ? parseEdgeWaf({ exclusions: raw.exclusions }) : null;
			return waf?.exclusions.length ? { kind: "edge_entry", entry: { type: "exclusions", exclusions: waf.exclusions } } : null;
		}
		case "challenge_paths": {
			const waf = isObject(raw.paths) ? parseEdgeWaf({ bots: { challengePaths: raw.paths } }) : null;
			return waf && Object.keys(waf.bots.challengePaths).length ? { kind: "edge_entry", entry: { type: "challenge_paths", paths: waf.bots.challengePaths } } : null;
		}
	}
	return null;
}

/** The one action an Edge entry takes: its list's. */
export function edgeEntryAction(entry: EdgeEntry): ActionType | null {
	switch (entry.type) {
		case "access":
			return entry.list === "deny" ? "block" : "allow";
		case "exclusions":
			return "disable";
		case "challenge_paths":
			return "challenge";
		case "geo": {
			// One action per entry: an import splits a mixed list into runs, in order.
			const first = entry.rules[0]?.action;
			return first && entry.rules.every((r) => r.action === first) ? first : null;
		}
	}
}

/** SHIELD: crawler rules — the categories a crawler source matches: its categories narrowed by its verification (all when neither is given). */
export function crawlerCategoriesOf(s: { categories: readonly CrawlerCategory[]; verification: readonly CrawlerVerification[] }): CrawlerCategory[] {
	const byVerification = s.verification.length ? s.verification.flatMap((v) => CATEGORIES_OF_VERIFICATION[v]) : CRAWLER_CATEGORIES;
	return CRAWLER_CATEGORIES.filter((c) => (!s.categories.length || s.categories.includes(c)) && byVerification.includes(c));
}

function parseSource(raw: unknown, maxCidrs: number = RULE_LIMITS.cidrs): Source | RuleProblem {
	if (raw === undefined) return { kind: "any" };
	if (!isObject(raw) || typeof raw.kind !== "string") return "source";
	if (!oneOf(SOURCE_KINDS, raw.kind)) return "unsupported_kind";
	switch (raw.kind) {
		case "any":
		case "our_people":
			return { kind: raw.kind };
		case "cidr": {
			const cidrs = list(raw.cidrs, maxCidrs, (v) => (typeof v === "string" && isAddressOrCidr(v.trim()) ? canonicalCidr(v) : null));
			if (!cidrs || !cidrs.length) return "cidr";
			// Every address of both families is no restriction at all.
			if (cidrs.includes("0.0.0.0/0") && cidrs.includes("::/0")) return { kind: "any" };
			return { kind: "cidr", cidrs };
		}
		case "geo": {
			const countries = list(raw.countries, RULE_LIMITS.countries, (v) => (typeof v === "string" && COUNTRY.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null));
			if (!countries) return "country";
			const asns = list(raw.asns, RULE_LIMITS.asns, (v) => (typeof v === "number" && Number.isInteger(v) && v > 0 && v <= 4294967295 ? v : null));
			if (!asns) return "asn";
			if (!countries.length && !asns.length) return "country";
			if (raw.except !== undefined && typeof raw.except !== "boolean") return "source";
			return { kind: "geo", countries, asns, except: raw.except === true };
		}
		case "identity": {
			const who = parseWho(raw);
			if (!who) return "identity";
			if (raw.signedIn !== undefined && typeof raw.signedIn !== "boolean") return "identity";
			const signedIn = raw.signedIn !== false;
			if (!signedIn && (who.users.length || who.groups.length || who.emailDomains.length)) return "identity";
			return { kind: "identity", providers: who.providers, signedIn, users: who.users, groups: who.groups, emailDomains: who.emailDomains };
		}
		case "client_type": {
			const types = list(raw.clientTypes, CLIENT_TYPES.length, (v) => (oneOf(CLIENT_TYPES, v) ? v : null));
			return types && types.length ? { kind: "client_type", clientTypes: types } : "client_type";
		}
		case "crawler": {
			const categories = list(raw.categories, CRAWLER_CATEGORIES.length, (v) => (oneOf(CRAWLER_CATEGORIES, v) ? v : null));
			const verification = list(raw.verification, CRAWLER_VERIFICATIONS.length, (v) => (oneOf(CRAWLER_VERIFICATIONS, v) ? v : null));
			const names = list(raw.names, RULE_LIMITS.crawlerNames, (v) => {
				if (typeof v !== "string") return null;
				const n = v.trim().toLowerCase();
				return n.length <= 270 && crawlerOf(n) ? n : null;
			});
			if (!categories || !verification || !names) return "crawler";
			const s: Source = { kind: "crawler", categories, names, verification };
			if ((!categories.length && !names.length && !verification.length) || !crawlerCategoriesOf(s).length) return "crawler";
			return s;
		}
	}
	return "unsupported_kind";
}

/** SHIELD: identity-aware access — providers, users, groups and email domains, each checked. */
function parseWho(raw: Record<string, unknown>): { providers: string[]; users: string[]; groups: string[]; emailDomains: string[] } | null {
	const providers = list(raw.providers, RULE_LIMITS.providers, (v) => (typeof v === "string" && PROVIDER_ID.test(v) ? v : null));
	const users = list(raw.users, RULE_LIMITS.users, (v) => (typeof v === "string" && EMAIL.test(v.trim().toLowerCase()) ? v.trim().toLowerCase() : null));
	const groups = list(raw.groups, RULE_LIMITS.groups, (v) => (typeof v === "string" && v.trim() && v.trim().length <= RULE_LIMITS.group && !CONTROL.test(v) && !v.includes(",") ? v.trim() : null));
	const emailDomains = list(raw.emailDomains, RULE_LIMITS.emailDomains, (v) => {
		if (typeof v !== "string") return null;
		const d = v.trim().toLowerCase().replace(/^@/, "");
		return DOMAIN.test(d) ? d : null;
	});
	return providers && users && groups && emailDomains ? { providers, users, groups, emailDomains } : null;
}

function parseSignIn(raw: unknown): SignInSettings | null {
	if (!isObject(raw)) return null;
	const who = parseWho(raw);
	if (!who || !who.providers.length) return null;
	const minutes = (v: unknown, def: number, lo: number, hi: number) => (v === undefined ? def : typeof v === "number" && Number.isInteger(v) && v >= lo && v <= hi ? v : null);
	const sessionMinutes = minutes(raw.sessionMinutes, 60, RULE_LIMITS.minSessionMinutes, RULE_LIMITS.maxSessionMinutes);
	const reauthMinutes = minutes(raw.reauthMinutes, 10, 1, RULE_LIMITS.maxReauthMinutes);
	if (sessionMinutes === null || reauthMinutes === null) return null;
	const reauthPaths = list(raw.reauthPaths, RULE_LIMITS.reauthPaths, (v) => (typeof v === "string" ? normalisePath(v) : null));
	if (!reauthPaths) return null;
	if (raw.failOpen !== undefined && typeof raw.failOpen !== "boolean") return null;
	return { ...who, sessionMinutes, reauthPaths, reauthMinutes, failOpen: raw.failOpen === true };
}

function parseTarget(raw: unknown): Target | RuleProblem {
	if (raw === undefined) return emptyTarget();
	if (!isObject(raw)) return "target";
	const apps = list(raw.apps, RULE_LIMITS.apps, (v) => appNameOf(v) || null);
	if (!apps) return "app";
	const paths = list(raw.paths, RULE_LIMITS.paths, (v) => (typeof v === "string" ? normalisePath(v) : null));
	if (!paths) return "path";
	const methods = list(raw.methods, RULE_LIMITS.methods, (v) => (typeof v === "string" && METHOD.test(v.trim().toUpperCase()) ? v.trim().toUpperCase() : null));
	if (!methods) return "method";
	// "/" is every path.
	return { apps, paths: paths.includes("/") ? [] : paths, methods };
}

/** Which actions a threat can take: a rate can only block, a managed rule can only be disabled or allowed. */
export function actionsFor(threat: Threat): readonly ActionType[] {
	switch (threat.kind) {
		case "managed_rule":
			return ["disable", "allow"];
		case "rate":
			return ["block"];
		// SHIELD: network layer — a security group lets a connection in or keeps it out.
		case "port":
			return ["allow", "block"];
		// SHIELD: Edge firewall rules — allow, deny or log (monitor).
		case "edge_firewall":
			return ["allow", "block", "monitor"];
		case "bot":
			return ["block", "challenge", "monitor"];
		case "rasp_expression":
			return ["block", "monitor", "alert"];
		// SHIELD: behavior learning — it acts on a client network: block, challenge or record.
		case "abnormal_behavior":
			return ["block", "challenge", "monitor"];
		case "edge_entry": {
			const a = edgeEntryAction(threat.entry);
			return a ? [a] : [];
		}
		// SHIELD: identity-aware access — sign-in is about every request a target covers.
		case "any_request":
			return ["block", "challenge", "allow", "monitor", "require_sign_in"];
		default:
			return ["block", "challenge", "allow", "monitor"];
	}
}

function parseAction(raw: unknown): Action | RuleProblem {
	if (!isObject(raw) || typeof raw.type !== "string") return "action";
	if (!oneOf(ACTION_TYPES, raw.type)) return "unsupported_kind";
	if (raw.type === "require_sign_in") {
		const signIn = parseSignIn(raw.signIn);
		return signIn ? { type: raw.type, signIn } : "sign_in";
	}
	return { type: raw.type };
}

/** One rule, every field checked. Unknown kinds of threat, source or action are refused, never ignored. */
export function parseRule(raw: unknown, fallbackId?: string): RuleParse {
	if (!isObject(raw)) return { ok: false, problem: "invalid" };
	const id = raw.id === undefined || raw.id === "" ? fallbackId : raw.id;
	if (typeof id !== "string" || !RULE_ID.test(id)) return { ok: false, problem: "id" };
	const name = typeof raw.name === "string" ? raw.name.trim() : "";
	if (!name || name.length > RULE_LIMITS.name || CONTROL.test(name)) return { ok: false, problem: "name" };
	const note = raw.note === undefined || raw.note === null ? "" : raw.note;
	if (typeof note !== "string" || note.length > RULE_LIMITS.note || CONTROL.test(note)) return { ok: false, problem: "note" };
	const enabled = raw.enabled === undefined ? true : raw.enabled;
	if (typeof enabled !== "boolean") return { ok: false, problem: "enabled" };
	// SHIELD: one rules engine — a threshold rule counts every request (the measure says what); its threat may be left out.
	const trigger = parseTrigger(raw.trigger);
	if (trigger === "trigger") return { ok: false, problem: "trigger", field: "trigger" };
	const threat = parseThreat(raw.threat === undefined && trigger ? { kind: "any_request" } : raw.threat);
	if (typeof threat === "string") return { ok: false, problem: threat, field: "threat" };
	// SHIELD: Edge firewall rules — Edge takes up to 128 addresses a rule.
	const source = parseSource(raw.source, threat.kind === "edge_firewall" ? EDGE_FIREWALL_LIMITS.cidrs : RULE_LIMITS.cidrs);
	if (typeof source === "string") return { ok: false, problem: source, field: "source" };
	const target = parseTarget(raw.target);
	if (typeof target === "string") return { ok: false, problem: target, field: "target" };
	const action = parseAction(raw.action);
	if (typeof action === "string") return { ok: false, problem: action, field: "action" };
	if (trigger) {
		// A threshold rule is the response rules' shape: every request counted, its own guardrails.
		if (threat.kind !== "any_request") return { ok: false, problem: "trigger_scope", field: "threat" };
		if (source.kind !== "any") return { ok: false, problem: "trigger_scope", field: "source" };
		// SHIELD: threshold scope — it may count only some apps and paths. Edge reports a request's
		// first path segment only (data minimization), so a threshold path is one segment (/login, /api).
		if (target.methods.length || !target.paths.every(isThresholdPath)) return { ok: false, problem: "trigger_scope", field: "target" };
		if (raw.enforcedAt !== undefined && raw.enforcedAt !== "auto") return { ok: false, problem: "enforced_at", field: "enforcedAt" };
		if (!oneOf(THRESHOLD_ACTIONS, action.type)) return { ok: false, problem: "action_threat", field: "action" };
		// Edge's lists hold addresses: a network owner or an agent key can only alert.
		if (action.type !== "alert" && trigger.per !== "client_ip") return { ok: false, problem: "action_threat", field: "action" };
		const stamps = changeStamps(raw);
		return { ok: true, rule: { id, name, enabled, threat, source, target, action: { type: action.type }, enforcedAt: "auto", note: note.trim(), trigger, ...stamps } };
	}
	if (!actionsFor(threat).includes(action.type)) return { ok: false, problem: "action_threat", field: "action" };
	// SHIELD: identity-aware access — sign-in is asked of anyone (the exceptions above it say who is exempt), and
	// who is signed in can only let through or refuse; both exist at Edge alone.
	if (action.type === "require_sign_in" && source.kind !== "any") return { ok: false, problem: "sign_in", field: "source" };
	if (source.kind === "identity" && (threat.kind !== "any_request" || (action.type !== "allow" && action.type !== "block"))) return { ok: false, problem: "identity", field: "source" };
	// SHIELD: client type — only about HTTP requests the app sees: any request, a rate, an attack.
	if (source.kind === "client_type" && !["any_request", "rate", "attack", "any_attack"].includes(threat.kind)) return { ok: false, problem: "client_type", field: "source" };
	// SHIELD: crawler rules — any request a crawler sends; only verified crawlers can be allowed (a name alone can be claimed); Edge only.
	if (source.kind === "crawler") {
		if (threat.kind !== "any_request") return { ok: false, problem: "crawler", field: "source" };
		if (action.type === "allow" && crawlerCategoriesOf(source).some((c) => !CATEGORIES_OF_VERIFICATION.verified.includes(c))) return { ok: false, problem: "crawler", field: "action" };
		if (raw.enforcedAt === "rasp") return { ok: false, problem: "enforced_at", field: "enforcedAt" };
	}
	// SHIELD: network layer — a port rule is about addresses and ports only: no countries or people, no apps, paths or methods, no pinning to an HTTP layer.
	if (threat.kind === "port") {
		if (source.kind !== "any" && source.kind !== "cidr") return { ok: false, problem: "port_scope", field: "source" };
		if (target.apps.length || target.paths.length || target.methods.length) return { ok: false, problem: "port_scope", field: "target" };
		if (raw.enforcedAt !== undefined && raw.enforcedAt !== "auto") return { ok: false, problem: "enforced_at", field: "enforcedAt" };
	}
	// SHIELD: Edge firewall rules — addresses Edge accepts, and nothing about HTTP: no apps, paths or methods, placed by the engine (auto).
	if (threat.kind === "edge_firewall") {
		if (source.kind !== "any" && source.kind !== "cidr") return { ok: false, problem: "edge_firewall_scope", field: "source" };
		if (source.kind === "cidr" && !source.cidrs.every(edgeAcceptsCidr)) return { ok: false, problem: "cidr", field: "source" };
		if (target.apps.length || target.paths.length || target.methods.length) return { ok: false, problem: "edge_firewall_scope", field: "target" };
		if (raw.enforcedAt !== undefined && raw.enforcedAt !== "auto") return { ok: false, problem: "enforced_at", field: "enforcedAt" };
		if ((threat.signedInGroups !== null || threat.newPerMinute !== null) && action.type !== "allow") return { ok: false, problem: "edge_firewall", field: "threat" };
	}
	const rawLayer = threat.kind === "rasp_expression" ? "rasp" : threat.kind === "edge_entry" ? "edge" : null;
	const enforcedAt = raw.enforcedAt === undefined ? (rawLayer ?? "auto") : raw.enforcedAt;
	if (!oneOf(ENFORCED_AT, enforcedAt)) return { ok: false, problem: "enforced_at", field: "enforcedAt" };
	if ((action.type === "require_sign_in" || source.kind === "identity") && enforcedAt === "rasp") return { ok: false, problem: "enforced_at", field: "enforcedAt" };
	// SHIELD: behavior learning — the learning engine decides it; no layer can be pinned.
	if (threat.kind === "abnormal_behavior" && enforcedAt !== "auto") return { ok: false, problem: "enforced_at", field: "enforcedAt" };
	if (rawLayer) {
		// A raw rule is its layer's own: one layer, its own conditions, no source or paths around it.
		if (enforcedAt !== rawLayer) return { ok: false, problem: "enforced_at", field: "enforcedAt" };
		if (source.kind !== "any" || target.paths.length || target.methods.length || (rawLayer === "edge" && target.apps.length)) return { ok: false, problem: "raw_scope", field: "target" };
	}
	const { changedAt, changedByUserId } = changeStamps(raw);
	return { ok: true, rule: { id, name, enabled, threat, source, target, action, enforcedAt, note: note.trim(), changedAt, changedByUserId } };
}

function changeStamps(raw: Record<string, unknown>): { changedAt: string | null; changedByUserId: string | null } {
	const changedAt = typeof raw.changedAt === "string" && raw.changedAt.length <= 40 ? raw.changedAt : null;
	const changedByUserId = typeof raw.changedByUserId === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(raw.changedByUserId) ? raw.changedByUserId : null;
	return { changedAt, changedByUserId };
}

const intIn = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

/**
 * SHIELD: one rules engine — a rule's trigger. Absent or every_time: null
 * (stored without one, so rule sets saved before keep their hash). A
 * threshold is checked exactly as a response rule was (response-rules
 * shared.ts parseRuleBody): the same limits and the same defaults.
 */
export function parseTrigger(raw: unknown): ThresholdTrigger | null | "trigger" {
	if (raw === undefined || raw === null) return null;
	if (!isObject(raw) || !oneOf(TRIGGER_KINDS, raw.kind)) return "trigger";
	if (raw.kind === "every_time") return null;
	const L = RESPONSE_LIMITS;
	if (!oneOf(THRESHOLD_MEASURES, raw.measure)) return "trigger";
	if (!oneOf(THRESHOLD_PER, raw.per) || !TRIGGER_GROUPS[raw.measure].includes(raw.per)) return "trigger";
	if (typeof raw.count !== "number" || !Number.isFinite(raw.count) || raw.count <= 0 || raw.count > L.maxThreshold) return "trigger";
	const windowSeconds = raw.windowSeconds === undefined ? RESPONSE_DEFAULTS.windowSeconds : raw.windowSeconds;
	if (!intIn(windowSeconds, L.minWindowSeconds, L.maxWindowSeconds)) return "trigger";
	const mode = raw.mode === undefined ? RESPONSE_DEFAULTS.mode : raw.mode;
	if (!oneOf(RESPONSE_MODES, mode)) return "trigger";
	const durationMinutes = raw.durationMinutes === undefined ? RESPONSE_DEFAULTS.blockTtlMinutes : raw.durationMinutes;
	if (!intIn(durationMinutes, L.minTtlMinutes, L.maxTtlMinutes)) return "trigger";
	const cooldownMinutes = raw.cooldownMinutes === undefined ? RESPONSE_DEFAULTS.cooldownMinutes : raw.cooldownMinutes;
	if (!intIn(cooldownMinutes, L.minCooldownMinutes, L.maxCooldownMinutes)) return "trigger";
	const requireApproval = raw.requireApproval === undefined ? false : raw.requireApproval;
	if (typeof requireApproval !== "boolean") return "trigger";
	const aiJudge = raw.aiJudge === undefined ? true : raw.aiJudge;
	if (typeof aiJudge !== "boolean") return "trigger";
	const filter = parseFilter(raw.measure, raw.filter);
	if (!filter) return "trigger";
	return { kind: "threshold", measure: raw.measure, filter, count: raw.count, windowSeconds, per: raw.per, mode, durationMinutes, cooldownMinutes, requireApproval, aiJudge };
}

/** SHIELD: threshold scope — a path a threshold can count by: one segment, as Edge reports it (shield360.edge.path). */
export const isThresholdPath = (p: string) => /^\/[^/]+$/.test(p);

/** SHIELD: one rules engine — whether a rule acts on a threshold (the threshold evaluator's) rather than every time (the layers'). */
export const isThresholdRule = (r: SecurityRule): r is SecurityRule & { trigger: ThresholdTrigger } => r.trigger?.kind === "threshold";

/** SHIELD: one rules engine — whether the threshold evaluator must read this rule set (stored with each version, has_threshold). */
export const hasEnabledThreshold = (set: SecurityRuleSet) => set.rules.some((r) => r.enabled && isThresholdRule(r));

/** SHIELD: one rules engine — a rule's trigger, every time when it has none. */
export const triggerOf = (r: SecurityRule): RuleTrigger => r.trigger ?? { kind: "every_time" };

/**
 * SHIELD: one rules engine — the rule set as the layers compile it: threshold
 * rules stay in place (so every rule still has a result) but count as turned
 * off, so no layer ever enforces them on every request.
 */
export function layerRules(set: SecurityRuleSet): SecurityRuleSet {
	return set.rules.some(isThresholdRule) ? { ...set, rules: set.rules.map((r) => (isThresholdRule(r) && r.enabled ? { ...r, enabled: false } : r)) } : set;
}

function parseGroups(raw: unknown): ManagedGroups | null {
	if (raw === undefined || raw === null) return emptyGroups();
	if (!isObject(raw)) return null;
	const packs: Record<string, boolean> = {};
	if (raw.packs !== undefined) {
		if (!isObject(raw.packs) || Object.keys(raw.packs).length > 64) return null;
		for (const [id, on] of Object.entries(raw.packs)) {
			if (!PACK_ID.test(id) || typeof on !== "boolean") return null;
			packs[id] = on;
		}
	}
	const v = raw.crawlerVerify;
	if (v !== undefined && v !== null && typeof v !== "boolean") return null;
	// SHIELD: virtual patching — pack modes; absent or empty leaves the groups as they were.
	const packModes: Record<string, EdgePackMode> = {};
	if (raw.packModes !== undefined) {
		if (!isObject(raw.packModes) || Object.keys(raw.packModes).length > 64) return null;
		for (const [id, mode] of Object.entries(raw.packModes)) {
			if (!PACK_ID.test(id) || !(EDGE_PACK_MODES as readonly unknown[]).includes(mode)) return null;
			packModes[id] = mode as EdgePackMode;
		}
	}
	return { packs, crawlerVerify: typeof v === "boolean" ? v : null, ...(Object.keys(packModes).length ? { packModes } : {}) };
}

export type RuleSetParse = { ok: true; set: SecurityRuleSet } | { ok: false; index: number; problem: RuleProblem; field?: string };

/** A whole rule set, all or nothing: the first problem (by position) is reported. Ids are unique. */
export function parseRuleSet(raw: unknown, newId: () => string = randomRuleId): RuleSetParse {
	if (!isObject(raw) || !Array.isArray(raw.rules)) return { ok: false, index: -1, problem: "invalid" };
	if (raw.rules.length > RULE_LIMITS.rules) return { ok: false, index: RULE_LIMITS.rules, problem: "too_many" };
	const rules: SecurityRule[] = [];
	const ids = new Set<string>();
	for (let i = 0; i < raw.rules.length; i++) {
		const parsed = parseRule(raw.rules[i], newId());
		if (!parsed.ok) return { ok: false, index: i, problem: parsed.problem, field: parsed.field };
		if (ids.has(parsed.rule.id)) return { ok: false, index: i, problem: "duplicate_id" };
		const raspId = compiledIdOf(parsed.rule);
		if (raspId && ids.has(`rasp:${raspId}`)) return { ok: false, index: i, problem: "duplicate_id" };
		// SHIELD: Edge firewall rules — Edge counts each rule by one id.
		const edgeId = edgeFirewallIdOf(parsed.rule);
		if (edgeId && ids.has(`nfw:${edgeId}`)) return { ok: false, index: i, problem: "duplicate_id" };
		ids.add(parsed.rule.id);
		if (raspId) ids.add(`rasp:${raspId}`);
		if (edgeId) ids.add(`nfw:${edgeId}`);
		rules.push(parsed.rule);
		// SHIELD: one rules engine — at most as many threshold rules as an environment could have response rules.
		if (rules.filter(isThresholdRule).length > RULE_LIMITS.thresholdRules) return { ok: false, index: i, problem: "too_many" };
	}
	const groups = parseGroups(raw.groups);
	if (!groups) return { ok: false, index: -1, problem: "groups" };
	return { ok: true, set: { rules, groups } };
}

/** A stored rule set read back; anything a later change made invalid is dropped, never the rest. */
export function storedRuleSet(raw: unknown): SecurityRuleSet {
	if (!isObject(raw)) return emptyRuleSet();
	const rules: SecurityRule[] = [];
	const ids = new Set<string>();
	for (const r of Array.isArray(raw.rules) ? raw.rules.slice(0, RULE_LIMITS.rules) : []) {
		const parsed = parseRule(r);
		if (parsed.ok && !ids.has(parsed.rule.id)) {
			ids.add(parsed.rule.id);
			rules.push(parsed.rule);
		}
	}
	return { rules, groups: parseGroups(raw.groups) ?? emptyGroups() };
}

/** The id a RASP expression rule is sent and reported by (custom.<id>); null for every other rule. */
export function compiledIdOf(rule: SecurityRule): string | null {
	if (rule.threat.kind !== "rasp_expression") return null;
	return rule.threat.raspId ?? `s360-${rule.id}`;
}

export function randomRuleId(): string {
	const bytes = new Uint8Array(6);
	globalThis.crypto.getRandomValues(bytes);
	return `r${Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("")}`;
}

/** The rule as the editor and the diff compare it: without the server's change stamps. */
// SHIELD: one rules engine — the trigger only when a rule has one, so rule sets saved before keep their hash.
export const ruleContent = (r: SecurityRule) => ({ id: r.id, name: r.name, enabled: r.enabled, threat: r.threat, source: r.source, target: r.target, action: r.action, enforcedAt: r.enforcedAt, note: r.note, ...(r.trigger ? { trigger: r.trigger } : {}) });

/**
 * Stamps changed and new rules with who changed them and when; unchanged
 * rules keep their stamps from `before`.
 */
export function stampChanges(before: SecurityRuleSet | null, next: SecurityRuleSet, userId: string, now: Date): SecurityRuleSet {
	const old = new Map((before?.rules ?? []).map((r) => [r.id, r]));
	return {
		...next,
		rules: next.rules.map((r) => {
			const prev = old.get(r.id);
			if (prev && JSON.stringify(ruleContent(prev)) === JSON.stringify(ruleContent(r))) return { ...r, changedAt: prev.changedAt, changedByUserId: prev.changedByUserId };
			return { ...r, changedAt: now.toISOString(), changedByUserId: userId };
		}),
	};
}

/** SHIELD: identity-aware access — whether a rule is about sign-in (enforced by Edge's auth proxy only). */
export const isSignInRule = (r: SecurityRule) => r.action.type === "require_sign_in" || r.source.kind === "identity";

/** SHIELD: identity-aware access — the identity provider ids a rule set names. */
export function providersNamed(set: SecurityRuleSet): string[] {
	const ids = new Set<string>();
	for (const r of set.rules) {
		for (const id of r.action.signIn?.providers ?? []) ids.add(id);
		if (r.source.kind === "identity") for (const id of r.source.providers) ids.add(id);
	}
	return Array.from(ids);
}

/** Whether `path` is `prefix` or below it on a segment boundary (Edge's pathUnder). */
export function pathUnder(path: string, prefix: string): boolean {
	if (prefix === "/" || path === prefix) return true;
	return path.startsWith(prefix.endsWith("/") ? prefix : `${prefix}/`);
}
