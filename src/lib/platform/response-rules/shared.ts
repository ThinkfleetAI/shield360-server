import { isAddressOrCidr } from "@/lib/platform/edge/waf-settings";
import { RASP_ATTACK_TYPES } from "@/lib/security/rasp/types";

// SHIELD: response rules — alarms that act on Edge traffic by themselves.
// Client-safe: the console checks input with the same functions the routes do.
//
// A rule is a trigger (a windowed count over the environment's Edge request
// spans, per client address, network owner or agent key), an action and its
// guardrails:
//
//   mode         monitor (default) records what the rule would have done;
//                enforce acts
//   TTL          every challenge and block ends by itself (default 60 min)
//   allow list   checked before any action; private and loopback addresses,
//                Edge's own allow list and the addresses people use the
//                console from are never acted on either
//   approval     optional: the action waits for a person
//   cooldown     a rule acts on one target at most once per cooldown
//
// Only a client address can be challenged or blocked: Edge's lists are lists
// of addresses. A network owner or an agent key trips an alert.

export { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";

// SHIELD: RASP triggers — rasp_attacks counts the runtime attacks RASP found
// in requests, per client address: each RASP event's trace joined to the Edge
// request span of the same trace (query.ts). An app not behind Edge has no
// client address, so its findings are never counted against anyone.
export const RESPONSE_TRIGGERS = ["request_rate", "path_scan", "waf_matches", "auth_failures", "error_spike", "ai_tokens", "rasp_attacks"] as const;
export type ResponseTrigger = (typeof RESPONSE_TRIGGERS)[number];

export const RESPONSE_GROUPS = ["client_ip", "asn", "agent_key"] as const;
export type ResponseGroup = (typeof RESPONSE_GROUPS)[number];

/** Which targets each trigger can count by. AI tokens are counted per agent key only. */
export const TRIGGER_GROUPS: Record<ResponseTrigger, readonly ResponseGroup[]> = {
	request_rate: ["client_ip", "asn"],
	path_scan: ["client_ip", "asn"],
	waf_matches: ["client_ip", "asn"],
	auth_failures: ["client_ip", "asn"],
	error_spike: ["client_ip", "asn"],
	ai_tokens: ["agent_key"],
	rasp_attacks: ["client_ip", "asn"],
};

/**
 * SHIELD: what a trigger may be narrowed to (empty: everything it counts).
 * rasp_attacks: RASP attack types (the start-up baseline has no request);
 * waf_matches: the attack categories Edge's WAF reports (crs-rules.json
 * `category`, as the rules engine maps them in compile.ts CRS_CATEGORIES_OF).
 */
export const RASP_TRIGGER_TYPES = RASP_ATTACK_TYPES.filter((t) => t !== "baseline");
export const WAF_TRIGGER_CATEGORIES = ["sqli", "xss", "rce", "lfi", "rfi", "ssrf", "ssti", "injection-php", "injection-java"] as const;
export const TRIGGER_FILTERS: Partial<Record<ResponseTrigger, readonly string[]>> = {
	rasp_attacks: RASP_TRIGGER_TYPES,
	waf_matches: WAF_TRIGGER_CATEGORIES,
};

export const RESPONSE_ACTIONS = ["alert", "challenge", "block"] as const;
export type ResponseActionKind = (typeof RESPONSE_ACTIONS)[number];
/** Actions that change what Edge does; the rest only record and alert. */
export const ENFORCING_ACTIONS: readonly ResponseActionKind[] = ["challenge", "block"];

export const RESPONSE_MODES = ["monitor", "enforce"] as const;
export type ResponseMode = (typeof RESPONSE_MODES)[number];

export const RESPONSE_OUTCOMES = ["monitored", "alerted", "challenged", "blocked", "pending_approval", "rejected", "undone", "expired", "skipped"] as const;
export type ResponseOutcome = (typeof RESPONSE_OUTCOMES)[number];
/** Outcomes Edge enforces while they last. */
export const ACTIVE_OUTCOMES: readonly ResponseOutcome[] = ["challenged", "blocked"];

/** The AI actions an organisation may let the judge take by itself. */
export const AI_ACTIONS = ["challenge", "block"] as const;
export type AiAction = (typeof AI_ACTIONS)[number];

export const RESPONSE_LIMITS = {
	name: 80,
	note: 200,
	/** Windows are short: the trigger is a burst, and prod reads must stay small. */
	minWindowSeconds: 30,
	maxWindowSeconds: 600,
	minTtlMinutes: 1,
	maxTtlMinutes: 7 * 24 * 60,
	minCooldownMinutes: 1,
	maxCooldownMinutes: 24 * 60,
	maxThreshold: 1e12,
	rulesPerEnvironment: 50,
	allowEntries: 500,
	agentKey: 64,
	minAiThreshold: 0.5,
	maxAiThreshold: 0.99,
} as const;

export const RESPONSE_DEFAULTS = {
	mode: "monitor" as ResponseMode,
	blockTtlMinutes: 60,
	cooldownMinutes: 15,
	windowSeconds: 60,
	aiThreshold: 0.9,
	aiActions: ["block"] as AiAction[],
};

export type ResponseRuleInput = {
	name: string;
	enabled: boolean;
	mode: ResponseMode;
	trigger: ResponseTrigger;
	groupBy: ResponseGroup;
	threshold: number;
	windowSeconds: number;
	action: ResponseActionKind;
	blockTtlMinutes: number;
	cooldownMinutes: number;
	requireApproval: boolean;
	/** SHIELD: RASP triggers — attack types or WAF categories counted (TRIGGER_FILTERS); empty: all. */
	filter: string[];
};

export type ResponseRuleView = ResponseRuleInput & { id: string; lastFiredAt: string | null; updatedAt: string };

export type AiVerdict = {
	isAttack: boolean;
	confidence: number;
	/** A MITRE ATT&CK technique id (T1110, T1595.002) when the judge named one, else a short category. */
	category: string;
	reasoning: string;
};

/** What is stored: the verdict and the model, or why there is none. */
export type StoredVerdict = (AiVerdict & { model?: string; runId?: string | null }) | { unavailable: string };

export type ResponseActionView = {
	id: string;
	ruleId: string;
	ruleName: string;
	targetKind: ResponseGroup;
	target: string;
	trigger: ResponseTrigger;
	observed: number;
	threshold: number;
	windowSeconds: number;
	summary: Record<string, number>;
	intended: ResponseActionKind;
	mode: ResponseMode;
	outcome: ResponseOutcome;
	reason: string | null;
	decidedBy: "rule" | "ai" | "person";
	aiVerdict: StoredVerdict | null;
	expiresAt: string | null;
	undoneAt: string | null;
	createdAt: string;
};

export type ResponseSettingsView = { aiAutoBlock: boolean; aiThreshold: number; aiActions: AiAction[]; updatedAt: string | null };

export type AllowEntryView = { id: string; value: string; note: string | null; createdAt: string };

export type ResponseOverview = {
	rules: ResponseRuleView[];
	allowList: AllowEntryView[];
	actions: ResponseActionView[];
	settings: ResponseSettingsView;
	canManage: boolean;
	/** The address the caller is using now: never acted on from the console. */
	callerAddress: string | null;
};

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const oneOf = <T extends string>(list: readonly T[], v: unknown): v is T => typeof v === "string" && (list as readonly string[]).includes(v);
const intIn = (v: unknown, min: number, max: number): v is number => typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;

export const RESPONSE_ID = /^[A-Za-z0-9_-]{1,64}$/;
export const isResponseId = (v: unknown): v is string => typeof v === "string" && RESPONSE_ID.test(v);

/** An agent model key id as Edge reports it (shield360.agent.model_key). */
const AGENT_KEY = /^[A-Za-z0-9_-]{1,64}$/;

export type RuleParse = { ok: true; rule: ResponseRuleInput } | { ok: false; field: string };

/** A rule body, every field checked. Nothing is defaulted silently except the guardrails' defaults. */
export function parseRuleBody(body: unknown): RuleParse {
	if (!isObject(body)) return { ok: false, field: "body" };
	const L = RESPONSE_LIMITS;
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > L.name) return { ok: false, field: "name" };
	if (!oneOf(RESPONSE_TRIGGERS, body.trigger)) return { ok: false, field: "trigger" };
	if (!oneOf(RESPONSE_GROUPS, body.groupBy) || !TRIGGER_GROUPS[body.trigger].includes(body.groupBy)) return { ok: false, field: "groupBy" };
	if (typeof body.threshold !== "number" || !Number.isFinite(body.threshold) || body.threshold <= 0 || body.threshold > L.maxThreshold) return { ok: false, field: "threshold" };
	const windowSeconds = body.windowSeconds === undefined ? RESPONSE_DEFAULTS.windowSeconds : body.windowSeconds;
	if (!intIn(windowSeconds, L.minWindowSeconds, L.maxWindowSeconds)) return { ok: false, field: "windowSeconds" };
	if (!oneOf(RESPONSE_ACTIONS, body.action)) return { ok: false, field: "action" };
	// Edge's lists hold addresses: a network owner or an agent key can only alert.
	if (body.action !== "alert" && body.groupBy !== "client_ip") return { ok: false, field: "action" };
	const mode = body.mode === undefined ? RESPONSE_DEFAULTS.mode : body.mode;
	if (!oneOf(RESPONSE_MODES, mode)) return { ok: false, field: "mode" };
	// The TTL is required: there is no block without an end.
	const blockTtlMinutes = body.blockTtlMinutes === undefined ? RESPONSE_DEFAULTS.blockTtlMinutes : body.blockTtlMinutes;
	if (!intIn(blockTtlMinutes, L.minTtlMinutes, L.maxTtlMinutes)) return { ok: false, field: "blockTtlMinutes" };
	const cooldownMinutes = body.cooldownMinutes === undefined ? RESPONSE_DEFAULTS.cooldownMinutes : body.cooldownMinutes;
	if (!intIn(cooldownMinutes, L.minCooldownMinutes, L.maxCooldownMinutes)) return { ok: false, field: "cooldownMinutes" };
	const enabled = body.enabled === undefined ? true : body.enabled;
	const requireApproval = body.requireApproval === undefined ? false : body.requireApproval;
	if (typeof enabled !== "boolean") return { ok: false, field: "enabled" };
	if (typeof requireApproval !== "boolean") return { ok: false, field: "requireApproval" };
	const filter = parseFilter(body.trigger, body.filter);
	if (!filter) return { ok: false, field: "filter" };
	return {
		ok: true,
		rule: { name, enabled, mode, trigger: body.trigger, groupBy: body.groupBy, threshold: body.threshold, windowSeconds, action: body.action, blockTtlMinutes, cooldownMinutes, requireApproval, filter },
	};
}

/** SHIELD: RASP triggers — a trigger's filter, sorted and unique; only triggers that have one may name values. */
export function parseFilter(trigger: ResponseTrigger, raw: unknown): string[] | null {
	if (raw === undefined || raw === null) return [];
	const allowed = TRIGGER_FILTERS[trigger] ?? [];
	if (!Array.isArray(raw) || raw.length > allowed.length) return null;
	if (!raw.every((v) => typeof v === "string" && allowed.includes(v))) return null;
	return Array.from(new Set(raw as string[])).sort();
}

export type SettingsParse = { ok: true; settings: Omit<ResponseSettingsView, "updatedAt"> } | { ok: false; field: string };

export function parseSettingsBody(body: unknown): SettingsParse {
	if (!isObject(body)) return { ok: false, field: "body" };
	if (typeof body.aiAutoBlock !== "boolean") return { ok: false, field: "aiAutoBlock" };
	const t = body.aiThreshold === undefined ? RESPONSE_DEFAULTS.aiThreshold : body.aiThreshold;
	if (typeof t !== "number" || !Number.isFinite(t) || t < RESPONSE_LIMITS.minAiThreshold || t > RESPONSE_LIMITS.maxAiThreshold) return { ok: false, field: "aiThreshold" };
	const actions = body.aiActions === undefined ? RESPONSE_DEFAULTS.aiActions : body.aiActions;
	if (!Array.isArray(actions) || actions.length > AI_ACTIONS.length || !actions.every((a) => oneOf(AI_ACTIONS, a))) return { ok: false, field: "aiActions" };
	return { ok: true, settings: { aiAutoBlock: body.aiAutoBlock, aiThreshold: Math.round(t * 100) / 100, aiActions: Array.from(new Set(actions as AiAction[])) } };
}

/** An allow-list entry: an address, a network, a network owner ("as:<number>") or an agent key id ("key:<id>"). */
export function parseAllowValue(raw: unknown): string | null {
	if (typeof raw !== "string") return null;
	const v = raw.trim();
	if (!v || v.length > 80) return null;
	if (v.startsWith("key:")) return AGENT_KEY.test(v.slice(4)) && v.length - 4 <= RESPONSE_LIMITS.agentKey ? v : null;
	if (v.toLowerCase().startsWith("as:")) return /^[1-9]\d{0,9}$/.test(v.slice(3)) ? `as:${v.slice(3)}` : null;
	return isAddressOrCidr(v) ? canonical(v) : null;
}

export function parseAllowBody(body: unknown): { value: string; note: string | null } | null {
	if (!isObject(body)) return null;
	const value = parseAllowValue(body.value);
	if (!value) return null;
	if (body.note !== undefined && body.note !== null && typeof body.note !== "string") return null;
	const note = typeof body.note === "string" ? body.note.trim().slice(0, RESPONSE_LIMITS.note) || null : null;
	return { value, note };
}

export const ACTION_OPS = ["undo", "approve", "reject"] as const;
export type ActionOp = (typeof ACTION_OPS)[number];
export function parseActionOp(body: unknown): ActionOp | null {
	return isObject(body) && oneOf(ACTION_OPS, body.op) ? body.op : null;
}

/** The same address however it is spelt: lower case, a full-length prefix dropped. */
export function canonical(address: string): string {
	const [ip, len] = address.trim().toLowerCase().split("/");
	const full = ip.includes(":") ? "128" : "32";
	return len === undefined || len === full ? ip : `${ip}/${len}`;
}

/** Seconds left on an active action, or null. */
export function ttlRemainingSeconds(view: Pick<ResponseActionView, "outcome" | "expiresAt">, now = Date.now()): number | null {
	if (!view.expiresAt || !ACTIVE_OUTCOMES.includes(view.outcome)) return null;
	const left = Math.ceil((new Date(view.expiresAt).getTime() - now) / 1000);
	return left > 0 ? left : 0;
}

/** A rule's starting point for each trigger: sensible, and in monitor mode. */
export const TRIGGER_DEFAULTS: Record<ResponseTrigger, { threshold: number; groupBy: ResponseGroup; action: ResponseActionKind }> = {
	request_rate: { threshold: 600, groupBy: "client_ip", action: "challenge" },
	path_scan: { threshold: 30, groupBy: "client_ip", action: "block" },
	waf_matches: { threshold: 20, groupBy: "client_ip", action: "block" },
	auth_failures: { threshold: 20, groupBy: "client_ip", action: "challenge" },
	error_spike: { threshold: 100, groupBy: "client_ip", action: "alert" },
	ai_tokens: { threshold: 500_000, groupBy: "agent_key", action: "alert" },
	rasp_attacks: { threshold: 5, groupBy: "client_ip", action: "block" },
};
