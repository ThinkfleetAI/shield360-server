import { RISK_LIMITS } from "@/lib/security/risk/score";
import {
	CHANNEL_STEPS,
	parsePlaybookInput,
	TEMPLATE_KEY as TEMPLATE_KEY_RE,
	TICKET_CHANNEL_TYPES,
	type ChannelOption,
	type PlaybookInput,
	type PlaybookReadiness,
	type PlaybookSeverity,
	type PlaybookStep,
	type PlaybookTemplate,
	type PlaybookTrigger,
	type TemplateCategory,
	type TemplateNeed,
} from "./shared";

// SHIELD: best-practice playbooks — the library a team adds from instead of
// writing a playbook from scratch. Client-safe and pure.
//
// Templates are code: a key, a version and the playbook. Bump a template's
// version when its trigger or steps change; a playbook added from an older
// version keeps working and its card says a newer one exists. Every template
// is built only from the triggers and steps the engine runs today, and every
// one passes parsePlaybookInput once a channel is chosen (tested). None marks
// a destructive step automatic: each block, challenge, agent stop or key
// revocation waits for a person's approval, and a playbook added from the
// library starts in dry run.

type Spec = {
	key: string;
	version: number;
	category: TemplateCategory;
	needs: TemplateNeed[];
	trigger: Partial<PlaybookTrigger> & { type: PlaybookTrigger["type"] };
	steps: PlaybookStep[];
	maxRunsPerHour: number;
	containmentsPerHour: number;
};

const TRIGGER_BASE = { minSeverity: "info" as PlaybookSeverity, kinds: [], responseTriggers: [], minConfidence: 0, entityTypes: [], threshold: RISK_LIMITS.defaultThreshold };

/** The library, in the order the gallery shows it. */
export const TEMPLATE_SPECS: readonly Spec[] = [
	// ------------------------------------------------------------ attackers
	{
		key: "block_bruteforce",
		version: 1,
		category: "attackers",
		needs: ["edge", "response_rule"],
		trigger: { type: "response_rule", responseTriggers: ["auth_failures"] },
		steps: [
			{ id: "s1", type: "enrich_geo" },
			{ id: "s2", type: "enrich_intel" },
			{ id: "s3", type: "approval", note: "" },
			{ id: "s4", type: "contain_block", ttlMinutes: 60 },
			{ id: "s5", type: "case", caseAction: "open", caseSeverity: "high" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 5,
	},
	{
		key: "challenge_credential_stuffing",
		version: 1,
		category: "attackers",
		needs: ["edge", "response_rule"],
		trigger: { type: "response_rule", responseTriggers: ["auth_failures"] },
		steps: [
			{ id: "s1", type: "enrich_intel" },
			{ id: "s2", type: "approval", note: "" },
			{ id: "s3", type: "contain_challenge", ttlMinutes: 60 },
			{ id: "s4", type: "contain_block", ttlMinutes: 240, condition: { field: "intel_matched", op: "eq", value: true } },
			{ id: "s5", type: "case", caseAction: "open", caseSeverity: "medium" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 10,
	},
	{
		key: "block_known_attacker",
		version: 1,
		category: "attackers",
		needs: ["threat_intel", "edge"],
		trigger: { type: "ioc_match", minConfidence: 80 },
		steps: [
			{ id: "s1", type: "enrich_geo" },
			{ id: "s2", type: "approval", note: "" },
			{ id: "s3", type: "contain_block", ttlMinutes: 60 },
			{ id: "s4", type: "case", caseAction: "open", caseSeverity: "high" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 5,
	},
	{
		key: "challenge_path_scan",
		version: 1,
		category: "attackers",
		needs: ["edge", "response_rule"],
		trigger: { type: "response_rule", responseTriggers: ["path_scan"] },
		steps: [
			{ id: "s1", type: "enrich_intel" },
			{ id: "s2", type: "approval", note: "" },
			{ id: "s3", type: "contain_challenge", ttlMinutes: 60 },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 10,
	},
	{
		key: "alert_waf_spike",
		version: 1,
		category: "attackers",
		needs: ["edge", "response_rule", "channel"],
		trigger: { type: "response_rule", responseTriggers: ["waf_matches"] },
		steps: [
			{ id: "s1", type: "enrich_geo" },
			{ id: "s2", type: "enrich_intel" },
			{ id: "s3", type: "notify" },
		],
		maxRunsPerHour: 10,
		containmentsPerHour: 1,
	},
	// ----------------------------------------------------------------- apps
	{
		key: "block_runtime_attacker",
		version: 1,
		category: "apps",
		needs: ["sdk", "edge", "response_rule", "channel"],
		trigger: { type: "response_rule", responseTriggers: ["rasp_attacks"] },
		steps: [
			{ id: "s1", type: "enrich_intel" },
			{ id: "s2", type: "notify" },
			{ id: "s3", type: "approval", note: "" },
			{ id: "s4", type: "contain_block", ttlMinutes: 120 },
			{ id: "s5", type: "case", caseAction: "open", caseSeverity: "high" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 5,
	},
	{
		key: "case_runtime_exploit",
		version: 1,
		category: "apps",
		needs: ["sdk", "channel"],
		trigger: { type: "detection", minSeverity: "warning", kinds: ["rasp.attack"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "case", caseAction: "open", caseSeverity: "high" },
			{ id: "s3", type: "attack_story" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 1,
	},
	// ------------------------------------------------------------------- AI
	{
		key: "alert_prompt_injection",
		version: 1,
		category: "ai",
		needs: ["channel"],
		trigger: { type: "detection", minSeverity: "warning", kinds: ["prompt_injection.*", "ai_security.jailbreak", "ai_security.indirect_injection"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "case", caseAction: "open", caseSeverity: "medium" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 1,
	},
	{
		key: "alert_sensitive_data",
		version: 1,
		category: "ai",
		needs: ["channel"],
		trigger: { type: "detection", minSeverity: "info", kinds: ["guard.sensitive_data", "ai_security.output", "ai_security.rag"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "case", caseAction: "open", caseSeverity: "high", condition: { field: "severity", op: "gte", value: "critical" } },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 1,
	},
	// --------------------------------------------------------------- agents
	{
		key: "stop_rogue_agent",
		version: 1,
		category: "agents",
		needs: ["agents"],
		trigger: { type: "risk_threshold", entityTypes: ["agent"], threshold: 80 },
		steps: [
			{ id: "s1", type: "case", caseAction: "open", caseSeverity: "high" },
			{ id: "s2", type: "approval", note: "" },
			{ id: "s3", type: "contain_agent" },
		],
		maxRunsPerHour: 10,
		containmentsPerHour: 3,
	},
	{
		key: "revoke_runaway_agent_key",
		version: 1,
		category: "agents",
		needs: ["response_rule", "channel"],
		trigger: { type: "response_rule", responseTriggers: ["ai_tokens"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "approval", note: "" },
			{ id: "s3", type: "revoke_agent_key" },
		],
		maxRunsPerHour: 10,
		containmentsPerHour: 3,
	},
	{
		key: "alert_agent_policy_violation",
		version: 1,
		category: "agents",
		needs: ["channel"],
		trigger: { type: "detection", minSeverity: "warning", kinds: ["policy.violation", "openshell.denied"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "case", caseAction: "open", caseSeverity: "high", condition: { field: "severity", op: "gte", value: "critical" } },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 1,
	},
	{
		key: "case_decoy_used",
		version: 1,
		category: "agents",
		needs: ["decoys", "channel"],
		trigger: { type: "detection", minSeverity: "info", kinds: ["canary.triggered"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "case", caseAction: "open", caseSeverity: "critical" },
			{ id: "s3", type: "investigate" },
		],
		maxRunsPerHour: 10,
		containmentsPerHour: 1,
	},
	{
		key: "alert_collector_tamper",
		version: 1,
		category: "agents",
		needs: ["collector", "channel"],
		trigger: { type: "detection", minSeverity: "info", kinds: ["collector.tamper"] },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "case", caseAction: "open", caseSeverity: "high" },
		],
		maxRunsPerHour: 10,
		containmentsPerHour: 1,
	},
	// ----------------------------------------------------------- escalation
	{
		key: "escalate_critical",
		version: 1,
		category: "escalation",
		needs: ["channel", "ticket_channel"],
		trigger: { type: "detection", minSeverity: "critical" },
		steps: [
			{ id: "s1", type: "notify" },
			{ id: "s2", type: "ticket" },
			{ id: "s3", type: "case", caseAction: "open", caseSeverity: "critical" },
		],
		maxRunsPerHour: 20,
		containmentsPerHour: 1,
	},
	{
		key: "enrich_investigate_high",
		version: 1,
		category: "escalation",
		needs: [],
		trigger: { type: "detection", minSeverity: "warning" },
		steps: [
			{ id: "s1", type: "enrich_geo" },
			{ id: "s2", type: "enrich_intel" },
			{ id: "s3", type: "investigate" },
		],
		maxRunsPerHour: 10,
		containmentsPerHour: 1,
	},
];

/**
 * The library with each template's name and description (the caller's
 * messages). A template opens in dry run with no channel chosen.
 */
export function playbookTemplates(name: (key: string) => { name: string; description: string }): PlaybookTemplate[] {
	return TEMPLATE_SPECS.map((s) => ({
		key: s.key,
		version: s.version,
		category: s.category,
		needs: [...s.needs],
		input: {
			...name(s.key),
			templateKey: s.key,
			enabled: true,
			dryRun: true,
			trigger: { ...TRIGGER_BASE, ...s.trigger, kinds: [...(s.trigger.kinds ?? [])], responseTriggers: [...(s.trigger.responseTriggers ?? [])], entityTypes: [...(s.trigger.entityTypes ?? [])] },
			steps: s.steps.map((step) => ({ ...step })),
			maxRunsPerHour: s.maxRunsPerHour,
			containmentsPerHour: s.containmentsPerHour,
		},
	}));
}

export const templateSpec = (key: string): Spec | null => TEMPLATE_SPECS.find((s) => s.key === key) ?? null;

/**
 * A template's playbook with its channel steps sent to the chosen channels:
 * notify steps to `channelId`, ticket steps to `ticketChannelId` (or
 * `channelId`). Unchosen, they stay empty and the parse names the step.
 */
export function withChannels(input: PlaybookInput, channelId: string | null, ticketChannelId: string | null): PlaybookInput {
	return {
		...input,
		steps: input.steps.map((s) => {
			if (!CHANNEL_STEPS.includes(s.type) || s.channelId) return s;
			const id = s.type === "ticket" ? (ticketChannelId ?? channelId) : channelId;
			return id ? { ...s, channelId: id } : s;
		}),
	};
}

/** Each thing a template needs, and whether this environment has it. */
export function templateNeeds(t: PlaybookTemplate, readiness: PlaybookReadiness, channels: readonly ChannelOption[]): { need: TemplateNeed; met: boolean }[] {
	const on = channels.filter((c) => c.enabled);
	return t.needs.map((need) => {
		switch (need) {
			case "edge":
				return { need, met: readiness.edge };
			case "sdk":
				return { need, met: readiness.sdk };
			case "channel":
				return { need, met: on.length > 0 };
			case "ticket_channel":
				return { need, met: on.some((c) => (TICKET_CHANNEL_TYPES as readonly string[]).includes(c.type)) };
			case "response_rule":
				return { need, met: t.input.trigger.responseTriggers.some((r) => readiness.responseTriggers.includes(r)) };
			case "threat_intel":
				return { need, met: readiness.threatIntel };
			case "agents":
				return { need, met: readiness.agents };
			case "decoys":
				return { need, met: readiness.decoys };
			case "collector":
				return { need, met: readiness.collector };
		}
	});
}

/** A playbook of the environment added from this template (any version), or null. */
export function addedFrom<T extends { templateKey: string | null }>(key: string, playbooks: readonly T[]): T | null {
	return playbooks.find((p) => p.templateKey === key) ?? null;
}

type TemplateRequest = { ok: true; template: PlaybookTemplate; input: PlaybookInput } | { ok: false; field: string; step?: number };

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const CHANNEL_ID = /^[A-Za-z0-9_-]{1,64}$/;

/**
 * What adding a template asks for: `{ key, playbook?, channelId?, ticketChannelId? }`.
 * With `playbook` (the template as the person reviewed it in the editor) that
 * playbook is checked like any new one and must keep the template's trigger
 * type; without it the template is added as it is, in dry run, its channel
 * steps sent to the channels named. Either way it records the template's key.
 */
export function parseTemplateRequest(body: unknown, name: (key: string) => { name: string; description: string }): TemplateRequest {
	if (!isObject(body)) return { ok: false, field: "body" };
	if (typeof body.key !== "string" || !TEMPLATE_KEY_RE.test(body.key)) return { ok: false, field: "templateKey" };
	const template = playbookTemplates(name).find((t) => t.key === body.key);
	if (!template) return { ok: false, field: "templateKey" };
	const channel = (v: unknown): string | null | false => (v === undefined || v === null || v === "" ? null : typeof v === "string" && CHANNEL_ID.test(v) ? v : false);
	let raw: unknown;
	if (body.playbook !== undefined) {
		if (!isObject(body.playbook)) return { ok: false, field: "body" };
		raw = { ...body.playbook, templateKey: template.key };
	} else {
		const channelId = channel(body.channelId);
		const ticketChannelId = channel(body.ticketChannelId);
		if (channelId === false || ticketChannelId === false) return { ok: false, field: "channelId" };
		raw = { ...withChannels(template.input, channelId, ticketChannelId), dryRun: true, enabled: true };
	}
	const parsed = parsePlaybookInput(raw);
	if (!parsed.ok) return parsed;
	if (parsed.value.trigger.type !== template.input.trigger.type) return { ok: false, field: "trigger" };
	return { ok: true, template, input: { ...parsed.value, templateKey: template.key } };
}
