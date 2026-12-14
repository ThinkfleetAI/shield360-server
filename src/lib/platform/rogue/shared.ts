// SHIELD: AI Defense phase 3 — rogue score, attack chains and automatic
// containment. Client-safe: the shapes the routes answer with, the settings
// and their checks. Nothing here reaches a database, the network or a secret.
//
//   rogue score   0-100 per agent identity (AgentIdentity) from what Shield360
//                 already records about it in Postgres: authorization
//                 decisions, Shield Protect's gateway actions, the agent's
//                 own spend limit, the existing entity risk score and trap
//                 hits. Every factor names its evidence (score.ts).
//   attack chain  one external actor's recon -> probing -> exploitation ->
//                 data access within a window, from Edge request spans, Edge
//                 WAF and decoy events, RASP events joined by trace id,
//                 response-rule activity and trap hits (chains/).
//   containment   monitor (the default) records what would have happened;
//                 approve waits for a person; auto acts. An agent is
//                 contained by suspending its grants (undoable), optionally
//                 by its kill switch; an external actor by an Edge block or
//                 challenge through the response-rules path, with a TTL.

export const AID_ROGUE_API = "/api/ai-defense";
/** SHIELD: one Security command center — AI Defense containment, a tab of the Security command center (was Security → Rules → AI Defense, ?tab=defense, which redirects here). */
export const AID_ROGUE_PATH = "/security/ai-defense/containment";

export const CONTAIN_MODES = ["monitor", "approve", "auto"] as const;
export type ContainMode = (typeof CONTAIN_MODES)[number];

export const CHAIN_ACTIONS = ["block", "challenge"] as const;
export type ChainAction = (typeof CHAIN_ACTIONS)[number];

export const ROGUE_FACTORS = ["baseline_drift", "new_tools", "denied_calls", "sensitive_data", "spend_velocity", "injection_guard", "unusual_sequence", "detections", "trap_hits"] as const;
export type RogueFactorId = (typeof ROGUE_FACTORS)[number];

export const ROGUE_LEVELS = ["low", "elevated", "high", "critical"] as const;
export type RogueLevel = (typeof ROGUE_LEVELS)[number];

export const levelOf = (score: number): RogueLevel => (score >= 85 ? "critical" : score >= 70 ? "high" : score >= 40 ? "elevated" : "low");

/** Where a factor's evidence lives: a row id Shield360 keeps, never a value the agent sent. */
export type EvidenceRef = { kind: "decision" | "gateway_action" | "risk" | "trap" | "profile"; id: string; at?: string; note?: string };

export type RogueFactor = { id: RogueFactorId; points: number; max: number; detail: Record<string, number | string>; evidence: EvidenceRef[] };

export type RogueScoreView = {
	agentId: string;
	agentName: string;
	score: number;
	level: RogueLevel;
	factors: RogueFactor[];
	/** The window the score covers, and when it was computed. */
	windowStart: string;
	computedAt: string;
	/** False until the agent has a day of history: drift and new-tool factors stay at 0. */
	baselineReady: boolean;
};

export type RogueHistoryPoint = { score: number; computedAt: string };

/** host_compromise: a host agent saw the attack land on the machine (a shell from the web process, a reverse shell, an escape). */
export const CHAIN_STAGES = ["recon", "probing", "exploitation", "data_access", "host_compromise"] as const;
export type ChainStage = (typeof CHAIN_STAGES)[number];
export const stageRank = (s: ChainStage) => CHAIN_STAGES.indexOf(s);

export const ACTOR_KINDS = ["client_ip", "agent"] as const;
export type ActorKind = (typeof ACTOR_KINDS)[number];

export type ChainPace = "machine" | "human" | "unknown";

export type ChainEvidence = { source: "edge" | "waf" | "decoy" | "rasp" | "response" | "trap" | "gateway" | "host"; stage: ChainStage; count: number; ref?: string; label: string };

export type AttackChainView = {
	id: string;
	actorKind: ActorKind;
	/** A client address or network (as Edge reports it), or an agent identity id. */
	actor: string;
	stage: ChainStage;
	stages: ChainStage[];
	pace: ChainPace;
	breadth: number;
	mutation: number;
	/** 0-1: how likely the actor is an autonomous (AI or scripted) attacker. */
	likelihood: number;
	/** Confirmed: over the threshold at probing or later, or a fast-path signal. */
	confirmed: boolean;
	fastPath: FastPath | null;
	reasons: ChainReason[];
	evidence: ChainEvidence[];
	firstSeen: string;
	lastSeen: string;
	/** The containment it led to, if any (a response action id). */
	responseActionId: string | null;
	/** That response action's outcome now (blocked, pending_approval, undone…), or null. */
	responseOutcome: string | null;
	timeToContainMs: number | null;
};

/** Signals strong enough to act on at once, whatever the likelihood. */
export const FAST_PATHS = ["trap_hit", "rasp_plus_probing", "machine_breadth", "host_compromise"] as const;
export type FastPath = (typeof FAST_PATHS)[number];

export const CHAIN_REASONS = ["machine_pace", "human_pace", "broad_paths", "very_broad_paths", "payload_mutation", "heavy_mutation", "stages", "automation_client", "trap_hit", "rasp_reached_app", "data_access", "host_compromise"] as const;
export type ChainReasonCode = (typeof CHAIN_REASONS)[number];
export type ChainReason = { code: ChainReasonCode; value: number };

export type AiDefenseSettingsView = {
	agentMode: ContainMode;
	/** Score (1-100) at or above which an agent is contained. */
	agentThreshold: number;
	/** Also pull the kill switch (revokes the token; not undoable by release). */
	agentKill: boolean;
	/** Own agents never contained automatically. */
	exemptAgentIds: string[];
	chainMode: ContainMode;
	/** Autonomous-attacker likelihood (0.5-0.99) at or above which a chain is confirmed. */
	chainThreshold: number;
	chainAction: ChainAction;
	chainTtlMinutes: number;
	/** Containments (agents and actors together) one run may take; more and it takes none and alerts. */
	maxActionsPerRun: number;
	updatedAt: string | null;
	updatedByUserId: string | null;
};

export const AID_LIMITS = {
	minAgentThreshold: 10,
	maxAgentThreshold: 100,
	minChainThreshold: 0.5,
	maxChainThreshold: 0.99,
	minTtlMinutes: 1,
	maxTtlMinutes: 7 * 24 * 60,
	minActions: 1,
	maxActions: 20,
	exemptAgents: 200,
	/** The longest window a chain read covers (raw spans). */
	maxChainWindowMs: 3_600_000,
	listed: 100,
} as const;

export const AID_DEFAULTS: Omit<AiDefenseSettingsView, "updatedAt" | "updatedByUserId"> = {
	agentMode: "monitor",
	agentThreshold: 80,
	agentKill: false,
	exemptAgentIds: [],
	chainMode: "monitor",
	chainThreshold: 0.85,
	chainAction: "block",
	chainTtlMinutes: 60,
	maxActionsPerRun: 5,
};

export const CONTAINMENT_STATUSES = ["monitored", "pending_approval", "contained", "released", "rejected", "held", "failed"] as const;
export type ContainmentStatus = (typeof CONTAINMENT_STATUSES)[number];

export type ContainmentView = {
	id: string;
	agentId: string;
	agentName: string;
	status: ContainmentStatus;
	mode: ContainMode;
	score: number;
	threshold: number;
	factors: RogueFactor[];
	grants: number;
	dataAuthorizations: number;
	killed: boolean;
	reason: string | null;
	decidedBy: "system" | "person";
	createdAt: string;
	releasedAt: string | null;
	/** Detection (the first event of the burst that crossed) to containment recorded, in ms. */
	timeToContainMs: number | null;
};

/** What a person should do next about a score, a chain or a containment: always exactly one. */
export const NEXT_ACTIONS = ["contain", "approve", "review", "release", "mark_normal", "none"] as const;
export type NextAction = (typeof NEXT_ACTIONS)[number];

/** A signal Shield360 could not read, and what fixes it (never a silent zero). */
export const SIGNAL_GAPS = ["no_gateway", "no_edge", "no_rasp", "no_traps", "scores_unreadable", "chains_unreadable", "containments_unreadable"] as const;
export type SignalGap = (typeof SIGNAL_GAPS)[number];

/** Detection to containment, over the last day. */
export type TimeToContain = { count: number; medianMs: number | null; p95Ms: number | null };

export type AiDefenseOverview = {
	settings: AiDefenseSettingsView;
	gaps: SignalGap[];
	timeToContain: TimeToContain;
	scores: RogueScoreView[];
	containments: ContainmentView[];
	chains: AttackChainView[];
	/** SHIELD: AI Defense — chains a response action acted on in the last day (the time-to-contain stat's window). */
	containedChains: AttackChainView[];
	/** Presentation only: the routes check again. */
	canManage: boolean;
	canContain: boolean;
	/** Agent scores and containments need agent authorization's read permission. */
	canSeeAgents: boolean;
	parts: { scores: boolean; containments: boolean; chains: boolean };
};

export const CONTAINMENT_OPS = ["approve", "reject", "release"] as const;
export type ContainmentOp = (typeof CONTAINMENT_OPS)[number];

const ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isRogueId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const intIn = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

export type SettingsInput = Omit<AiDefenseSettingsView, "updatedAt" | "updatedByUserId">;
export type SettingsParse = { ok: true; settings: SettingsInput } | { ok: false; field: string };

/** A settings body, every field checked; a field left out keeps `current`. */
export function parseAiDefenseSettings(body: unknown, current: SettingsInput = AID_DEFAULTS): SettingsParse {
	if (!isObject(body)) return { ok: false, field: "body" };
	const v = { ...current, ...body } as Record<string, unknown>;
	if (!oneOf(CONTAIN_MODES, v.agentMode)) return { ok: false, field: "agentMode" };
	if (!intIn(v.agentThreshold, AID_LIMITS.minAgentThreshold, AID_LIMITS.maxAgentThreshold)) return { ok: false, field: "agentThreshold" };
	if (typeof v.agentKill !== "boolean") return { ok: false, field: "agentKill" };
	if (!Array.isArray(v.exemptAgentIds) || v.exemptAgentIds.length > AID_LIMITS.exemptAgents || !v.exemptAgentIds.every(isRogueId)) return { ok: false, field: "exemptAgentIds" };
	if (!oneOf(CONTAIN_MODES, v.chainMode)) return { ok: false, field: "chainMode" };
	if (typeof v.chainThreshold !== "number" || !Number.isFinite(v.chainThreshold) || v.chainThreshold < AID_LIMITS.minChainThreshold || v.chainThreshold > AID_LIMITS.maxChainThreshold) {
		return { ok: false, field: "chainThreshold" };
	}
	if (!oneOf(CHAIN_ACTIONS, v.chainAction)) return { ok: false, field: "chainAction" };
	if (!intIn(v.chainTtlMinutes, AID_LIMITS.minTtlMinutes, AID_LIMITS.maxTtlMinutes)) return { ok: false, field: "chainTtlMinutes" };
	if (!intIn(v.maxActionsPerRun, AID_LIMITS.minActions, AID_LIMITS.maxActions)) return { ok: false, field: "maxActionsPerRun" };
	return {
		ok: true,
		settings: {
			agentMode: v.agentMode,
			agentThreshold: v.agentThreshold,
			agentKill: v.agentKill,
			exemptAgentIds: Array.from(new Set(v.exemptAgentIds as string[])),
			chainMode: v.chainMode,
			chainThreshold: Math.round(v.chainThreshold * 100) / 100,
			chainAction: v.chainAction,
			chainTtlMinutes: v.chainTtlMinutes,
			maxActionsPerRun: v.maxActionsPerRun,
		},
	};
}

/**
 * Whether a change gives automatic containment of agents more power than it
 * had: a mode that acts, a lower threshold while it acts, the kill switch, or
 * an agent taken off the exempt list. Such a change needs the kill switch's
 * own permission (the settings route), because the run acts as whoever saved.
 */
export function raisesAgentPower(before: SettingsInput, after: SettingsInput): boolean {
	if (after.agentMode === "monitor") return false;
	if (before.agentMode !== after.agentMode) return true;
	if (after.agentThreshold < before.agentThreshold) return true;
	if (after.agentKill && !before.agentKill) return true;
	return before.exemptAgentIds.some((id) => !after.exemptAgentIds.includes(id));
}

export function parseContainmentOp(body: unknown): ContainmentOp | null {
	return isObject(body) && oneOf(CONTAINMENT_OPS, body.op) ? body.op : null;
}
