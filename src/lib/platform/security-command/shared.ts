import { TACTICS, type TacticId } from "@/lib/platform/analyst/case-investigation/attack-story/mitre";
import type { EdgeCategory } from "@/lib/security/runtime-events/shared";

// SHIELD: Security command center — the Security workspace's home (/security).
// Client-safe: the types the one aggregate route answers with, and the pure
// rules the page and the route share. The page answers six questions in
// order, top to bottom:
//
//   1. who is accessing          Edge clients by kind, masked unless the
//                                caller may block (canSeeClientIps)
//   2. what they try to reach    apps and routes (Edge, RASP), data (guard),
//                                AI tools (AI security checks)
//   3. were they blocked         by layer: Edge/WAF, RASP, response rules, guard
//   4. is anything malicious     MITRE ATT&CK tactics, open detections, AI
//                                auto-block verdicts with their confidence
//   5. respond                   the live feed (Block, Challenge, Undo, Open
//                                case, Build attack story) and the decisions
//                                waiting for a person
//   6. AI use and policy         guard decisions, AI security checks, Shadow AI
//
// Prod ClickHouse is small: one aggregate read, bounded windows, LIMITs, and a
// short server cache shared per environment (lib/platform/security-command/cache.ts).

export const SCC_WINDOWS = ["1h", "24h"] as const;
export type SccWindow = (typeof SCC_WINDOWS)[number];
export const SCC_WINDOW_MS: Record<SccWindow, number> = { "1h": 3_600_000, "24h": 86_400_000 };
export const DEFAULT_SCC_WINDOW: SccWindow = "1h";
export const isSccWindow = (v: unknown): v is SccWindow => typeof v === "string" && (SCC_WINDOWS as readonly string[]).includes(v);

/** The page asks again no faster than this, and never while the tab is hidden. */
export const SCC_POLL_MS = 15_000;
export const SCC_MAX_BACKOFF_MS = 120_000;

/** How long the server keeps an answer, shared by everyone in the environment. */
export const SCC_CACHE_MS = {
	/** Prisma reads: the queue, blocks in force, cases, findings. */
	live: 10_000,
	/** ClickHouse reads over the last hour. */
	traffic1h: 15_000,
	/** ClickHouse reads over the last day: the same numbers move slowly. */
	traffic24h: 60_000,
	/** The compute-cost estimate (many reads, slow to change). */
	cost: 10 * 60_000,
} as const;

export const SCC_LIMITS = {
	clients: 40,
	feed: 30,
	queue: 20,
	blocks: 20,
	cases: 8,
	findings: 6,
	routes: 10,
	apps: 8,
	/** Response-rule records read for the queue: the last day's, newest first. */
	actionsRead: 200,
	/** Clients seen within this long count as "active now". */
	activeNowMs: 15 * 60_000,
} as const;

/** One part of the answer: there, refused by the caller's role, or not read. */
export type SccPart<T> = { state: "ok"; data: T } | { state: "denied" } | { state: "failed" };

export type SccCount = { value: string; count: number };

/** An Edge client in the window: its address only for those who may block it, else its network. */
export type SccClient = {
	/** What the caller sees and acts on: the address, or the network when masked. */
	client: string;
	network: string;
	masked: boolean;
	/** browser | bot | scanner | tool | unknown */
	kind: string;
	events: number;
	blocked: number;
	monitored: number;
	categories: EdgeCategory[];
	attacks: string[];
	routes: string[];
	apps: string[];
	first: string | null;
	last: string | null;
	tactic: TacticId | null;
	/** A challenge or block in force on it now. */
	active: { id: string; outcome: "blocked" | "challenged"; expiresAt: string | null } | null;
};

/** RASP attacks inside apps: no client, grouped by app and attack. */
export type SccRaspGroup = { app: string; attack: string; events: number; blocked: number; monitored: number; last: string | null; tactic: TacticId | null };

export type SccFeedItem =
	| { kind: "edge"; id: string; at: string | null; client: SccClient }
	| { kind: "rasp"; id: string; at: string | null; group: SccRaspGroup }
	| { kind: "rule"; id: string; at: string; action: SccRuleEvent };

export type SccRuleEvent = { id: string; ruleName: string; target: string; targetKind: string; outcome: string; decidedBy: string; expiresAt: string | null };

export const QUEUE_KINDS = ["pending", "ai_below", "would_block"] as const;
export type SccQueueKind = (typeof QUEUE_KINDS)[number];

/** Something waiting for a person. */
export type SccQueueItem = {
	id: string;
	kind: SccQueueKind;
	ruleName: string;
	targetKind: string;
	target: string;
	trigger: string;
	intended: string;
	observed: number;
	threshold: number;
	windowSeconds: number;
	/** The AI judge's confidence (0..1) and category, when it gave one. */
	confidence: number | null;
	category: string | null;
	createdAt: string;
};

export type SccBlock = { id: string; target: string; outcome: string; decidedBy: string; ruleName: string; expiresAt: string | null };
export type SccCase = { id: string; title: string; severity: string; status: string; owner: string | null; createdAt: string; slaDueAt: string | null };
export type SccFinding = { id: string; title: string; severity: string; kind: string; createdAt: string };

export const THREAT_LEVELS = ["quiet", "elevated", "high", "critical"] as const;
export type ThreatLevel = (typeof THREAT_LEVELS)[number];
export const THREAT_REASONS = ["exploit_reached_app", "critical_detection", "many_active_clients", "decisions_waiting", "active_clients", "monitored_attacks", "warning_detection"] as const;
export type ThreatReason = (typeof THREAT_REASONS)[number];

export type SccSeriesPoint = { at: string; blocked: number; monitored: number };

export type SccSnapshot = {
	window: SccWindow;
	generatedAt: string;
	strip: {
		threat: ThreatLevel;
		reasons: ThreatReason[];
		/** Distinct clients seen in the last 15 minutes; `activeNowCapped` when the read's LIMIT was reached. */
		activeNow: number;
		activeNowCapped: boolean;
		/** Response-rule challenges and blocks in force; null when the role may not see them. */
		blocksInForce: number | null;
		/** Addresses on the environment's own Edge deny list. */
		denyListed: number | null;
		/** Open critical and high (warning) detections. */
		openSevere: number | null;
		/** Cases nobody has started on. */
		awaitingTriage: number | null;
		pendingDecisions: number | null;
		series: SccSeriesPoint[];
		stepSeconds: number;
	};
	who: SccPart<{ clients: SccClient[]; kinds: SccCount[]; distinct: number }>;
	what: SccPart<{
		routes: { app: string; route: string; events: number; blocked: number; source: "edge" | "rasp" }[];
		apps: { app: string; events: number; blocked: number }[];
	}>;
	data: SccPart<{ apps: { app: string; outcome: string; events: number }[] }>;
	blocked: SccPart<{
		edge: { blocked: number; monitored: number; failed: number };
		rasp: { blocked: number; monitored: number };
		guard: { blocked: number; redacted: number; warned: number; allowed: number } | null;
	}>;
	malicious: SccPart<{ tactics: { id: TacticId; name: string; count: number }[]; attacks: SccCount[] }>;
	detections: SccPart<{ critical: number; warning: number; info: number; latest: SccFinding[]; shadowAi: number }>;
	feed: SccFeedItem[];
	queue: SccPart<SccQueueItem[]>;
	blocks: SccPart<SccBlock[]>;
	cases: SccPart<{ latest: SccCase[]; open: number; awaitingTriage: number; bySeverity: Record<string, number> }>;
	ai: SccPart<{ checks: { app: string; check: string; action: string; events: number }[]; enforced: number; total: number }>;
	/** What is set up; a new environment gets the checklist instead of empty widgets. */
	setup: { edge: boolean; waf: boolean; rasp: boolean; rules: boolean };
	/** SHIELD: identity-aware access — sign-in rules that active Edge instances cannot enforce (from heartbeats); null when unknown. */
	signInGaps?: { rules: number; instances: number } | null;
	/** What the caller may do; every action is checked again on the server. */
	can: { act: boolean; cases: boolean; clientIps: boolean };
	/** AI auto-block, as the organisation set it. */
	ai_auto_block: { on: boolean; threshold: number } | null;
	/** ClickHouse traffic was read at, and is kept for, this long. */
	cachedSeconds: number;
};

// ------------------------------------------------------------------ MITRE

/** The tactic an attack name points to (WAF categories and RASP attack types). */
const ATTACK_TACTIC: Record<string, TacticId> = {
	sqli: "TA0001",
	sql_injection: "TA0001",
	nosql_injection: "TA0001",
	xss: "TA0001",
	rfi: "TA0001",
	php: "TA0001",
	java: "TA0001",
	xxe: "TA0001",
	virtual_patch: "TA0001",
	rce: "TA0002",
	command_injection: "TA0002",
	shell_spawn: "TA0002",
	code_injection: "TA0002",
	deserialization: "TA0002",
	lfi: "TA0007",
	path_traversal: "TA0007",
	ssrf: "TA0007",
	file_write: "TA0040",
	outbound: "TA0010",
	scanner: "TA0043",
	protocol: "TA0043",
	deception: "TA0043",
	session_fixation: "TA0006",
};

/** Edge events that are not WAF matches, by what the rule catches. */
const CATEGORY_TACTIC: Record<EdgeCategory, TacticId | null> = {
	waf: null,
	decoy: "TA0043",
	ratelimit: "TA0040",
	access: "TA0001",
	reputation: "TA0043",
	openapi: "TA0043",
	inspection: "TA0010",
	budget: "TA0040",
	ai_app: "TA0002",
	bots: "TA0043",
	geo: "TA0001",
	agent_keys: "TA0006",
	// SHIELD: identity-aware access — refused sign-ins are attempts at initial access (valid accounts).
	sign_in: "TA0001",
	// SHIELD: AI attack agents — automated probing of the app is reconnaissance (active scanning).
	ai_agents: "TA0043",
	// SHIELD: network events — an IDS alert's tactic is its rule's own, a blocked name says nothing of one, firewall flows are traffic.
	ids: null,
	dns: null,
	netfw: null,
};

export function tacticOfAttack(attack: string): TacticId | null {
	const key = attack.trim().toLowerCase();
	if (!key) return null;
	if (ATTACK_TACTIC[key]) return ATTACK_TACTIC[key];
	if (key.includes("inject")) return "TA0001";
	if (key.includes("scan")) return "TA0043";
	return null;
}

export const tacticOfCategory = (category: EdgeCategory): TacticId | null => CATEGORY_TACTIC[category] ?? null;

/**
 * What a tactic bar counts, turned around for the drill-down: the Edge
 * categories filed under it, and which WAF attack names are (the known ones;
 * an unknown name containing "inject", containing "scan", or anything else,
 * as tacticCounts files them).
 */
export function tacticSources(tactic: TacticId): { categories: EdgeCategory[]; known: string[]; all: string[]; inject: boolean; scan: boolean; fallback: boolean } {
	const categories = (Object.keys(CATEGORY_TACTIC) as EdgeCategory[]).filter((c) => CATEGORY_TACTIC[c] === tactic);
	const all = Object.keys(ATTACK_TACTIC);
	return { categories, known: all.filter((a) => ATTACK_TACTIC[a] === tactic), all, inject: tactic === "TA0001", scan: tactic === "TA0043", fallback: tactic === "TA0001" };
}

/** The most telling tactic of one client: the first attack's, else its categories'. */
export function tacticOfClient(attacks: readonly string[], categories: readonly EdgeCategory[]): TacticId | null {
	for (const a of attacks) {
		const t = tacticOfAttack(a);
		if (t) return t;
	}
	for (const c of categories) {
		const t = tacticOfCategory(c);
		if (t) return t;
	}
	return categories.includes("waf") ? "TA0001" : null;
}

/** Counts per tactic, from Edge categories (non-WAF), WAF attacks and RASP attacks. Most first. */
export function tacticCounts(input: { categories: { category: EdgeCategory; count: number }[]; wafAttacks: SccCount[]; raspAttacks: SccCount[] }): { id: TacticId; name: string; count: number }[] {
	const out = new Map<TacticId, number>();
	const add = (t: TacticId | null, n: number) => {
		if (t && n > 0) out.set(t, (out.get(t) ?? 0) + n);
	};
	for (const c of input.categories) add(tacticOfCategory(c.category), c.count);
	for (const a of input.wafAttacks) add(tacticOfAttack(a.value) ?? "TA0001", a.count);
	for (const a of input.raspAttacks) add(tacticOfAttack(a.value), a.count);
	return Array.from(out, ([id, count]) => ({ id, name: TACTICS[id], count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
}

// ------------------------------------------------------------------ threat level

export type ThreatInput = {
	activeNow: number;
	/** RASP saw an attack inside an app and let it run (monitor mode). */
	raspMonitored: number;
	edgeMonitored: number;
	pending: number;
	critical: number;
	warning: number;
};

/** One word for the strip, with the reasons behind it (shown under it). */
export function threatLevel(i: ThreatInput): { level: ThreatLevel; reasons: ThreatReason[] } {
	const reasons: ThreatReason[] = [];
	if (i.raspMonitored > 0) reasons.push("exploit_reached_app");
	if (i.critical > 0) reasons.push("critical_detection");
	if (i.activeNow >= 10) reasons.push("many_active_clients");
	if (i.pending > 0) reasons.push("decisions_waiting");
	if (i.activeNow > 0 && i.activeNow < 10) reasons.push("active_clients");
	if (i.edgeMonitored > 0) reasons.push("monitored_attacks");
	if (i.warning > 0) reasons.push("warning_detection");
	let level: ThreatLevel = "quiet";
	if (reasons.length) level = "elevated";
	if (i.raspMonitored > 0 || i.critical > 0 || i.activeNow >= 10 || i.pending > 0) level = "high";
	if ((i.raspMonitored > 0 || i.critical > 0) && i.activeNow > 0) level = "critical";
	return { level, reasons };
}

// ------------------------------------------------------------------ actions

export const SCC_ACT_OPS = ["block", "challenge", "dismiss"] as const;
export type SccActOp = (typeof SCC_ACT_OPS)[number];

export const SCC_TTL_CHOICES = [15, 60, 240, 1440] as const;
export const SCC_LIMITS_TTL = { min: 1, max: 7 * 24 * 60, default: 60 } as const;

const ID = /^[A-Za-z0-9_-]{1,64}$/;
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

export type SccActInput =
	| { op: "block" | "challenge"; target: string; ttlMinutes: number; sourceActionId: string | null }
	| { op: "dismiss"; actionId: string };

/** A command-center action body, every field checked. The target's own checks are the guardrails' (act.ts). */
export function parseSccAct(body: unknown): SccActInput | { field: string } {
	if (!isObject(body)) return { field: "body" };
	const op = body.op;
	if (op === "dismiss") {
		if (typeof body.actionId !== "string" || !ID.test(body.actionId)) return { field: "actionId" };
		return { op, actionId: body.actionId };
	}
	if (op !== "block" && op !== "challenge") return { field: "op" };
	const target = typeof body.target === "string" ? body.target.trim() : "";
	if (!target || target.length > 64) return { field: "target" };
	const ttl = body.ttlMinutes === undefined ? SCC_LIMITS_TTL.default : body.ttlMinutes;
	if (typeof ttl !== "number" || !Number.isInteger(ttl) || ttl < SCC_LIMITS_TTL.min || ttl > SCC_LIMITS_TTL.max) return { field: "ttlMinutes" };
	let sourceActionId: string | null = null;
	if (body.sourceActionId !== undefined && body.sourceActionId !== null) {
		if (typeof body.sourceActionId !== "string" || !ID.test(body.sourceActionId)) return { field: "sourceActionId" };
		sourceActionId = body.sourceActionId;
	}
	return { op, target, ttlMinutes: ttl, sourceActionId };
}

export type SccCaseInput = { client: string; story: boolean; windowHours: number };
export const SCC_STORY_WINDOWS = [1, 2, 6, 12] as const;

export function parseSccCase(body: unknown): SccCaseInput | { field: string } {
	if (!isObject(body)) return { field: "body" };
	const client = typeof body.client === "string" ? body.client.trim() : "";
	if (!client || client.length > 64) return { field: "client" };
	if (body.story !== undefined && typeof body.story !== "boolean") return { field: "story" };
	const hours = body.windowHours === undefined ? 1 : body.windowHours;
	if (typeof hours !== "number" || !(SCC_STORY_WINDOWS as readonly number[]).includes(hours)) return { field: "windowHours" };
	return { client, story: body.story === true, windowHours: hours };
}

/** The request path of the one aggregate read. */
export const SCC_API = "/api/security/command-center";
