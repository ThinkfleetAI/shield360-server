import getMessage from "@/constants/messages";
import { isAlertSeverity, KIND_PATTERN, type AlertSeverity } from "@/lib/alerts/kinds";

// SHIELD: automation workflows — what the server and the screens share: the
// shapes of a workflow and a run, the fixed catalogs, and the pure parse of a
// workflow from a request body. No database, no server-only imports.
//
// A workflow is a trigger (a problem, an SLO burn alert, an alert or a
// security event opening, getting worse or resolving), optional conditions,
// and ordered steps from a fixed catalog. Every step wraps an action the
// product already has; nothing here reaches a system the product does not.
// Remediations (stop an agent, block an address at Edge) wait for approval
// unless someone who may approve them marked them automatic.

export const AUTOMATION_TRIGGER_TYPES = ["problem", "slo_burn", "alert", "security"] as const;
export type AutomationTriggerType = (typeof AUTOMATION_TRIGGER_TYPES)[number];
export const isTriggerType = (v: unknown): v is AutomationTriggerType => typeof v === "string" && (AUTOMATION_TRIGGER_TYPES as readonly string[]).includes(v);

export const AUTOMATION_EVENTS = ["opened", "escalated", "resolved"] as const;
export type AutomationEvent = (typeof AUTOMATION_EVENTS)[number];
export const isAutomationEvent = (v: unknown): v is AutomationEvent => typeof v === "string" && (AUTOMATION_EVENTS as readonly string[]).includes(v);

export const AUTOMATION_STEP_TYPES = ["notify", "webhook", "open_incident", "investigate", "contain_agent", "edge_block"] as const;
export type AutomationStepType = (typeof AUTOMATION_STEP_TYPES)[number];
export const isStepType = (v: unknown): v is AutomationStepType => typeof v === "string" && (AUTOMATION_STEP_TYPES as readonly string[]).includes(v);

/** Steps that change how the product runs. Each waits for approval unless marked automatic, and is rate capped. */
export const REMEDIATION_STEPS: readonly AutomationStepType[] = ["contain_agent", "edge_block"];
export const isRemediation = (type: string) => (REMEDIATION_STEPS as readonly string[]).includes(type);

/** The permission a remediation needs by hand; an approver must hold it too. */
export const REMEDIATION_ACCESS: Partial<Record<AutomationStepType, string>> = {
	contain_agent: "agent_authorization.manage",
	edge_block: "collector.manage",
};

/** The permission every approver holds, beside the remediation's own. */
export const APPROVE_ACCESS = "automation.approve";

/** Steps that send to an alert channel. */
export const CHANNEL_STEPS: readonly AutomationStepType[] = ["notify", "webhook"];

/** The alert kind an SLO burn raises (lib/alerts/rules/slo-burn-rule.ts). */
export const SLO_BURN_KIND = "slo.burn_rate";

/**
 * What "a security event" means: the alert kinds Shield360's protections
 * raise. A prefix ends with a dot. The kill switch's own alert is left out:
 * a workflow that stops an agent must not be triggered by the stop.
 */
export const SECURITY_KIND_PREFIXES = [
	"guard.",
	"prompt_injection.",
	"rasp.",
	"ai_security.",
	"detection.",
	"canary.",
	"code_security.",
	"openshell.",
	"collector.tamper",
	"policy.violation",
	"models.unapproved_use",
	"behavior.finding",
	// SHIELD: threat intel — an indicator seen in the environment's traffic.
	"threat_intel.",
];

export const AUTOMATION_LIMITS = {
	maxName: 120,
	maxDescription: 500,
	maxSteps: 10,
	maxKinds: 20,
	maxServices: 20,
	maxEnvironments: 10,
	maxLabels: 10,
	maxValue: 200,
	maxComment: 500,
	maxWorkflows: 50,
	runsPerHour: { min: 1, max: 100, default: 10 },
	remediationsPerHour: { min: 1, max: 20, default: 3 },
	/** An unanswered approval expires after this many hours. */
	approvalHours: 24,
	/** The people who may approve are reminded this many hours before it expires. */
	reminderHours: 2,
	/** Most people one approval notice is emailed to. */
	maxApprovalRecipients: 25,
	/** Runs started by a workflow's own action are this deep; their actions trigger nothing. */
	maxDepth: 1,
	/** Tries of a step a channel refused for a reason that may pass. */
	maxAttempts: 3,
	listedRuns: 100,
	retentionDays: 90,
} as const;

export type WorkflowTrigger = { type: AutomationTriggerType; events: AutomationEvent[]; kinds: string[] };
export type WorkflowLabel = { key: string; value: string };
export type WorkflowConditions = { minSeverity: AlertSeverity; services: string[]; environments: string[]; labels: WorkflowLabel[] };
export type WorkflowStep = { type: AutomationStepType; channelId?: string; auto?: boolean; dryRun?: boolean };

export type WorkflowInput = {
	name: string;
	description: string;
	enabled: boolean;
	dryRun: boolean;
	trigger: WorkflowTrigger;
	conditions: WorkflowConditions;
	steps: WorkflowStep[];
	maxRunsPerHour: number;
	remediationsPerHour: number;
};

export const RUN_STATUSES = ["queued", "running", "waiting_approval", "succeeded", "failed", "denied", "expired", "cancelled"] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];
export const isRunStatus = (v: unknown): v is RunStatus => typeof v === "string" && (RUN_STATUSES as readonly string[]).includes(v);
export const FINISHED_RUN_STATUSES: readonly RunStatus[] = ["succeeded", "failed", "denied", "expired", "cancelled"];

export type StepStatus = "pending" | "done" | "skipped" | "failed" | "dry_run" | "waiting_approval" | "approved" | "denied" | "expired";

/** One step of a run: the step as it was when the run started, and what happened. Never a secret. */
export type StepRecord = WorkflowStep & {
	status: StepStatus;
	/** A key of AUTOMATION_STEP_REASONS. */
	reason?: string;
	/** Plain words: where it was sent, the address blocked. */
	detail?: string;
	at?: string;
	decidedByUserId?: string;
	decidedByEmail?: string;
	decidedAt?: string;
	comment?: string;
};

export type RunSubject = {
	type: "alert" | "problem";
	id: string;
	kind: string;
	title: string;
	severity: AlertSeverity;
	service: string;
	link: string;
};

export type ChannelOption = { id: string; name: string; type: string; enabled: boolean };

export type WorkflowView = WorkflowInput & {
	id: string;
	autoApproved: boolean;
	suppressedRuns: number;
	lastRunAt: string | null;
	updatedAt: string;
};

export type WorkflowList = {
	items: WorkflowView[];
	counts: { workflows: number; enabled: number; awaitingApproval: number; failed24h: number; runs24h: number };
	channels: ChannelOption[];
	canManage: boolean;
	canApprove: boolean;
	fourEyes: boolean;
};

export type RunView = {
	id: string;
	workflowId: string;
	workflowName: string;
	event: AutomationEvent;
	subject: RunSubject;
	status: RunStatus;
	dryRun: boolean;
	steps: StepRecord[];
	stepIndex: number;
	depth: number;
	approvalRequestedAt: string | null;
	createdAt: string;
	finishedAt: string | null;
};

export type RunList = { items: RunView[]; canApprove: boolean };

export const AUTOMATION_ID = /^[A-Za-z0-9_-]{1,64}$/;

type Result<T> = [string | null, T | null];

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** A list from an array or a comma separated string: trimmed, de-duplicated, empty ones dropped. */
function list(raw: unknown): string[] | null {
	if (raw === undefined || raw === null || raw === "") return [];
	const items = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(",") : null;
	if (!items || items.some((i) => typeof i !== "string")) return null;
	return Array.from(new Set((items as string[]).map((i) => i.trim()).filter(Boolean)));
}

/** An alert kind pattern: a kind, or a prefix ending in ".*". */
export const isKindPattern = (v: string) => KIND_PATTERN.test(v.endsWith(".*") ? v.slice(0, -2) : v);

function parseLabels(raw: unknown): WorkflowLabel[] | null {
	if (raw === undefined || raw === null || raw === "") return [];
	const entries: unknown[] = typeof raw === "string" ? raw.split("\n").filter((l) => l.trim()) : Array.isArray(raw) ? raw : [];
	if (typeof raw !== "string" && !Array.isArray(raw)) return null;
	const out: WorkflowLabel[] = [];
	for (const entry of entries) {
		let key: unknown;
		let value: unknown;
		if (typeof entry === "string") {
			const at = entry.indexOf("=");
			if (at < 1) return null;
			key = entry.slice(0, at);
			value = entry.slice(at + 1);
		} else if (isObject(entry)) {
			key = entry.key;
			value = entry.value;
		}
		if (typeof key !== "string" || typeof value !== "string") return null;
		const k = key.trim();
		const v = value.trim();
		if (!/^[A-Za-z0-9_.-]{1,64}$/.test(k) || !v || v.length > AUTOMATION_LIMITS.maxValue) return null;
		out.push({ key: k, value: v });
	}
	return out.length > AUTOMATION_LIMITS.maxLabels ? null : out;
}

function int(raw: unknown, fallback: number, min: number, max: number): number | null {
	if (raw === undefined || raw === null || raw === "") return fallback;
	const n = typeof raw === "string" ? Number(raw) : raw;
	return typeof n === "number" && Number.isInteger(n) && n >= min && n <= max ? n : null;
}

/**
 * A workflow from a request body. Pure: it checks shapes and limits; whether
 * a channel belongs to the organisation, and whether the caller may mark a
 * remediation automatic, are the store's to check.
 */
export function parseWorkflowInput(body: unknown): Result<WorkflowInput> {
	const m = getMessage();
	const L = AUTOMATION_LIMITS;
	if (!isObject(body)) return [m.MALFORMED_INPUTS, null];

	const name = typeof body.name === "string" ? body.name.trim() : "";
	if (!name || name.length > L.maxName) return [m.AUTOMATION_INVALID_NAME(L.maxName), null];
	const description = body.description === undefined || body.description === null ? "" : typeof body.description === "string" ? body.description.trim() : null;
	if (description === null || description.length > L.maxDescription) return [m.AUTOMATION_INVALID_DESCRIPTION(L.maxDescription), null];

	const trigger = isObject(body.trigger) ? body.trigger : {};
	if (!isTriggerType(trigger.type)) return [m.AUTOMATION_INVALID_TRIGGER, null];
	const events = Array.isArray(trigger.events) ? Array.from(new Set(trigger.events)) : [];
	if (!events.length || !events.every(isAutomationEvent)) return [m.AUTOMATION_INVALID_EVENTS, null];
	const kinds = trigger.type === "alert" ? list(trigger.kinds) : [];
	if (!kinds || kinds.length > L.maxKinds || !kinds.every(isKindPattern)) return [m.AUTOMATION_INVALID_KINDS(L.maxKinds), null];

	const cond = isObject(body.conditions) ? body.conditions : {};
	const minSeverity = cond.minSeverity === undefined || cond.minSeverity === null || cond.minSeverity === "" ? "info" : cond.minSeverity;
	if (!isAlertSeverity(minSeverity)) return [m.AUTOMATION_INVALID_SEVERITY, null];
	const services = list(cond.services);
	if (!services || services.length > L.maxServices || services.some((s) => s.length > L.maxValue)) return [m.AUTOMATION_INVALID_LIST(m.AUTOMATION_FIELD_SERVICES, L.maxServices), null];
	const environments = list(cond.environments);
	if (!environments || environments.length > L.maxEnvironments || environments.some((s) => s.length > L.maxValue)) {
		return [m.AUTOMATION_INVALID_LIST(m.AUTOMATION_FIELD_ENVIRONMENTS, L.maxEnvironments), null];
	}
	const labels = parseLabels(cond.labels);
	if (!labels) return [m.AUTOMATION_INVALID_LABELS(L.maxLabels), null];

	if (!Array.isArray(body.steps) || !body.steps.length || body.steps.length > L.maxSteps) return [m.AUTOMATION_INVALID_STEPS(L.maxSteps), null];
	const steps: WorkflowStep[] = [];
	for (const [i, raw] of body.steps.entries()) {
		const n = i + 1;
		if (!isObject(raw) || !isStepType(raw.type)) return [m.AUTOMATION_INVALID_STEP_TYPE(n), null];
		const step: WorkflowStep = { type: raw.type };
		if (CHANNEL_STEPS.includes(raw.type)) {
			if (typeof raw.channelId !== "string" || !AUTOMATION_ID.test(raw.channelId)) return [m.AUTOMATION_INVALID_STEP_CHANNEL(n), null];
			step.channelId = raw.channelId;
		}
		if (isRemediation(raw.type)) {
			step.auto = raw.auto === true;
			step.dryRun = raw.dryRun === true;
		}
		steps.push(step);
	}

	const maxRunsPerHour = int(body.maxRunsPerHour, L.runsPerHour.default, L.runsPerHour.min, L.runsPerHour.max);
	if (maxRunsPerHour === null) return [m.AUTOMATION_INVALID_LIMIT(m.AUTOMATION_FIELD_MAX_RUNS, L.runsPerHour.min, L.runsPerHour.max), null];
	const remediationsPerHour = int(body.remediationsPerHour, L.remediationsPerHour.default, L.remediationsPerHour.min, L.remediationsPerHour.max);
	if (remediationsPerHour === null) {
		return [m.AUTOMATION_INVALID_LIMIT(m.AUTOMATION_FIELD_REMEDIATIONS, L.remediationsPerHour.min, L.remediationsPerHour.max), null];
	}

	return [
		null,
		{
			name,
			description,
			enabled: body.enabled === undefined ? true : body.enabled === true,
			// A new workflow starts in dry run unless the body says otherwise.
			dryRun: body.dryRun === undefined ? true : body.dryRun === true,
			trigger: { type: trigger.type, events: events as AutomationEvent[], kinds },
			conditions: { minSeverity, services, environments, labels },
			steps,
			maxRunsPerHour,
			remediationsPerHour,
		},
	];
}

/** Whether any step is a remediation marked to run without approval. */
export const hasAutoRemediation = (steps: WorkflowStep[]) => steps.some((s) => isRemediation(s.type) && s.auto === true);

/** A stored workflow's JSON columns, read defensively. */
export function readTrigger(v: unknown): WorkflowTrigger {
	const t = isObject(v) ? v : {};
	return {
		type: isTriggerType(t.type) ? t.type : "alert",
		events: Array.isArray(t.events) ? (t.events.filter(isAutomationEvent) as AutomationEvent[]) : [],
		kinds: Array.isArray(t.kinds) ? (t.kinds.filter((k) => typeof k === "string") as string[]) : [],
	};
}

export function readConditions(v: unknown): WorkflowConditions {
	const c = isObject(v) ? v : {};
	const strings = (x: unknown) => (Array.isArray(x) ? (x.filter((s) => typeof s === "string") as string[]) : []);
	return {
		minSeverity: isAlertSeverity(c.minSeverity) ? c.minSeverity : "info",
		services: strings(c.services),
		environments: strings(c.environments),
		labels: Array.isArray(c.labels) ? (c.labels.filter((l) => isObject(l) && typeof l.key === "string" && typeof l.value === "string") as WorkflowLabel[]) : [],
	};
}

export function readSteps(v: unknown): WorkflowStep[] {
	if (!Array.isArray(v)) return [];
	return v
		.filter((s): s is Record<string, unknown> => isObject(s) && isStepType(s.type))
		.map((s) => {
			const step: WorkflowStep = { type: s.type as AutomationStepType };
			if (typeof s.channelId === "string") step.channelId = s.channelId;
			if (isRemediation(step.type)) {
				step.auto = s.auto === true;
				step.dryRun = s.dryRun === true;
			}
			return step;
		});
}
