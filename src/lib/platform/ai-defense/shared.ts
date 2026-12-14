// SHIELD: AI Defense command center — Security → AI Defense (/security/ai-defense).
// Client-safe: the shapes the one aggregate route answers with, and the
// constants the page and the route share. Nothing here reaches a database,
// the network or a secret.
//
// The page answers, top to bottom:
//   strip           active incidents, agents contained, AI attackers trapped
//                   or blocked in the last hour, spend at risk
//   attackers       "AI attacking you": external clients by client type,
//                   blocks and challenges, trap and decoy hits, Edge WAF and
//                   RASP attacks by category
//   roster          "Your AI": the live agent roster (identities, gateway
//                   activity, risky actions, Protect decisions, kill switch,
//                   spend against budget, rogue score)
//   queue           decisions waiting for a person, each through the flow
//                   that already exists (response rules, gateway approvals,
//                   the RASP decision queue, the kill switch)
//
// Every number has a source, a window and a unit; a part that could not be
// read, that the role does not reach, or that no producer exists for yet says
// so instead of showing a zero.

export const AID_API = "/api/security/ai-defense";
export const AID_PATH = "/security/ai-defense";

/** The window every live figure covers: the last hour. */
export const AID_WINDOW_MS = 3_600_000;
/** Drill-down timelines cover the last day (Postgres only). */
export const AID_ACTOR_WINDOW_MS = 86_400_000;

/** The page asks again this often while visible (the live-poll hook never goes below 15 s). */
export const AID_POLL_MS = 15_000;
export const AID_MAX_BACKOFF_MS = 120_000;

/** How long the server keeps an answer, shared by every viewer of the environment. */
export const AID_CACHE_MS = {
	/** ClickHouse reads over the last hour. */
	traffic: 15_000,
	/** Postgres reads. */
	live: 10_000,
	/** Past its ttl, an answer is still served for this long while one refresh runs. */
	stale: 45_000,
} as const;

export const AID_LIMITS = { roster: 50, queue: 20, operators: 8, attacks: 10, cases: 5, timeline: 60, setupRows: 200, attention: 12, names: 3 } as const;

/** An Edge instance that has not reported for this long counts as not reporting. */
export const AID_EDGE_STALE_MS = 10 * 60_000;

/** Share of an agent's daily budget at which its spend counts as at risk. */
export const AID_SPEND_AT_RISK_SHARE = 0.8;

export const AID_PANELS = ["attackers", "roster", "queue", "incidents"] as const;
export type AidPanel = (typeof AID_PANELS)[number];
export const isAidPanel = (v: unknown): v is AidPanel => typeof v === "string" && (AID_PANELS as readonly string[]).includes(v);

/** A part as the caller sees it: refused by their role, not read, not produced yet, or read. */
export type AidPart<T> = { state: "denied" } | { state: "failed" } | { state: "unavailable"; reason: "not_yet_available" } | { state: "ok"; data: T };

export const CLIENT_TYPES = ["human", "verified_agent", "unverified_automation", "suspected_ai_agent"] as const;
export type ClientType = (typeof CLIENT_TYPES)[number];

/** Where the client-type split came from: the Defend classifier (phase 1) or what exists today. */
export type ClientTypeSource = "defend" | "derived";

export type ClientTypeCounts = Record<ClientType, number | null> & { unclassified: number | null };

export type AidCount = { value: string; count: number };

export type AidAttackers = {
	clientTypes: { source: ClientTypeSource; counts: ClientTypeCounts; unit: "events" };
	/** Edge decisions over the hour: blocked (incl. challenged), monitored. */
	decisions: { blocked: number; challenged: number; monitored: number; fakeCrawlers: number; inboundDenied: number | null };
	/** Decoys and traps. `defend` is null until phase 1's traps report. */
	traps: {
		edgeDecoy: number;
		raspDecoy: number;
		defend: { llmTripwires: number; fakeMcpTools: number; tarpit: number } | null;
		/** SHIELD: dynamic honeypots — Edge's trap actors (null: not read). Hits are in edgeDecoy already. */
		honeypots?: { hits: number; actors: number; linkedActors: number; blocked: number; tripwires: number; leaks?: { from: string; usedBy: string }[]; tests?: number } | null;
	};
	/** WAF attack categories (sqli, xss…) and RASP attack types, last hour. */
	attacks: {
		waf: AidCount[];
		rasp: AidCount[];
		/** SHIELD: protection triangle — where attacks were caught (null: not read). */
		caught?: { edgeOnly: number; appOnly: number; both: number } | null;
	};
	/** Inbound agents that presented themselves, by operator (needs agent_authorization.read). */
	operators: { id: string; name: string; domain: string; verified: number; denied: number; last: string | null }[] | null;
	/** What answered: the reads that worked. */
	sources: { edge: boolean; rasp: boolean; inbound: boolean | null };
	/** SHIELD: host agent — caught on host over the window (null: the read failed; absent: not available). */
	host?: { hosts: number; detections: number; critical: number; acted: number; byKind: { kind: string; count: number }[] } | null;
};

export type AidKillState = "active" | "killed";

export type AidAgent = {
	id: string;
	name: string;
	riskTier: string | null;
	enrolled: boolean;
	lastUsedAt: string | null;
	kill: { state: AidKillState; at: string | null; reason: string; automatic: boolean | null };
	gateway: { calls: number; denied: number; awaitingApproval: number; risky: number };
	/** Authorization decisions over the hour (Shield Protect / agent authorization). */
	decisions: { allowed: number; denied: number; needsApproval: number };
	/** Model spend counted against the agent's limits, today (UTC), and its daily budget. */
	spend: { today: number; dailyBudget: number | null; share: number | null };
	/** Phase 3's rogue score; null until it reports. */
	rogue: { score: number; level: string } | null;
};

export type AidRoster = {
	agents: AidAgent[];
	total: number;
	protectMode: string | null;
	rogueAvailable: boolean;
};

export type AidQueueItem =
	| { kind: "response_rule"; id: string; title: string; target: string; createdAt: string }
	| { kind: "gateway_approval"; id: string; agentId: string; agentName: string; tool: string; createdAt: string; expiresAt: string }
	| { kind: "rasp"; app: string; attack: string; monitored: number }
	| { kind: "killed_agent"; agentId: string; agentName: string; at: string | null; reason: string };

export type AidQueue = {
	items: AidQueueItem[];
	/** Which flows the caller may see (each is its own permission). */
	reach: { responseRules: boolean; gatewayApprovals: boolean; rasp: boolean; killSwitch: boolean };
};

export type AidIncidents = { open: number; awaitingTriage: number; latest: { id: string; title: string; severity: string; status: string; createdAt: string }[] };

/** Honest status of a layer: enforcing, only reporting, off, or not installed. */
export type ProtectionState = "active" | "monitor" | "off" | "not_installed";

export type AidStatus = {
	edge: { state: ProtectionState; instances: number; unhealthy: number };
	rasp: { state: ProtectionState; active: number; monitor: number; off: number };
	/** The agent gateway's Protect mode: enforced → active, warn/observe → monitor. */
	gateway: { state: ProtectionState; mode: string | null };
	defend: { state: ProtectionState };
};

export const ATTENTION_SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type AttentionSeverity = (typeof ATTENTION_SEVERITIES)[number];

/** One thing to look at now: one plain sentence (what, where, how bad), and one next step. Repeats are one item with a count. */
export type AidAttention = {
	id: string;
	severity: AttentionSeverity;
	/** Issue or setup gap. */
	kind: "issue" | "setup";
	text: string;
	count: number;
	action: { label: string; href: string } | null;
};

export type AidScope = "full" | "agents";

export type AidSnapshot = {
	generatedAt: string;
	window: { start: string; end: string };
	/** What needs attention now, most severe first. */
	attention: AidAttention[];
	/** Each layer's status, null where the caller's role does not reach that layer. */
	status: { [K in keyof AidStatus]: AidStatus[K] | null };
	/** full: the runtime-protection view; agents: only "Your AI" (agent_authorization.read alone). */
	scope: AidScope;
	strip: {
		activeIncidents: number | null;
		agentsContained: number | null;
		aiAttackersStopped: number | null;
		spendAtRisk: number | null;
	};
	attackers: AidPart<AidAttackers>;
	roster: AidPart<AidRoster>;
	queue: AidPart<AidQueue>;
	incidents: AidPart<AidIncidents>;
	/** What is installed, for the empty state's setup hint. */
	/** What is installed, null where the role does not reach that layer. */
	setup: { edge: boolean | null; rasp: boolean | null; gateway: boolean | null; defend: boolean | null };
	can: { act: boolean; decideApprovals: boolean; killSwitch: boolean; decideRasp: boolean };
	/** Parts that could not be read; the rest is still shown. */
	unavailable: string[];
	cachedSeconds: number;
};

// ---------------------------------------------------------------- drill-down

export const ACTOR_KINDS = ["agent", "inbound_operator"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];
export const isActorKind = (v: unknown): v is ActorKind => typeof v === "string" && (ACTOR_KINDS as readonly string[]).includes(v);

/** Ids in this feature are cuids or operator ids: letters, digits, dot, dash, underscore, colon. */
export const ACTOR_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export type AidTimelineEvent = {
	at: string;
	kind: "kill" | "reinstate" | "gateway" | "decision" | "approval" | "inbound";
	/** A short label: the tool, the dimension and target, the decision. */
	label: string;
	outcome: string;
	/** An existing Security page that shows this record. */
	href: string | null;
	/** SHIELD: security drill-down — the stored record itself (ids, names, outcomes and times; never tool arguments, tokens or addresses). */
	record?: Record<string, string | number | boolean | null>;
};

export type AidActorTimeline = { kind: ActorKind; id: string; name: string; href: string; events: AidTimelineEvent[]; window: { start: string; end: string } };

/** Existing pages the command center links to (all Security's). */
export const AID_LINKS = {
	agent: (id: string) => `/agent-authorization?agent=${encodeURIComponent(id)}`,
	inbound: "/agent-authorization?view=inbound",
	protect: "/agent-authorization?view=protect",
	approvals: "/agent-access",
	raspQueue: "/compliance/rasp-decisions",
	// SHIELD: security drill-down — one app's attacks of one kind on the RASP attacks page.
	raspGroup: (app: string, attack: string) => `/security/rasp?${new URLSearchParams({ app, attack }).toString()}`,
	// SHIELD: security drill-down — Defend's events (trap hits with their clients) under Rules → Protection settings.
	defendEvents: "/security/rules?tab=settings&section=layers",
	responseRules: "/security/rules",
	cases: "/cases",
	case: (id: string) => `/cases?case=${encodeURIComponent(id)}`,
	wafCategory: (category: string) => `/security/waf?${new URLSearchParams({ category }).toString()}`,
	raspAttacks: "/security/rasp",
	edgeSetup: "/security/waf/edge",
	// SHIELD: dynamic honeypots — the Honeypots view; SHIELD: Edge firewall rules — under Rules → Protection settings now.
	honeypots: "/security/rules?tab=settings&section=honeypots",
	raspSetup: "/security/rasp/rules",
	// SHIELD: host agent.
	hosts: "/security/hosts",
} as const;
