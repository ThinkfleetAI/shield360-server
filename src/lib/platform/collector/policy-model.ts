// The collector policy's shape, defaults and validators: pure, no database,
// safe to import from client code and from the enforcement policy modules.
// lib/platform/collector/policy.ts re-exports all of it with the functions
// that read and write the stored rows.

import getMessage from "@/constants/messages";
import type { CustomAiHost } from "@/lib/platform/collector/custom-ai-hosts";
import type { CustomDataKind } from "@/lib/platform/collector/custom-data-kinds";
import {
	CONTENT_CAPTURE_ORDER,
	type CollectionLevels,
	type ContentCaptureLevel,
	isLevel,
} from "@/lib/platform/collector/collection-levels";
import {
	type AiGuardAction,
	type AiGuardKinds,
	type AiTools,
	aiGuardKindsOf,
	aiGuardOf,
	aiToolsOf,
	DEFAULT_AI_GUARD,
	DEFAULT_AI_WARN_OVERRIDE,
	isAiGuardAction,
	parseAiGuardKinds,
	parseAiTools,
} from "@/lib/platform/collector/ai-guard";

// What endpoint collectors enrolled against a database config may collect
// beyond AI usage and application time. For collection the collector fails
// closed: anything it cannot read from here, it does not collect. The
// coding-agent guard fails open unless guardFailClosed says otherwise.

/**
 * SHIELD: failing closed means something when either guard blocks — the
 * coding-agent guard or the browser extension's prompt protection. Each
 * client still checks its own guard's level before acting on it.
 */
export function failClosedApplies(agentGuard: string, aiGuard: string): boolean {
	return agentGuard === "block" || aiGuard === "block";
}

export const BROWSING_LEVELS = ["off", "domains", "full"] as const;
export type BrowsingLevel = (typeof BROWSING_LEVELS)[number];

/** What coding agents may send to their models when sensitive data turns up. */
export const AGENT_GUARD_LEVELS = ["off", "warn", "block"] as const;
export type AgentGuardLevel = (typeof AGENT_GUARD_LEVELS)[number];

/** One rule about what an agent may change. Paths are globs relative to the repository. */
export type EditRule = {
	paths: string[];
	action: "warn" | "block";
	/** Only when the agent applies the edit without a person reviewing it. */
	autoAcceptOnly: boolean;
	reason: string;
};

export type EditPolicy = {
	rules: EditRule[];
	/** What to do when an agent's edit adds an expensive pattern. */
	costPatterns: AgentGuardLevel;
};

/** What coding-agent hooks may send, least first. See collection-levels.ts. */
export const CONTENT_CAPTURE_LEVELS = CONTENT_CAPTURE_ORDER;
export type ContentCapture = ContentCaptureLevel;

export type CollectorPolicy = {
	browsing: BrowsingLevel;
	netObserve: boolean;
	fingerprintKeys: boolean;
	/**
	 * SHIELD: AI software inventory — collectors look for installed AI apps,
	 * local model runtimes, editor AI extensions and configured MCP servers
	 * (names only). On by default: an inventory of installed software is not
	 * personal content.
	 */
	aiSoftware: boolean;
	agentGuard: AgentGuardLevel;
	/** Also check reads of secret files and of files holding sensitive data. */
	agentGuardFiles: boolean;
	/**
	 * With agentGuard "block": a machine that cannot read its policy refuses
	 * prompts instead of allowing them. Always false for any other level.
	 */
	guardFailClosed: boolean;
	editPolicy: EditPolicy;
	/**
	 * Prompt, response and tool bodies from coding agents: minimal (session
	 * bookends only), metadata_only (no bodies) or full. Machines may narrow it
	 * further locally; they cannot widen it.
	 */
	contentCapture: ContentCapture;
	/**
	 * SHIELD: prompt injection in coding-agent prompts, tool results and files
	 * the agent reads (hooks on each machine).
	 */
	injectionMode: AgentGuardLevel;
	/** SHIELD: prompt injection in what the MCP gateway serves and forwards. */
	gatewayInjectionMode: AgentGuardLevel;
	/**
	 * SHIELD: also ask the evaluation provider's model about content the rules
	 * find borderline. Sends that content to the provider the organisation chose.
	 */
	injectionLlmCheck: boolean;
	/**
	 * SHIELD: browser extension. What happens when a prompt to an AI site holds
	 * sensitive data, unless aiGuardKinds names the kind.
	 */
	aiGuard: AiGuardAction;
	/** SHIELD: per-kind overrides of aiGuard. */
	aiGuardKinds: AiGuardKinds;
	/** SHIELD: per AI vendor allow | warn | block; `default` covers the rest. */
	aiTools: AiTools;
	/** SHIELD: whether a warned person may send anyway, giving a reason. */
	aiWarnOverride: boolean;
	/**
	 * SHIELD: central policy. The AI proxy's own default action and per-kind
	 * actions (aiGuard and aiGuardKinds are the browser extension's). Computed
	 * from the enforcement policy; absent where nothing computed them.
	 */
	proxyGuard?: AiGuardAction;
	proxyGuardKinds?: AiGuardKinds;
	/**
	 * SHIELD: central policy. What coding-agent hooks do for each kind of
	 * sensitive data (every kind named). agentGuard is the strictest of them,
	 * for hooks that predate per-kind actions.
	 */
	agentGuardKinds?: Partial<Record<string, AgentGuardLevel>>;
	/**
	 * SHIELD: custom data kinds — the organisation's own kinds, each with what
	 * every channel does with it; absent where nothing computed them.
	 */
	customDataKinds?: Array<CustomDataKind & { actions: Record<"browser" | "proxy" | "coding_agents", AiGuardAction> }>;
	/**
	 * SHIELD: what the AI proxy does with a model or provider outside the
	 * approved list: off, warn or block. The list itself rides beside the
	 * policy as `approvedModels` (approvedModelsEnforcement).
	 */
	approvedModelsMode?: AgentGuardLevel;
	/**
	 * SHIELD: custom AI hosts — the organisation's own AI sites, each with its
	 * allow | warn | block (custom-ai-hosts.ts). The device policy route turns
	 * them into `aiHosts` / `aiTools` entries and `customAiHosts` for the
	 * browser extension.
	 */
	customAiHosts?: CustomAiHost[];
	/** SHIELD: whether the extension checks the text of files uploaded to AI sites. */
	fileUploadScan?: boolean;
	/** SHIELD: what the extension does with an uploaded file it cannot read: off (allow), warn or block. */
	fileUploadUninspectable?: AgentGuardLevel;
	/**
	 * SHIELD: company AI accounts only — what happens when an AI tool is signed
	 * in to a personal account or another organisation's: off, warn or block.
	 * The device policy adds what clients classify an account by
	 * (`companyAccounts`) when it is not off.
	 */
	personalAiAccounts?: AgentGuardLevel;
};

/**
 * Prompt-injection checks start at "warn": detections are recorded (and the
 * gateway annotates what it passes on) but nothing is stopped. Blocking a
 * heuristic's false positive would break a developer's session or an agent's
 * task; warn shows an organisation what the rules would stop before it
 * decides to.
 */
export const DEFAULT_INJECTION_MODE: AgentGuardLevel = "warn";

export const DEFAULT_EDIT_POLICY: EditPolicy = { rules: [], costPatterns: "off" };

export const DEFAULT_COLLECTOR_POLICY: CollectorPolicy = {
	browsing: "off",
	netObserve: false,
	fingerprintKeys: false,
	aiSoftware: true,
	agentGuard: "off",
	agentGuardFiles: true,
	guardFailClosed: false,
	editPolicy: DEFAULT_EDIT_POLICY,
	// Full is what machines sent before this was an organisation setting, so
	// leaving it unset changes nothing.
	contentCapture: "full",
	injectionMode: DEFAULT_INJECTION_MODE,
	gatewayInjectionMode: DEFAULT_INJECTION_MODE,
	injectionLlmCheck: false,
	aiGuard: DEFAULT_AI_GUARD,
	aiGuardKinds: {},
	aiTools: {},
	aiWarnOverride: DEFAULT_AI_WARN_OVERRIDE,
};

/** The policy's levelled dimensions, in the terms the resolver works in. */
export function levelsOf(
	policy: Pick<CollectorPolicy, "browsing" | "netObserve" | "fingerprintKeys" | "contentCapture"> & Partial<Pick<CollectorPolicy, "aiSoftware">>
): CollectionLevels {
	return {
		browsing: policy.browsing,
		network: policy.netObserve ? (policy.fingerprintKeys ? "fingerprints" : "connections") : "off",
		contentCapture: policy.contentCapture,
		// SHIELD: AI software inventory; a policy that predates it has the default.
		aiSoftware: policy.aiSoftware === false ? "off" : "on",
	};
}

/** The policy with its levelled dimensions replaced by `levels`. */
export function withLevels(policy: CollectorPolicy, levels: CollectionLevels): CollectorPolicy {
	return {
		...policy,
		browsing: levels.browsing,
		netObserve: levels.network !== "off",
		fingerprintKeys: levels.network === "fingerprints",
		contentCapture: levels.contentCapture,
		aiSoftware: levels.aiSoftware !== "off",
	};
}

const MAX_EDIT_RULES = 50;
const MAX_RULE_PATHS = 20;
const EDIT_PATH = /^[A-Za-z0-9_.\-*?/\\ ]{1,256}$/;

/** Validates edit rules from a request or a stored row. Returns the rules, or an error message. */
export function parseEditPolicy(input: unknown): [string | null, EditPolicy | null] {
	if (input === undefined || input === null) return [null, { ...DEFAULT_EDIT_POLICY }];
	if (typeof input !== "object" || Array.isArray(input)) return [getMessage().COLLECTOR_POLICY_INVALID_EDITS, null];
	const body = input as { rules?: unknown; costPatterns?: unknown };
	const costPatterns = body.costPatterns === undefined ? "off" : body.costPatterns;
	if (!isAgentGuardLevel(costPatterns)) return [getMessage().COLLECTOR_POLICY_INVALID_EDITS, null];
	const rawRules = body.rules === undefined ? [] : body.rules;
	if (!Array.isArray(rawRules) || rawRules.length > MAX_EDIT_RULES) return [getMessage().COLLECTOR_POLICY_INVALID_EDITS, null];
	const rules: EditRule[] = [];
	for (const raw of rawRules) {
		if (!raw || typeof raw !== "object") return [getMessage().COLLECTOR_POLICY_INVALID_EDITS, null];
		const rule = raw as Record<string, unknown>;
		const paths = Array.isArray(rule.paths) ? rule.paths.map((p) => String(p).trim()).filter(Boolean) : [];
		if (!paths.length || paths.length > MAX_RULE_PATHS || paths.some((p) => !EDIT_PATH.test(p))) {
			return [getMessage().COLLECTOR_POLICY_INVALID_EDIT_PATH, null];
		}
		if (rule.action !== "warn" && rule.action !== "block") return [getMessage().COLLECTOR_POLICY_INVALID_EDITS, null];
		rules.push({
			paths,
			action: rule.action,
			autoAcceptOnly: rule.autoAcceptOnly === true,
			reason: typeof rule.reason === "string" ? rule.reason.trim().slice(0, 200) : "",
		});
	}
	return [null, { rules, costPatterns }];
}

export const isAgentGuardLevel = (value: unknown): value is AgentGuardLevel =>
	typeof value === "string" && (AGENT_GUARD_LEVELS as readonly string[]).includes(value);

function isBrowsingLevel(value: unknown): value is BrowsingLevel {
	return (
		typeof value === "string" &&
		(BROWSING_LEVELS as readonly string[]).includes(value)
	);
}

/**
 * Validate a policy update. Returns the normalised policy, or an error message.
 * Fingerprinting reads process environments, which is only ever a step beyond
 * observing connections, so it cannot be on while observation is off.
 */
export function parseCollectorPolicy(
	input: unknown
): [string | null, CollectorPolicy | null] {
	if (!input || typeof input !== "object" || Array.isArray(input)) {
		return [getMessage().COLLECTOR_POLICY_NOT_OBJECT, null];
	}
	const body = input as Record<string, unknown>;
	if (!isBrowsingLevel(body.browsing)) {
		return [getMessage().COLLECTOR_POLICY_INVALID_BROWSING, null];
	}
	if (typeof body.netObserve !== "boolean") {
		return [getMessage().COLLECTOR_POLICY_INVALID_NET_OBSERVE, null];
	}
	if (
		body.fingerprintKeys !== undefined &&
		typeof body.fingerprintKeys !== "boolean"
	) {
		return [getMessage().COLLECTOR_POLICY_INVALID_FINGERPRINT_KEYS, null];
	}
	// Optional, so older clients that do not send them keep working.
	if (body.agentGuard !== undefined && !isAgentGuardLevel(body.agentGuard)) {
		return [getMessage().COLLECTOR_POLICY_INVALID_AGENT_GUARD, null];
	}
	// SHIELD: AI software inventory; optional, a client that does not send it keeps what is saved (see the route).
	if (body.aiSoftware !== undefined && typeof body.aiSoftware !== "boolean") {
		return [getMessage().COLLECTOR_POLICY_INVALID_AI_SOFTWARE, null];
	}
	if (body.agentGuardFiles !== undefined && typeof body.agentGuardFiles !== "boolean") {
		return [getMessage().COLLECTOR_POLICY_INVALID_AGENT_GUARD, null];
	}
	if (body.guardFailClosed !== undefined && typeof body.guardFailClosed !== "boolean") {
		return [getMessage().COLLECTOR_POLICY_INVALID_GUARD_FAIL_CLOSED, null];
	}
	// Optional, so older clients that do not send it keep the default.
	if (body.contentCapture !== undefined && !isLevel("contentCapture", body.contentCapture)) {
		return [getMessage().COLLECTOR_POLICY_INVALID_CONTENT_CAPTURE, null];
	}
	// SHIELD: optional too; a client that does not send them keeps what is saved (see the route).
	if (body.injectionMode !== undefined && !isAgentGuardLevel(body.injectionMode)) {
		return [getMessage().COLLECTOR_POLICY_INVALID_INJECTION_MODE, null];
	}
	if (body.gatewayInjectionMode !== undefined && !isAgentGuardLevel(body.gatewayInjectionMode)) {
		return [getMessage().COLLECTOR_POLICY_INVALID_INJECTION_MODE, null];
	}
	if (body.injectionLlmCheck !== undefined && typeof body.injectionLlmCheck !== "boolean") {
		return [getMessage().COLLECTOR_POLICY_INVALID_INJECTION_LLM_CHECK, null];
	}
	// SHIELD: AI enforcement settings are optional too; the route keeps what
	// is saved for any a client leaves out.
	if (body.aiGuard !== undefined && !isAiGuardAction(body.aiGuard)) {
		return [getMessage().COLLECTOR_POLICY_INVALID_AI_GUARD, null];
	}
	const aiGuardKinds = body.aiGuardKinds === undefined ? {} : parseAiGuardKinds(body.aiGuardKinds);
	if (!aiGuardKinds) return [getMessage().COLLECTOR_POLICY_INVALID_AI_GUARD_KINDS, null];
	const aiTools = body.aiTools === undefined ? {} : parseAiTools(body.aiTools);
	if (!aiTools) return [getMessage().COLLECTOR_POLICY_INVALID_AI_TOOLS, null];
	if (body.aiWarnOverride !== undefined && typeof body.aiWarnOverride !== "boolean") {
		return [getMessage().COLLECTOR_POLICY_INVALID_AI_WARN_OVERRIDE, null];
	}
	const [editErr, editPolicy] = parseEditPolicy(body.editPolicy);
	if (editErr || !editPolicy) return [editErr, null];
	const agentGuard = isAgentGuardLevel(body.agentGuard) ? body.agentGuard : "off";
	return [
		null,
		{
			browsing: body.browsing,
			netObserve: body.netObserve,
			fingerprintKeys: body.netObserve && body.fingerprintKeys === true,
			aiSoftware: body.aiSoftware !== false,
			agentGuard,
			agentGuardFiles: body.agentGuardFiles !== false,
			// Failing closed only means something when a guard blocks.
			guardFailClosed:
				failClosedApplies(agentGuard, isAiGuardAction(body.aiGuard) ? body.aiGuard : DEFAULT_AI_GUARD) &&
				body.guardFailClosed === true,
			editPolicy,
			contentCapture: isLevel("contentCapture", body.contentCapture) ? body.contentCapture : "full",
			injectionMode: isAgentGuardLevel(body.injectionMode) ? body.injectionMode : DEFAULT_INJECTION_MODE,
			gatewayInjectionMode: isAgentGuardLevel(body.gatewayInjectionMode) ? body.gatewayInjectionMode : DEFAULT_INJECTION_MODE,
			injectionLlmCheck: body.injectionLlmCheck === true,
			aiGuard: isAiGuardAction(body.aiGuard) ? body.aiGuard : DEFAULT_AI_GUARD,
			aiGuardKinds,
			aiTools,
			aiWarnOverride: body.aiWarnOverride === undefined ? DEFAULT_AI_WARN_OVERRIDE : body.aiWarnOverride === true,
		},
	];
}

/** A stored collector_policy row as a policy. Values it does not recognise read as the strictest. */
export function collectorPolicyFromRow(row: {
	browsingLevel: string;
	netObserve: boolean;
	fingerprintKeys: boolean;
	agentGuard: string;
	agentGuardFiles: boolean;
	guardFailClosed?: boolean | null;
	editRules?: string | null;
	editCostPatterns?: string | null;
	contentCapture?: string | null;
	injectionMode?: string | null;
	gatewayInjectionMode?: string | null;
	injectionLlmCheck?: boolean | null;
	aiGuard?: string | null;
	aiGuardKinds?: string | null;
	aiTools?: string | null;
	aiWarnOverride?: boolean | null;
	aiSoftware?: boolean | null;
}): CollectorPolicy {
	const browsing = isBrowsingLevel(row.browsingLevel)
		? row.browsingLevel
		: "off";
	let rules: unknown = [];
	try {
		rules = JSON.parse(row.editRules || "[]");
	} catch {
		rules = [];
	}
	const [, editPolicy] = parseEditPolicy({ rules, costPatterns: row.editCostPatterns || "off" });
	const agentGuard = isAgentGuardLevel(row.agentGuard) ? row.agentGuard : "off";
	return {
		browsing,
		netObserve: row.netObserve,
		fingerprintKeys: row.netObserve && row.fingerprintKeys,
		aiSoftware: row.aiSoftware !== false,
		agentGuard,
		agentGuardFiles: row.agentGuardFiles,
		guardFailClosed: failClosedApplies(agentGuard, aiGuardOf(row.aiGuard)) && row.guardFailClosed === true,
		editPolicy: editPolicy || { ...DEFAULT_EDIT_POLICY },
		// A stored value this does not recognise is read as the strictest.
		contentCapture:
			row.contentCapture === undefined || row.contentCapture === null
				? "full"
				: isLevel("contentCapture", row.contentCapture)
					? row.contentCapture
					: "minimal",
		// A stored mode this does not recognise is read as the strictest.
		injectionMode: injectionModeOf(row.injectionMode),
		gatewayInjectionMode: injectionModeOf(row.gatewayInjectionMode),
		injectionLlmCheck: row.injectionLlmCheck === true,
		// SHIELD: a stored value this does not recognise is read as the strictest.
		aiGuard: aiGuardOf(row.aiGuard),
		aiGuardKinds: aiGuardKindsOf(row.aiGuardKinds),
		aiTools: aiToolsOf(row.aiTools),
		aiWarnOverride: row.aiWarnOverride === undefined || row.aiWarnOverride === null ? DEFAULT_AI_WARN_OVERRIDE : row.aiWarnOverride,
	};
}

function injectionModeOf(value: string | null | undefined): AgentGuardLevel {
	if (value === undefined || value === null) return DEFAULT_INJECTION_MODE;
	return isAgentGuardLevel(value) ? value : "block";
}
