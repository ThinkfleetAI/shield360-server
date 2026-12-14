import { ENTITY_TYPES, isEntityType, RISK_LIMITS, type EntityType } from "@/lib/security/risk/score";

// SHIELD: SOAR playbooks — what the server and the screens share: the
// trigger and step catalogs, conditions, templates, the run shapes and the
// pure parse of a playbook from a request body. Client-safe.
//
// A playbook is a trigger and ordered steps. Each step may carry a condition
// on what the run knows so far (the trigger's severity and kind, what the
// enrichment steps found); a step whose condition is false is skipped, and a
// "stop" step whose condition is true ends the run. Every step wraps an
// action the product already has:
//
//   enrich        geo / network owner (Edge's own record of the client),
//                 threat-intel lookup, AI investigation, attack story
//   contain       block or challenge the client at Edge for a TTL (the
//                 response rules' guardrails: never a private range, an
//                 allow-listed address or one the organisation's people use),
//                 stop an agent (the kill switch), revoke an agent's model key
//   notify        an alert channel (email, Slack, Teams, webhook, PagerDuty)
//   ticket        a ticket-shaped message to a webhook or PagerDuty channel
//   case          open or attach to a case, assign it, set its severity
//   approval      waits until a person who may approve says yes
//   stop          ends the run
//
// Destructive steps (contain) need an approval step before them unless the
// organisation allowed automatic containment and the step is marked
// automatic — and never while change approval (four-eyes) is on.

export { PLAYBOOKS_PATH } from "@/lib/security/automation/links";
export const PLAYBOOKS_API = "/api/security/playbooks";

export const PLAYBOOK_TRIGGERS = ["detection", "response_rule", "case_opened", "ioc_match", "risk_threshold"] as const;
export type PlaybookTriggerType = (typeof PLAYBOOK_TRIGGERS)[number];
export const isTriggerType = (v: unknown): v is PlaybookTriggerType => typeof v === "string" && (PLAYBOOK_TRIGGERS as readonly string[]).includes(v);

export const SEVERITIES = ["info", "warning", "critical"] as const;
export type PlaybookSeverity = (typeof SEVERITIES)[number];
export const isSeverity = (v: unknown): v is PlaybookSeverity => typeof v === "string" && (SEVERITIES as readonly string[]).includes(v);
export const severityRank = (s: string) => (s === "critical" ? 2 : s === "warning" ? 1 : 0);

/** Response rule triggers a playbook may narrow to (lib/platform/response-rules/shared.ts). */
// SHIELD: best-practice playbooks — rasp_attacks (a response rule counting one client's runtime attacks) was missing here, so no playbook could narrow to it.
export const RESPONSE_TRIGGER_KEYS = ["request_rate", "path_scan", "waf_matches", "auth_failures", "error_spike", "ai_tokens", "rasp_attacks"] as const;

export const STEP_TYPES = [
	"enrich_geo",
	"enrich_intel",
	"investigate",
	"attack_story",
	"contain_block",
	"contain_challenge",
	"contain_agent",
	"revoke_agent_key",
	"notify",
	"ticket",
	"case",
	"approval",
	"stop",
] as const;
export type StepType = (typeof STEP_TYPES)[number];
export const isStepType = (v: unknown): v is StepType => typeof v === "string" && (STEP_TYPES as readonly string[]).includes(v);

/** Steps that change what the product enforces. Each needs an approval step before it, or automatic approval. */
export const DESTRUCTIVE_STEPS: readonly StepType[] = ["contain_block", "contain_challenge", "contain_agent", "revoke_agent_key"];
export const isDestructive = (t: string) => (DESTRUCTIVE_STEPS as readonly string[]).includes(t);

/** Steps that only read: they run in a dry run too, so later conditions see what they found. */
export const READ_ONLY_STEPS: readonly StepType[] = ["enrich_geo", "enrich_intel"];

/** Steps that send to an alert channel. */
export const CHANNEL_STEPS: readonly StepType[] = ["notify", "ticket"];
/** Channel types a ticket step may use: the ones that open something a person works (an incident, a ticket through a webhook). */
export const TICKET_CHANNEL_TYPES = ["webhook", "pagerduty"] as const;

export const CONDITION_FIELDS = ["severity", "kind", "intel_matched", "intel_confidence", "country", "asn", "risk_score"] as const;
export type ConditionField = (typeof CONDITION_FIELDS)[number];
export const CONDITION_OPS = ["eq", "neq", "gte", "lte", "in", "not_in"] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

/** Which operators each field takes. */
export const FIELD_OPS: Record<ConditionField, readonly ConditionOp[]> = {
	severity: ["gte", "eq"],
	kind: ["eq", "neq", "in", "not_in"],
	intel_matched: ["eq"],
	intel_confidence: ["gte", "lte"],
	country: ["in", "not_in"],
	asn: ["in", "not_in"],
	risk_score: ["gte", "lte"],
};

export type Condition = { field: ConditionField; op: ConditionOp; value: string | number | boolean | string[] };

export const CASE_SEVERITIES = ["low", "medium", "high", "critical"] as const;
export type CaseSeverity = (typeof CASE_SEVERITIES)[number];

export type PlaybookStep = {
	id: string;
	type: StepType;
	condition?: Condition;
	/** notify, ticket: an alert channel of the organisation. */
	channelId?: string;
	/** contain_block, contain_challenge: how long it lasts. */
	ttlMinutes?: number;
	/** case: open a new case or add to the one the trigger is about. */
	caseAction?: "open" | "attach";
	caseSeverity?: CaseSeverity;
	assigneeUserId?: string;
	/** Destructive steps only: run without an approval step (needs the organisation's setting). */
	auto?: boolean;
	/** approval: what the approver is asked. */
	note?: string;
};

export type PlaybookTrigger = {
	type: PlaybookTriggerType;
	minSeverity: PlaybookSeverity;
	/** detection: alert kinds or prefixes ("rasp.*"); empty for every security detection. */
	kinds: string[];
	/** response_rule: the rule triggers; empty for any. */
	responseTriggers: string[];
	/** ioc_match: least indicator confidence. */
	minConfidence: number;
	/** risk_threshold: which entities, and the score that starts a run. */
	entityTypes: EntityType[];
	threshold: number;
};

export type PlaybookInput = {
	name: string;
	description: string;
	enabled: boolean;
	dryRun: boolean;
	trigger: PlaybookTrigger;
	steps: PlaybookStep[];
	maxRunsPerHour: number;
	containmentsPerHour: number;
	templateKey: string | null;
};

export const PLAYBOOK_LIMITS = {
	name: 120,
	description: 500,
	steps: 15,
	kinds: 20,
	listValues: 50,
	note: 300,
	comment: 500,
	playbooksPerEnvironment: 50,
	runsPerHour: { min: 1, max: 200, default: 20 },
	containmentsPerHour: { min: 1, max: 50, default: 5 },
	ttlMinutes: { min: 1, max: 7 * 24 * 60, default: 60 },
	approvalHours: 24,
	retentionDays: 90,
	listedRuns: 100,
} as const;

export const RUN_STATUSES = ["queued", "running", "waiting_approval", "succeeded", "failed", "denied", "expired", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const isRunStatus = (v: unknown): v is RunStatus => typeof v === "string" && (RUN_STATUSES as readonly string[]).includes(v);
export const FINISHED: readonly RunStatus[] = ["succeeded", "failed", "denied", "expired", "cancelled"];

export type StepStatus = "pending" | "done" | "skipped" | "failed" | "dry_run" | "waiting_approval" | "approved" | "denied" | "expired" | "stopped";

export type StepRecord = PlaybookStep & {
	status: StepStatus;
	/** A key of PB_REASONS. */
	reason?: string;
	/** Plain words: where it was sent, what was blocked and for how long. Never a secret. */
	detail?: string;
	startedAt?: string;
	finishedAt?: string;
	durationMs?: number;
	decidedByUserId?: string;
	decidedByEmail?: string;
	decidedAt?: string;
	comment?: string;
};

/** What a run is about. `target` is a client address (shown only to those who may see addresses). */
export type RunSubject = {
	type: "alert" | "case" | "response_action" | "risk" | "manual";
	id: string;
	kind: string;
	title: string;
	severity: PlaybookSeverity;
	link: string;
	target?: string;
	agentId?: string;
	agentKeyId?: string;
	indicator?: string;
	confidence?: number;
	entity?: { type: EntityType; key: string; label: string; score: number };
	responseTrigger?: string;
	caseId?: string;
};

/** What the enrichment steps found; later steps' conditions read it. */
export type RunContext = {
	geo?: { country: string; asn: number; asOrg: string };
	intel?: { matched: boolean; confidence: number; sources: string[]; indicators: number };
	caseId?: string;
	riskScore?: number;
};

/** templateVersion: the library version a playbook was added from (null for one written by hand or from the older starting points). */
export type PlaybookView = PlaybookInput & { id: string; templateVersion: number | null; suppressedRuns: number; lastRunAt: string | null; updatedAt: string };

export type ChannelOption = { id: string; name: string; type: string; enabled: boolean };

export type PlaybookList = {
	items: PlaybookView[];
	templates: PlaybookTemplate[];
	channels: ChannelOption[];
	counts: { playbooks: number; enabled: number; awaitingApproval: number; runs24h: number; failed24h: number };
	settings: { allowAutoContain: boolean; fourEyes: boolean };
	/** What the environment has that the best-practice playbooks need (library.ts templateNeeds). */
	readiness: PlaybookReadiness;
	canManage: boolean;
	canApprove: boolean;
};

/** Whether the environment has each thing a best-practice playbook relies on. Presentation only: a playbook can be added either way. */
export type PlaybookReadiness = {
	edge: boolean;
	sdk: boolean;
	threatIntel: boolean;
	agents: boolean;
	decoys: boolean;
	collector: boolean;
	/** The triggers of the environment's response rules that are on. */
	responseTriggers: string[];
};

export type RunView = {
	id: string;
	playbookId: string;
	playbookName: string;
	triggerType: PlaybookTriggerType;
	subject: RunSubject;
	status: RunStatus;
	dryRun: boolean;
	steps: StepRecord[];
	stepIndex: number;
	context: RunContext;
	approvalRequestedAt: string | null;
	createdAt: string;
	finishedAt: string | null;
};

export type RunList = { items: RunView[]; canApprove: boolean };

export const PLAYBOOK_ID = /^[A-Za-z0-9_-]{1,64}$/;
const STEP_ID = /^[a-z0-9_-]{1,32}$/;
const KIND = /^[a-z0-9][a-z0-9_.-]{0,63}$/;
const COUNTRY = /^[A-Z]{2}$/;
const CONTROL = /[\u0000-\u001f\u007f]/;

// ------------------------------------------------------------- templates

/** What a best-practice playbook relies on to do anything. */
export const TEMPLATE_NEEDS = ["edge", "sdk", "channel", "ticket_channel", "response_rule", "threat_intel", "agents", "decoys", "collector"] as const;
export type TemplateNeed = (typeof TEMPLATE_NEEDS)[number];

export const TEMPLATE_CATEGORIES = ["attackers", "apps", "ai", "agents", "escalation"] as const;
export type TemplateCategory = (typeof TEMPLATE_CATEGORIES)[number];

/**
 * A best-practice playbook (library.ts): code, versioned, never user data.
 * `input` is what the editor opens with; a playbook added from it records
 * its key and version.
 */
export type PlaybookTemplate = { key: string; version: number; category: TemplateCategory; needs: TemplateNeed[]; input: PlaybookInput };

export const TEMPLATE_KEY = /^[a-z0-9_]{1,40}$/;

// ------------------------------------------------------------------ parse

type Result<T> = { ok: true; value: T } | { ok: false; field: string; step?: number };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function strings(raw: unknown, max: number, item: (s: string) => boolean): string[] | null {
	if (raw === undefined || raw === null || raw === "") return [];
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
	if (!list || list.some((x) => typeof x !== "string")) return null;
	const out = Array.from(new Set((list as string[]).map((s) => s.trim()).filter(Boolean)));
	return out.length <= max && out.every(item) ? out : null;
}

function int(raw: unknown, fallback: number, min: number, max: number): number | null {
	if (raw === undefined || raw === null || raw === "") return fallback;
	const n = typeof raw === "string" ? Number(raw) : raw;
	return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

const isKindPattern = (v: string) => KIND.test(v.endsWith(".*") ? v.slice(0, -2) : v);

export function parseCondition(raw: unknown): Condition | null | undefined {
	if (raw === undefined || raw === null) return undefined;
	if (!isObject(raw)) return null;
	const field = raw.field as ConditionField;
	const op = raw.op as ConditionOp;
	if (!(CONDITION_FIELDS as readonly string[]).includes(field) || !FIELD_OPS[field].includes(op)) return null;
	const v = raw.value;
	switch (field) {
		case "severity":
			return isSeverity(v) ? { field, op, value: v } : null;
		case "kind": {
			if (op === "in" || op === "not_in") {
				const list = strings(v, PLAYBOOK_LIMITS.kinds, isKindPattern);
				return list && list.length ? { field, op, value: list } : null;
			}
			return typeof v === "string" && isKindPattern(v.trim()) ? { field, op, value: v.trim() } : null;
		}
		case "intel_matched":
			return typeof v === "boolean" ? { field, op, value: v } : null;
		case "intel_confidence":
		case "risk_score": {
			const n = int(v, -1, 0, 100);
			return n !== null && n >= 0 ? { field, op, value: n } : null;
		}
		case "country": {
			const list = strings(typeof v === "string" ? v.toUpperCase() : Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x.toUpperCase() : x)) : v, PLAYBOOK_LIMITS.listValues, (s) => COUNTRY.test(s));
			return list && list.length ? { field, op, value: list } : null;
		}
		case "asn": {
			const list = strings(Array.isArray(v) ? v.map(String) : v, PLAYBOOK_LIMITS.listValues, (s) => /^[1-9]\d{0,9}$/.test(s));
			return list && list.length ? { field, op, value: list } : null;
		}
	}
}

function parseTrigger(raw: unknown): Result<PlaybookTrigger> {
	if (!isObject(raw) || !isTriggerType(raw.type)) return { ok: false, field: "trigger" };
	const minSeverity = raw.minSeverity === undefined || raw.minSeverity === null || raw.minSeverity === "" ? "info" : raw.minSeverity;
	if (!isSeverity(minSeverity)) return { ok: false, field: "minSeverity" };
	const kinds = raw.type === "detection" ? strings(raw.kinds, PLAYBOOK_LIMITS.kinds, isKindPattern) : [];
	if (!kinds) return { ok: false, field: "kinds" };
	const responseTriggers = raw.type === "response_rule" ? strings(raw.responseTriggers, RESPONSE_TRIGGER_KEYS.length, (s) => (RESPONSE_TRIGGER_KEYS as readonly string[]).includes(s)) : [];
	if (!responseTriggers) return { ok: false, field: "responseTriggers" };
	const minConfidence = raw.type === "ioc_match" ? int(raw.minConfidence, 50, 0, 100) : 0;
	if (minConfidence === null) return { ok: false, field: "minConfidence" };
	const entityTypes = raw.type === "risk_threshold" ? strings(raw.entityTypes, ENTITY_TYPES.length, isEntityType) : [];
	if (!entityTypes) return { ok: false, field: "entityTypes" };
	const threshold = raw.type === "risk_threshold" ? int(raw.threshold, RISK_LIMITS.defaultThreshold, RISK_LIMITS.minThreshold, RISK_LIMITS.maxThreshold) : RISK_LIMITS.defaultThreshold;
	if (threshold === null) return { ok: false, field: "threshold" };
	return { ok: true, value: { type: raw.type, minSeverity, kinds, responseTriggers, minConfidence, entityTypes: entityTypes as EntityType[], threshold } };
}

function parseStep(raw: unknown, index: number, seen: Set<string>): Result<PlaybookStep> {
	const fail = (field: string): Result<PlaybookStep> => ({ ok: false, field, step: index + 1 });
	if (!isObject(raw) || !isStepType(raw.type)) return fail("type");
	const id = typeof raw.id === "string" && raw.id ? raw.id : `s${index + 1}`;
	if (!STEP_ID.test(id) || seen.has(id)) return fail("id");
	seen.add(id);
	const step: PlaybookStep = { id, type: raw.type };
	const condition = parseCondition(raw.condition);
	if (condition === null) return fail("condition");
	if (condition) step.condition = condition;
	if (raw.type === "stop" && !condition) return fail("condition");
	if ((CHANNEL_STEPS as readonly string[]).includes(raw.type)) {
		if (typeof raw.channelId !== "string" || !PLAYBOOK_ID.test(raw.channelId)) return fail("channelId");
		step.channelId = raw.channelId;
	}
	if (raw.type === "contain_block" || raw.type === "contain_challenge") {
		const ttl = int(raw.ttlMinutes, PLAYBOOK_LIMITS.ttlMinutes.default, PLAYBOOK_LIMITS.ttlMinutes.min, PLAYBOOK_LIMITS.ttlMinutes.max);
		if (ttl === null) return fail("ttlMinutes");
		step.ttlMinutes = ttl;
	}
	if (raw.type === "case") {
		const action = raw.caseAction === undefined ? "open" : raw.caseAction;
		if (action !== "open" && action !== "attach") return fail("caseAction");
		step.caseAction = action;
		if (raw.caseSeverity !== undefined && raw.caseSeverity !== null && raw.caseSeverity !== "") {
			if (!(CASE_SEVERITIES as readonly string[]).includes(raw.caseSeverity as string)) return fail("caseSeverity");
			step.caseSeverity = raw.caseSeverity as CaseSeverity;
		}
		if (raw.assigneeUserId !== undefined && raw.assigneeUserId !== null && raw.assigneeUserId !== "") {
			if (typeof raw.assigneeUserId !== "string" || !PLAYBOOK_ID.test(raw.assigneeUserId)) return fail("assigneeUserId");
			step.assigneeUserId = raw.assigneeUserId;
		}
	}
	if (raw.type === "approval") {
		const note = raw.note === undefined || raw.note === null ? "" : raw.note;
		if (typeof note !== "string" || note.length > PLAYBOOK_LIMITS.note || CONTROL.test(note)) return fail("note");
		step.note = note.trim();
	}
	if (isDestructive(raw.type)) {
		if (raw.auto !== undefined && typeof raw.auto !== "boolean") return fail("auto");
		step.auto = raw.auto === true;
	}
	return { ok: true, value: step };
}

/** The first destructive step with no approval step before it and not marked automatic, or -1. */
export function unapprovedDestructive(steps: readonly PlaybookStep[]): number {
	let approved = false;
	for (const [i, s] of steps.entries()) {
		if (s.type === "approval") approved = true;
		else if (isDestructive(s.type) && !approved && !s.auto) return i;
	}
	return -1;
}

export const hasAutoContainment = (steps: readonly PlaybookStep[]) => steps.some((s, i) => isDestructive(s.type) && s.auto === true && !steps.slice(0, i).some((p) => p.type === "approval"));

/**
 * A playbook from a request body. Pure: it checks shapes, limits and that
 * every destructive step is approved (by a step before it, or marked
 * automatic). Whether a channel belongs to the organisation and whether the
 * organisation allows automatic containment are the store's to check.
 */
export function parsePlaybookInput(body: unknown): Result<PlaybookInput> {
	if (!isObject(body)) return { ok: false, field: "body" };
	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > PLAYBOOK_LIMITS.name || CONTROL.test(name)) return { ok: false, field: "name" };
	const description = body.description === undefined || body.description === null ? "" : typeof body.description === "string" ? body.description.trim() : null;
	if (description === null || description.length > PLAYBOOK_LIMITS.description) return { ok: false, field: "description" };
	const trigger = parseTrigger(body.trigger);
	if (!trigger.ok) return trigger;
	if (!Array.isArray(body.steps) || !body.steps.length || body.steps.length > PLAYBOOK_LIMITS.steps) return { ok: false, field: "steps" };
	const seen = new Set<string>();
	const steps: PlaybookStep[] = [];
	for (const [i, raw] of body.steps.entries()) {
		const step = parseStep(raw, i, seen);
		if (!step.ok) return step;
		steps.push(step.value);
	}
	const L = PLAYBOOK_LIMITS;
	const maxRunsPerHour = int(body.maxRunsPerHour, L.runsPerHour.default, L.runsPerHour.min, L.runsPerHour.max);
	if (maxRunsPerHour === null) return { ok: false, field: "maxRunsPerHour" };
	const containmentsPerHour = int(body.containmentsPerHour, L.containmentsPerHour.default, L.containmentsPerHour.min, L.containmentsPerHour.max);
	if (containmentsPerHour === null) return { ok: false, field: "containmentsPerHour" };
	if (body.enabled !== undefined && typeof body.enabled !== "boolean") return { ok: false, field: "enabled" };
	if (body.dryRun !== undefined && typeof body.dryRun !== "boolean") return { ok: false, field: "dryRun" };
	const templateKey = typeof body.templateKey === "string" && TEMPLATE_KEY.test(body.templateKey) ? body.templateKey : null;
	const unapproved = unapprovedDestructive(steps);
	if (unapproved >= 0) return { ok: false, field: "approval_required", step: unapproved + 1 };
	return {
		ok: true,
		value: {
			name,
			description,
			enabled: body.enabled !== false,
			// A new playbook starts in dry run unless the body says otherwise.
			dryRun: body.dryRun === undefined ? true : body.dryRun === true,
			trigger: trigger.value,
			steps,
			maxRunsPerHour,
			containmentsPerHour,
			templateKey,
		},
	};
}

/** Stored JSON read defensively (a row written by an older version, or by hand). */
export function readTrigger(v: unknown): PlaybookTrigger {
	const parsed = parseTrigger(v);
	return parsed.ok ? parsed.value : { type: "detection", minSeverity: "critical", kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: RISK_LIMITS.defaultThreshold };
}

export function readSteps(v: unknown): PlaybookStep[] {
	if (!Array.isArray(v)) return [];
	const seen = new Set<string>();
	const out: PlaybookStep[] = [];
	for (const [i, raw] of v.entries()) {
		const step = parseStep(raw, i, seen);
		if (step.ok) out.push(step.value);
	}
	return out;
}
