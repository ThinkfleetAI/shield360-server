// SHIELD: central policy — the organisation's enforcement policy, pure.
//
// One policy per organisation drives every enforcement point: the browser
// extension, the AI proxy (local, container and hosted) and the coding-agent
// hooks the collector installs. An environment (database config) may override
// any single setting. Both are stored as the same thing: a flat map of setting
// keys to values. The organisation's map is complete; an environment's holds
// only the keys it overrides, so
//
//     effective = { ...organisation, ...environment overrides }
//
// and "reset to inherited" is deleting a key. Keys:
//
//   sensitive.<layer>.<cell>   off | warn | mask | block
//       layer: all | browser | proxy | coding_agents
//       cell:  default | one of AI_GUARD_KINDS
//   aiTools.<vendor|default>   allow | warn | block (extension and proxy)
//   aiWarnOverride, guardFailClosed, agentGuardFiles, injectionLlmCheck  boolean
//   editCostPatterns, injectionMode, gatewayInjectionMode                off | warn | block
//   approvedModelsMode                                                   off | warn | block
//   editRules                                                            EditRule[]
//   customAiHosts                                     CustomAiHost[] (optional)
//   fileUploadScan                                            boolean (optional)
//   fileUploadUninspectable                          off | warn | block (optional)
//   personalAiAccounts                               off | warn | block (optional)
//   sandboxEgress                        SandboxEgressRule[] (optional)
//   sandboxPaths                         { readOnly, readWrite } (optional)
//   customDataKinds                      CustomDataKind[] (optional)
//
// SHIELD: custom data kinds — an organisation's own kinds of sensitive data
// (custom-data-kinds.ts) are rows of the same table: their cells are
// `sensitive.<layer>.custom_<id>`, resolved exactly as a built-in kind's.
//
// What happens to one kind of sensitive data in one channel is the most
// specific value set: the channel's own value for the kind, then the
// channel's default, then the value for the kind in every channel, then the
// default for every channel (sensitiveAction). Coding agents cannot mask a
// value inside a prompt they have already been given, so `mask` is refused
// for the coding_agents layer and a mask inherited from `all` is enforced
// there as block — the value still never reaches the model.
//
// The device policy keeps its field names (aiGuard, aiGuardKinds, agentGuard,
// …); enforcementView computes them from the effective map, and adds
// proxyGuard / proxyGuardKinds / agentGuardKinds for clients that read them.
//
// No database, no server-only imports: the policy screen uses this too.

import {
	AI_GUARD_ACTIONS,
	AI_GUARD_KINDS,
	AI_TOOLS_DEFAULT,
	AI_VENDOR_ID,
	MAX_AI_TOOLS,
	type AiGuardAction,
	type AiGuardKind,
	type AiGuardKinds,
	type AiTools,
	isAiGuardAction,
	isAiGuardKind,
	isAiToolAction,
} from "@/lib/platform/collector/ai-guard";
import {
	type AgentGuardLevel,
	type CollectorPolicy,
	type EditRule,
	isAgentGuardLevel,
	parseEditPolicy,
} from "@/lib/platform/collector/policy-model";
// SHIELD: custom AI hosts — the organisation's own AI sites for the browser extension.
import { type CustomAiHost, type CustomHostReason, parseCustomAiHosts, storedCustomAiHosts } from "@/lib/platform/collector/custom-ai-hosts";
// SHIELD: sandbox policy — what agent sandboxes (OpenShell) may reach and read.
import {
	type EgressErrorReason,
	type PathsErrorReason,
	type SandboxEgressRule,
	type SandboxPaths,
	parseSandboxEgress,
	parseSandboxPaths,
	storedSandboxEgress,
	storedSandboxPaths,
} from "@/lib/platform/openshell/model";
// SHIELD: custom data kinds — the organisation's own kinds of sensitive data.
import {
	type CustomDataKind,
	type CustomKindCell,
	type CustomKindReason,
	MAX_CUSTOM_DATA_KINDS,
	customKindCell,
	isCustomKindCell,
	parseCustomDataKinds,
	storedCustomDataKinds,
} from "@/lib/platform/collector/custom-data-kinds";

/** Where a policy is enforced. */
export const ENFORCEMENT_CHANNELS = ["browser", "proxy", "coding_agents"] as const;
export type EnforcementChannel = (typeof ENFORCEMENT_CHANNELS)[number];

/** `all` applies to every channel; a channel's own layer is more specific. */
export const SENSITIVE_LAYERS = ["all", ...ENFORCEMENT_CHANNELS] as const;
export type SensitiveLayer = (typeof SENSITIVE_LAYERS)[number];

export const SENSITIVE_CELLS = ["default", ...AI_GUARD_KINDS] as const;
/** A kind of sensitive data: built in, or one the organisation defined (`custom_<id>`). */
export type SensitiveKind = AiGuardKind | CustomKindCell;
export type SensitiveCell = (typeof SENSITIVE_CELLS)[number] | CustomKindCell;

/** The actions each layer accepts: coding agents cannot mask. */
export const CHANNEL_ACTIONS: Record<SensitiveLayer, readonly AiGuardAction[]> = {
	all: AI_GUARD_ACTIONS,
	browser: AI_GUARD_ACTIONS,
	proxy: AI_GUARD_ACTIONS,
	coding_agents: ["off", "warn", "block"],
};

/**
 * The kinds coding-agent hooks did not look for before per-kind actions
 * (cli/internal/coding/guard DefaultKinds leaves them out: an address or a
 * phone number in code is usually noise). The default policy keeps them off
 * for coding agents, where an administrator can see and change it.
 */
export const CODING_AGENT_DEFAULT_OFF_KINDS: readonly AiGuardKind[] = ["email", "phone", "iban", "ip_address"];

export const SCALAR_KINDS = {
	aiWarnOverride: "boolean",
	guardFailClosed: "boolean",
	agentGuardFiles: "boolean",
	injectionLlmCheck: "boolean",
	editCostPatterns: "level",
	injectionMode: "level",
	gatewayInjectionMode: "level",
	// SHIELD: what the AI proxy does with a model or provider outside the
	// environment's approved list (lib/platform/governance/approved-models.ts).
	approvedModelsMode: "level",
	editRules: "rules",
	// SHIELD: custom AI hosts — sites the organisation adds to the browser
	// extension's coverage (custom-ai-hosts.ts), and what the extension does
	// with files uploaded to AI sites: check their text with the browser's
	// sensitive-data actions, and what happens to a file it cannot read.
	customAiHosts: "hosts",
	fileUploadScan: "boolean",
	fileUploadUninspectable: "level",
	// SHIELD: company AI accounts only — what the extension, the AI proxy and
	// coding-agent hooks do when an AI tool is signed in to a personal account
	// or another organisation's (lib/platform/ai-accounts/enforcement.ts).
	personalAiAccounts: "level",
	// SHIELD: sandbox policy — the hosts agent sandboxes may reach and the
	// paths they may read or write (lib/platform/openshell/model.ts).
	sandboxEgress: "egress",
	sandboxPaths: "paths",
	// SHIELD: custom data kinds — the definitions; their actions are sensitive cells.
	customDataKinds: "customKinds",
} as const;
export type ScalarKey = keyof typeof SCALAR_KINDS;
export const SCALAR_KEYS = Object.keys(SCALAR_KINDS) as ScalarKey[];

/**
 * Scalar settings added after organisations had saved complete policies: a
 * saved policy (and an API client) may leave them out, and they then read as
 * these values. Every other scalar key is required.
 */
export const OPTIONAL_SCALAR_DEFAULTS: Readonly<Partial<Record<ScalarKey, EnforcementValue>>> = Object.freeze({
	customAiHosts: [],
	fileUploadScan: true,
	fileUploadUninspectable: "off",
	personalAiAccounts: "off",
	sandboxEgress: [],
	sandboxPaths: { readOnly: [], readWrite: [] },
	customDataKinds: [],
});

export type EnforcementValue = string | boolean | EditRule[] | CustomAiHost[] | SandboxEgressRule[] | SandboxPaths | CustomDataKind[];
/** A flat map of setting keys to values; see the top of this file. */
export type EnforcementSettings = Record<string, EnforcementValue>;

export const sensitiveKey = (layer: SensitiveLayer, cell: SensitiveCell) => `sensitive.${layer}.${cell}`;
export const aiToolKey = (vendor: string) => `aiTools.${vendor}`;

/** Keys every organisation policy has; an organisation cannot unset them. */
export const REQUIRED_KEYS: readonly string[] = [sensitiveKey("all", "default"), ...SCALAR_KEYS.filter((key) => !(key in OPTIONAL_SCALAR_DEFAULTS))];

/**
 * The policy of an organisation that has never set one, and of an environment
 * with no collector_policy row. It is what those enforced before this policy
 * existed: nothing is blocked, warned or masked.
 */
export const DEFAULT_ENFORCEMENT_SETTINGS: Readonly<EnforcementSettings> = Object.freeze({
	[sensitiveKey("all", "default")]: "off",
	[sensitiveKey("coding_agents", "default")]: "off",
	...Object.fromEntries(CODING_AGENT_DEFAULT_OFF_KINDS.map((kind) => [sensitiveKey("coding_agents", kind), "off"])),
	aiWarnOverride: true,
	guardFailClosed: false,
	agentGuardFiles: true,
	injectionLlmCheck: false,
	editCostPatterns: "off",
	injectionMode: "warn",
	gatewayInjectionMode: "warn",
	approvedModelsMode: "off",
	editRules: [],
});

export type KeyInfo =
	| { type: "sensitive"; layer: SensitiveLayer; cell: SensitiveCell }
	| { type: "tool"; vendor: string }
	| { type: "scalar"; key: ScalarKey };

/** What a setting key names, or null for a key that is not one. */
export function keyInfo(key: string): KeyInfo | null {
	if (typeof key !== "string") return null;
	if (key.startsWith("sensitive.")) {
		const [, layer, cell, extra] = key.split(".");
		if (extra !== undefined) return null;
		if (!(SENSITIVE_LAYERS as readonly string[]).includes(layer)) return null;
		if (cell !== "default" && !isAiGuardKind(cell) && !isCustomKindCell(cell)) return null;
		return { type: "sensitive", layer: layer as SensitiveLayer, cell: cell as SensitiveCell };
	}
	if (key.startsWith("aiTools.")) {
		const vendor = key.slice("aiTools.".length);
		if (vendor !== AI_TOOLS_DEFAULT && !AI_VENDOR_ID.test(vendor)) return null;
		return { type: "tool", vendor };
	}
	if ((SCALAR_KEYS as string[]).includes(key)) return { type: "scalar", key: key as ScalarKey };
	return null;
}

export type SettingsError =
	| "not_object"
	| "unknown_key"
	| "invalid_value"
	| "coding_mask"
	| "missing_required"
	| "too_many_tools"
	| "invalid_edit_rules"
	| "invalid_custom_hosts"
	| "invalid_sandbox_egress"
	| "invalid_sandbox_paths"
	| "invalid_custom_kinds";

/** SHIELD: custom AI hosts — which entry was refused and why, for the message. */
export type SettingsErrorDetail = {
	index?: number;
	host?: string;
	reason?: CustomHostReason | "not_list" | "too_many" | "invalid_entry" | "invalid_action" | EgressErrorReason | PathsErrorReason | CustomKindReason;
	/** SHIELD: sandbox policy — the rule or path refused. */
	name?: string;
	path?: string;
	/** SHIELD: custom data kinds — the keyword or mask refused. */
	value?: string;
};

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	!!value && typeof value === "object" && !Array.isArray(value);

/** Checks one value against its key. Returns the normalised value, or the error. */
function checkValue(info: KeyInfo, value: unknown, detail?: SettingsErrorDetail): [SettingsError | null, EnforcementValue | null] {
	if (info.type === "sensitive") {
		if (!isAiGuardAction(value)) return ["invalid_value", null];
		if (!CHANNEL_ACTIONS[info.layer].includes(value)) return ["coding_mask", null];
		return [null, value];
	}
	if (info.type === "tool") return isAiToolAction(value) ? [null, value] : ["invalid_value", null];
	const kind = SCALAR_KINDS[info.key];
	if (kind === "boolean") return typeof value === "boolean" ? [null, value] : ["invalid_value", null];
	if (kind === "level") return isAgentGuardLevel(value) ? [null, value] : ["invalid_value", null];
	if (kind === "hosts") {
		const hosts = parseCustomAiHosts(value);
		if (hosts.ok) return [null, hosts.hosts];
		if (detail) {
			detail.reason = hosts.error === "invalid_host" ? hosts.reason : hosts.error;
			if ("index" in hosts) detail.index = hosts.index;
			if ("host" in hosts) detail.host = hosts.host;
		}
		return ["invalid_custom_hosts", null];
	}
	if (kind === "egress") {
		const rules = parseSandboxEgress(value);
		if (rules.ok) return [null, rules.rules];
		if (detail) {
			detail.reason = rules.reason;
			if (rules.index !== undefined) detail.index = rules.index;
			if (rules.name) detail.name = rules.name;
		}
		return ["invalid_sandbox_egress", null];
	}
	if (kind === "paths") {
		const paths = parseSandboxPaths(value);
		if (paths.ok) return [null, paths.paths];
		if (detail) {
			detail.reason = paths.reason;
			if (paths.path) detail.path = paths.path;
		}
		return ["invalid_sandbox_paths", null];
	}
	if (kind === "customKinds") {
		const kinds = parseCustomDataKinds(value);
		if (kinds.ok) return [null, kinds.kinds];
		if (detail) {
			detail.reason = kinds.reason;
			if (kinds.index !== undefined) detail.index = kinds.index;
			if (kinds.name) detail.name = kinds.name;
			if (kinds.value) detail.value = kinds.value;
		}
		return ["invalid_custom_kinds", null];
	}
	const [err, parsed] = parseEditPolicy({ rules: value, costPatterns: "off" });
	if (err || !parsed || !Array.isArray(value)) return ["invalid_edit_rules", null];
	return [null, parsed.rules];
}

/** More keys than this is not a policy anyone wrote. */
const MAX_KEYS = SENSITIVE_LAYERS.length * (SENSITIVE_CELLS.length + MAX_CUSTOM_DATA_KINDS) + MAX_AI_TOOLS + SCALAR_KEYS.length;

/**
 * Settings from a request. `complete` (an organisation's policy) also needs
 * every required key. Nothing unknown is accepted: an unknown key, kind,
 * vendor or action, or mask for coding agents, is an error naming the key.
 */
export function parseEnforcementSettings(
	input: unknown,
	{ complete }: { complete: boolean }
): { ok: true; settings: EnforcementSettings } | { ok: false; error: SettingsError; key?: string; detail?: SettingsErrorDetail } {
	if (!isPlainObject(input)) return { ok: false, error: "not_object" };
	const entries = Object.entries(input);
	if (entries.length > MAX_KEYS) return { ok: false, error: "unknown_key" };
	const settings: EnforcementSettings = {};
	let tools = 0;
	for (const [key, value] of entries) {
		const info = keyInfo(key);
		if (!info) return { ok: false, error: "unknown_key", key };
		const detail: SettingsErrorDetail = {};
		const [err, normalised] = checkValue(info, value, detail);
		if (err || normalised === null) return { ok: false, error: err || "invalid_value", key, ...(Object.keys(detail).length ? { detail } : {}) };
		if (info.type === "tool" && ++tools > MAX_AI_TOOLS) return { ok: false, error: "too_many_tools", key };
		settings[key] = normalised;
	}
	if (complete) {
		const missing = REQUIRED_KEYS.find((key) => settings[key] === undefined);
		if (missing) return { ok: false, error: "missing_required", key: missing };
	}
	return { ok: true, settings };
}

/**
 * Settings as stored. Never refuses: an unknown key is dropped; a value this
 * does not recognise reads as the strictest (a damaged row blocks, it never
 * loosens); mask stored for coding agents reads as block; edit rules that no
 * longer validate are dropped.
 */
export function storedEnforcementSettings(raw: string | null | undefined): EnforcementSettings {
	let value: unknown = {};
	try {
		value = raw ? JSON.parse(raw) : {};
	} catch {
		value = {};
	}
	if (!isPlainObject(value)) return {};
	const out: EnforcementSettings = {};
	let tools = 0;
	for (const [key, v] of Object.entries(value)) {
		const info = keyInfo(key);
		if (!info) continue;
		const [err, normalised] = checkValue(info, v);
		if (!err && normalised !== null) {
			if (info.type === "tool" && ++tools > MAX_AI_TOOLS) continue;
			out[key] = normalised;
			continue;
		}
		if (info.type === "sensitive" || info.type === "tool") out[key] = "block";
		else if (info.type === "scalar" && SCALAR_KINDS[info.key] === "level") out[key] = "block";
		// A damaged entry is dropped; the rest of the list still applies.
		else if (info.type === "scalar" && SCALAR_KINDS[info.key] === "hosts") out[key] = storedCustomAiHosts(v);
		// SHIELD: sandbox policy — a damaged rule or path is dropped: it can only have allowed something.
		else if (info.type === "scalar" && SCALAR_KINDS[info.key] === "egress") out[key] = storedSandboxEgress(v);
		else if (info.type === "scalar" && SCALAR_KINDS[info.key] === "paths") out[key] = storedSandboxPaths(v);
		// SHIELD: custom data kinds — a damaged definition is dropped; the others still apply.
		else if (info.type === "scalar" && SCALAR_KINDS[info.key] === "customKinds") out[key] = storedCustomDataKinds(v);
	}
	return out;
}

/** The required keys an organisation's stored policy must have, from the defaults. */
const REQUIRED_DEFAULTS: EnforcementSettings = Object.fromEntries(REQUIRED_KEYS.map((key) => [key, DEFAULT_ENFORCEMENT_SETTINGS[key]]));

/**
 * The settings that apply to an environment: its organisation's policy (the
 * defaults when there is none) with the environment's overrides on top.
 */
export function effectiveSettings(
	organisation: EnforcementSettings | null | undefined,
	overrides?: EnforcementSettings | null
): EnforcementSettings {
	return { ...REQUIRED_DEFAULTS, ...(organisation ?? DEFAULT_ENFORCEMENT_SETTINGS), ...(overrides ?? {}) };
}

const action = (settings: EnforcementSettings, layer: SensitiveLayer, cell: SensitiveCell): AiGuardAction | undefined => {
	const value = settings[sensitiveKey(layer, cell)];
	return isAiGuardAction(value) ? value : undefined;
};

/** Coding agents enforce a mask they inherit as block. */
const forChannel = (channel: EnforcementChannel, value: AiGuardAction): AiGuardAction =>
	channel === "coding_agents" && value === "mask" ? "block" : value;

/** SHIELD: custom data kinds — the kinds the organisation defined, as the settings hold them. */
export function customDataKindsOf(settings: EnforcementSettings): CustomDataKind[] {
	return storedCustomDataKinds(settings.customDataKinds);
}

/** Every kind the settings act on: the built-in ones, then the organisation's own. */
export function sensitiveKindsOf(settings: EnforcementSettings): SensitiveKind[] {
	return [...AI_GUARD_KINDS, ...customDataKindsOf(settings).map((kind) => customKindCell(kind.id))];
}

/** What one channel does with one kind of sensitive data. */
export function sensitiveAction(settings: EnforcementSettings, channel: EnforcementChannel, kind: SensitiveKind): AiGuardAction {
	const value =
		action(settings, channel, kind) ?? action(settings, channel, "default") ?? action(settings, "all", kind) ?? action(settings, "all", "default") ?? "off";
	return forChannel(channel, value);
}

/** What one channel does with a kind it has no value for (a kind added later). */
export function channelDefault(settings: EnforcementSettings, channel: EnforcementChannel): AiGuardAction {
	return forChannel(channel, action(settings, channel, "default") ?? action(settings, "all", "default") ?? "off");
}

/**
 * The layer and cell a channel's action for a kind comes from — for the
 * policy screen to say "from All channels", "from this channel's default".
 */
export function sensitiveSource(settings: EnforcementSettings, channel: EnforcementChannel, kind: SensitiveKind): { layer: SensitiveLayer; cell: SensitiveCell } {
	if (action(settings, channel, kind)) return { layer: channel, cell: kind };
	if (action(settings, channel, "default")) return { layer: channel, cell: "default" };
	if (action(settings, "all", kind)) return { layer: "all", cell: kind };
	return { layer: "all", cell: "default" };
}

/** The value an unset cell stands for: what the next layer down gives it. */
export function cellFallback(settings: EnforcementSettings, layer: SensitiveLayer, cell: SensitiveCell): AiGuardAction {
	const allDefault = action(settings, "all", "default") ?? "off";
	if (layer === "all") return allDefault;
	if (cell === "default") return forChannel(layer, allDefault);
	return forChannel(layer, action(settings, layer, "default") ?? action(settings, "all", cell) ?? allDefault);
}

/** The per-vendor tool actions. */
export function aiToolsOfSettings(settings: EnforcementSettings): AiTools {
	const out: AiTools = {};
	for (const [key, value] of Object.entries(settings)) {
		const info = keyInfo(key);
		if (info?.type === "tool" && isAiToolAction(value)) out[info.vendor] = value;
	}
	return out;
}

/** Whether any channel blocks any kind: failing closed means something only then. */
export function anyBlock(settings: EnforcementSettings): boolean {
	return ENFORCEMENT_CHANNELS.some((channel) => sensitiveKindsOf(settings).some((kind) => sensitiveAction(settings, channel, kind) === "block"));
}

const bool = (value: EnforcementValue | undefined, fallback: boolean) => (typeof value === "boolean" ? value : fallback);
const level = (value: EnforcementValue | undefined, fallback: AgentGuardLevel): AgentGuardLevel => (isAgentGuardLevel(value) ? value : fallback);

const STRICTNESS: Record<string, number> = { off: 0, warn: 1, mask: 2, block: 3 };

/**
 * A channel's default and per-kind actions in the device policy's terms: the
 * default, and each kind something sets explicitly (in the channel or for
 * every channel), so a policy made from the old fields gives back exactly
 * those fields.
 */
function channelGuard(settings: EnforcementSettings, channel: "browser" | "proxy"): { guard: AiGuardAction; kinds: AiGuardKinds } {
	const kinds: AiGuardKinds = {};
	for (const kind of AI_GUARD_KINDS) {
		if (action(settings, channel, kind) || action(settings, "all", kind)) kinds[kind] = sensitiveAction(settings, channel, kind);
	}
	return { guard: channelDefault(settings, channel), kinds };
}

/** The enforcement part of the device policy, computed from the effective settings. */
export type EnforcementView = Pick<
	CollectorPolicy,
	| "agentGuard"
	| "agentGuardFiles"
	| "guardFailClosed"
	| "editPolicy"
	| "injectionMode"
	| "gatewayInjectionMode"
	| "injectionLlmCheck"
	| "aiGuard"
	| "aiGuardKinds"
	| "aiTools"
	| "aiWarnOverride"
> & {
	proxyGuard: AiGuardAction;
	proxyGuardKinds: AiGuardKinds;
	agentGuardKinds: Record<AiGuardKind, AgentGuardLevel>;
	approvedModelsMode: AgentGuardLevel;
	customAiHosts: CustomAiHost[];
	fileUploadScan: boolean;
	fileUploadUninspectable: AgentGuardLevel;
	personalAiAccounts: AgentGuardLevel;
	/**
	 * SHIELD: custom data kinds — each kind the organisation defined, with what
	 * every channel does with it. A separate field: clients that predate it
	 * ignore it, and the built-in fields above keep their meaning exactly.
	 */
	customDataKinds: CustomDataKindView[];
};

/** A custom kind as clients receive it: its definition and each channel's action. */
export type CustomDataKindView = CustomDataKind & { actions: Record<EnforcementChannel, AiGuardAction> };

/** SHIELD: custom data kinds — the definitions with every channel's resolved action. */
export function customDataKindViews(settings: EnforcementSettings): CustomDataKindView[] {
	return customDataKindsOf(settings).map((kind) => {
		const cell = customKindCell(kind.id);
		const actions = Object.fromEntries(ENFORCEMENT_CHANNELS.map((channel) => [channel, sensitiveAction(settings, channel, cell)])) as Record<
			EnforcementChannel,
			AiGuardAction
		>;
		return { ...kind, actions };
	});
}

export function enforcementView(settings: EnforcementSettings): EnforcementView {
	const browser = channelGuard(settings, "browser");
	const proxy = channelGuard(settings, "proxy");
	const agentGuardKinds = Object.fromEntries(
		AI_GUARD_KINDS.map((kind) => [kind, sensitiveAction(settings, "coding_agents", kind) as AgentGuardLevel])
	) as Record<AiGuardKind, AgentGuardLevel>;
	// Hooks that predate per-kind actions apply one level to every kind they
	// check: the strictest, so none of them is enforced more loosely.
	const agentGuard = Object.values(agentGuardKinds).reduce<AgentGuardLevel>((worst, v) => (STRICTNESS[v] > STRICTNESS[worst] ? v : worst), "off");
	const editRules = Array.isArray(settings.editRules) ? (settings.editRules as EditRule[]) : [];
	return {
		agentGuard,
		agentGuardFiles: bool(settings.agentGuardFiles, true),
		guardFailClosed: bool(settings.guardFailClosed, false) && anyBlock(settings),
		editPolicy: { rules: editRules, costPatterns: level(settings.editCostPatterns, "off") },
		injectionMode: level(settings.injectionMode, "warn"),
		gatewayInjectionMode: level(settings.gatewayInjectionMode, "warn"),
		injectionLlmCheck: bool(settings.injectionLlmCheck, false),
		aiGuard: browser.guard,
		aiGuardKinds: browser.kinds,
		aiTools: aiToolsOfSettings(settings),
		aiWarnOverride: bool(settings.aiWarnOverride, true),
		proxyGuard: proxy.guard,
		proxyGuardKinds: proxy.kinds,
		agentGuardKinds,
		approvedModelsMode: level(settings.approvedModelsMode, "off"),
		customAiHosts: Array.isArray(settings.customAiHosts) ? storedCustomAiHosts(settings.customAiHosts) : [],
		fileUploadScan: bool(settings.fileUploadScan, true),
		fileUploadUninspectable: level(settings.fileUploadUninspectable, "off"),
		personalAiAccounts: level(settings.personalAiAccounts, "off"),
		customDataKinds: customDataKindViews(settings),
	};
}

/** A collector policy with its enforcement settings replaced by the view's. */
export function withEnforcement(policy: CollectorPolicy, view: EnforcementView): CollectorPolicy {
	return { ...policy, ...view };
}

/**
 * The settings that enforce exactly what an environment's collector_policy
 * row enforced before this policy existed: the extension's (and proxy's)
 * default and per-kind actions for every channel, and the coding-agent level
 * for the kinds the hooks looked for, with the others off.
 */
export function legacyToSettings(policy: CollectorPolicy): EnforcementSettings {
	const out: EnforcementSettings = { [sensitiveKey("all", "default")]: policy.aiGuard };
	for (const [kind, value] of Object.entries(policy.aiGuardKinds || {})) {
		if (isAiGuardKind(kind) && isAiGuardAction(value)) out[sensitiveKey("all", kind)] = value;
	}
	out[sensitiveKey("coding_agents", "default")] = policy.agentGuard;
	for (const kind of CODING_AGENT_DEFAULT_OFF_KINDS) out[sensitiveKey("coding_agents", kind)] = "off";
	for (const [vendor, value] of Object.entries(policy.aiTools || {})) {
		if (keyInfo(aiToolKey(vendor)) && isAiToolAction(value)) out[aiToolKey(vendor)] = value;
	}
	out.aiWarnOverride = policy.aiWarnOverride;
	out.guardFailClosed = policy.guardFailClosed;
	out.agentGuardFiles = policy.agentGuardFiles;
	out.injectionLlmCheck = policy.injectionLlmCheck;
	out.editCostPatterns = policy.editPolicy?.costPatterns ?? "off";
	out.injectionMode = policy.injectionMode;
	out.gatewayInjectionMode = policy.gatewayInjectionMode;
	// Not in the old policy: nothing enforced the approved list before.
	out.approvedModelsMode = "off";
	out.editRules = policy.editPolicy?.rules ?? [];
	return out;
}

/** JSON with object keys sorted at every depth, so equal values give equal text. */
export function canonicalSettingsJson(value: unknown): string {
	if (Array.isArray(value)) return `[${value.map((item) => canonicalSettingsJson(item)).join(",")}]`;
	if (value && typeof value === "object") {
		const entries = Object.entries(value as Record<string, unknown>)
			.filter(([, v]) => v !== undefined)
			.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
		return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalSettingsJson(v)}`).join(",")}}`;
	}
	return JSON.stringify(value ?? null);
}

const same = (a: EnforcementValue | undefined, b: EnforcementValue | undefined) => canonicalSettingsJson(a) === canonicalSettingsJson(b);

/**
 * What an environment enforces, reduced to what a client acts on: every
 * channel's action for every kind and its default, every tool's action, and
 * the scalar settings. Two settings maps enforce the same thing exactly when
 * these are equal.
 */
export function enforcementFingerprint(settings: EnforcementSettings): string {
	const view = enforcementView(settings);
	const sensitive: Record<string, string> = {};
	for (const channel of ENFORCEMENT_CHANNELS) {
		sensitive[`${channel}.default`] = channelDefault(settings, channel);
		for (const kind of AI_GUARD_KINDS) sensitive[`${channel}.${kind}`] = sensitiveAction(settings, channel, kind);
	}
	const tools = view.aiTools;
	const toolDefault = tools[AI_TOOLS_DEFAULT] ?? "allow";
	const resolvedTools: Record<string, string> = { [AI_TOOLS_DEFAULT]: toolDefault };
	for (const vendor of Object.keys(tools)) resolvedTools[vendor] = tools[vendor] ?? toolDefault;
	for (const vendor of Object.keys(resolvedTools)) if (resolvedTools[vendor] === toolDefault && vendor !== AI_TOOLS_DEFAULT) delete resolvedTools[vendor];
	return canonicalSettingsJson({
		sensitive,
		tools: resolvedTools,
		agentGuardFiles: view.agentGuardFiles,
		guardFailClosed: view.guardFailClosed,
		editPolicy: view.editPolicy,
		injectionMode: view.injectionMode,
		gatewayInjectionMode: view.gatewayInjectionMode,
		injectionLlmCheck: view.injectionLlmCheck,
		aiWarnOverride: view.aiWarnOverride,
		approvedModelsMode: view.approvedModelsMode,
		customAiHosts: view.customAiHosts,
		fileUploadScan: view.fileUploadScan,
		fileUploadUninspectable: view.fileUploadUninspectable,
		personalAiAccounts: view.personalAiAccounts,
		// SHIELD: custom data kinds — definitions and every channel's action.
		customDataKinds: view.customDataKinds,
		// SHIELD: sandbox policy — enforced by agent sandboxes, not by the view's clients.
		sandboxEgress: storedSandboxEgress(settings.sandboxEgress),
		sandboxPaths: storedSandboxPaths(settings.sandboxPaths),
	});
}

/**
 * The overrides that make `base` enforce what `target` enforces. A key the
 * target sets differently is copied; a key only the base sets (which an
 * override cannot unset) is pinned to what the target gives it through its
 * own fallbacks. Applying the result to base is equal to target in
 * enforcementFingerprint — the tests hold it to that.
 */
export function overridesBetween(base: EnforcementSettings, target: EnforcementSettings): EnforcementSettings {
	const out: EnforcementSettings = {};
	const keys = Array.from(new Set([...Object.keys(base), ...Object.keys(target)]));
	for (const key of keys) {
		if (same(base[key], target[key])) continue;
		if (target[key] !== undefined) {
			out[key] = target[key];
			continue;
		}
		const info = keyInfo(key);
		if (!info) continue;
		if (info.type === "tool") {
			const targetDefault = target[aiToolKey(AI_TOOLS_DEFAULT)];
			out[key] = info.vendor === AI_TOOLS_DEFAULT ? "allow" : isAiToolAction(targetDefault) ? targetDefault : "allow";
		} else if (info.type === "sensitive") {
			if (info.layer !== "all" && info.cell === "default") {
				// Unset in the target, a channel's default lets each kind fall
				// through to `all`. Pin every kind the target leaves unset.
				out[key] = cellFallback(target, info.layer, "default");
				for (const kind of sensitiveKindsOf(target)) {
					const kindKey = sensitiveKey(info.layer, kind);
					if (target[kindKey] === undefined) out[kindKey] = sensitiveAction(target, info.layer, kind);
				}
			} else if (out[key] === undefined) {
				out[key] = cellFallback(target, info.layer, info.cell);
			}
		} else {
			out[key] = REQUIRED_DEFAULTS[key] ?? OPTIONAL_SCALAR_DEFAULTS[key as ScalarKey]!;
		}
	}
	return out;
}

/** The keys whose value differs between two maps, with both values. For the audit record. */
export function changedSettings(
	before: EnforcementSettings,
	after: EnforcementSettings
): Record<string, { before: EnforcementValue | null; after: EnforcementValue | null }> {
	const out: Record<string, { before: EnforcementValue | null; after: EnforcementValue | null }> = {};
	for (const key of Array.from(new Set([...Object.keys(before), ...Object.keys(after)])).sort()) {
		if (!same(before[key], after[key])) out[key] = { before: before[key] ?? null, after: after[key] ?? null };
	}
	return out;
}

export type MigrationEnvironment = {
	databaseConfigId: string;
	environment: string;
	createdAt: Date;
	settings: EnforcementSettings;
};

export type MigrationPlan = {
	organisation: EnforcementSettings;
	/** Only the environments that differ from the organisation, each with its overrides. */
	overrides: Record<string, EnforcementSettings>;
};

/**
 * The first enforcement policy of an organisation, from what each of its
 * environments enforced. The settings most environments share become the
 * organisation's; a tie goes to the group with a "production" environment,
 * then to the group holding the oldest environment. Every other environment
 * gets exactly the overrides that keep what it enforced (overridesBetween),
 * so nothing any environment enforces changes. No environments: the defaults.
 */
export function planOrganisationPolicy(environments: MigrationEnvironment[]): MigrationPlan {
	if (!environments.length) return { organisation: { ...DEFAULT_ENFORCEMENT_SETTINGS }, overrides: {} };
	const groups = new Map<string, MigrationEnvironment[]>();
	for (const env of environments) {
		const key = canonicalSettingsJson(env.settings);
		groups.set(key, [...(groups.get(key) || []), env]);
	}
	const isProduction = (env: MigrationEnvironment) => env.environment.trim().toLowerCase() === "production";
	const oldest = (members: MigrationEnvironment[]) => Math.min(...members.map((env) => env.createdAt.getTime()));
	const chosen = Array.from(groups.values()).sort((a, b) => {
		if (a.length !== b.length) return b.length - a.length;
		const ap = a.some(isProduction) ? 1 : 0;
		const bp = b.some(isProduction) ? 1 : 0;
		if (ap !== bp) return bp - ap;
		return oldest(a) - oldest(b);
	})[0];
	const organisation = { ...chosen[0].settings };
	const overrides: Record<string, EnforcementSettings> = {};
	for (const env of environments) {
		if (chosen.includes(env)) continue;
		const diff = overridesBetween(organisation, env.settings);
		if (Object.keys(diff).length) overrides[env.databaseConfigId] = diff;
	}
	return { organisation, overrides };
}

/**
 * What an older client changing the old fields on /api/collector/policy
 * means, as overrides of the environment it changed. Only fields that changed
 * are translated: aiGuard and aiGuardKinds set the extension's and the
 * proxy's values (the old fields covered both); agentGuard sets the coding
 * agents' level for the kinds the old hooks checked; the rest map one to one.
 */
export function legacyChangeOverrides(before: CollectorPolicy, next: CollectorPolicy, current: EnforcementSettings): EnforcementSettings {
	const out: EnforcementSettings = {};
	const both = (cell: SensitiveCell, value: AiGuardAction) => {
		out[sensitiveKey("browser", cell)] = value;
		out[sensitiveKey("proxy", cell)] = value;
	};
	// A channel's default outranks a kind set for every channel, so when the
	// default changes every kind the client named is pinned as it named it.
	const guardChanged = before.aiGuard !== next.aiGuard;
	if (guardChanged) both("default", next.aiGuard);
	const kinds = new Set([...Object.keys(before.aiGuardKinds || {}), ...Object.keys(next.aiGuardKinds || {})]);
	for (const kind of Array.from(kinds)) {
		if (!isAiGuardKind(kind)) continue;
		const now = next.aiGuardKinds?.[kind];
		if (guardChanged || before.aiGuardKinds?.[kind] !== now) both(kind, now ?? next.aiGuard);
	}
	if (before.agentGuard !== next.agentGuard) {
		out[sensitiveKey("coding_agents", "default")] = next.agentGuard;
		for (const kind of AI_GUARD_KINDS) {
			out[sensitiveKey("coding_agents", kind)] = CODING_AGENT_DEFAULT_OFF_KINDS.includes(kind)
				? sensitiveAction(current, "coding_agents", kind)
				: next.agentGuard;
		}
	}
	const tools = new Set([...Object.keys(before.aiTools || {}), ...Object.keys(next.aiTools || {})]);
	for (const vendor of Array.from(tools)) {
		const was = before.aiTools?.[vendor];
		const now = next.aiTools?.[vendor];
		if (was === now || !keyInfo(aiToolKey(vendor))) continue;
		out[aiToolKey(vendor)] = now ?? (vendor === AI_TOOLS_DEFAULT ? "allow" : next.aiTools?.[AI_TOOLS_DEFAULT] ?? "allow");
	}
	const scalar = <K extends ScalarKey>(key: K, was: EnforcementValue, now: EnforcementValue) => {
		if (!same(was, now)) out[key] = now;
	};
	scalar("aiWarnOverride", before.aiWarnOverride, next.aiWarnOverride);
	scalar("guardFailClosed", before.guardFailClosed, next.guardFailClosed);
	scalar("agentGuardFiles", before.agentGuardFiles, next.agentGuardFiles);
	scalar("injectionLlmCheck", before.injectionLlmCheck, next.injectionLlmCheck);
	scalar("injectionMode", before.injectionMode, next.injectionMode);
	scalar("gatewayInjectionMode", before.gatewayInjectionMode, next.gatewayInjectionMode);
	scalar("editCostPatterns", before.editPolicy?.costPatterns ?? "off", next.editPolicy?.costPatterns ?? "off");
	scalar("editRules", before.editPolicy?.rules ?? [], next.editPolicy?.rules ?? []);
	return out;
}

/** The enforcement fields of the old policy shape, for comparing what an older client sent. */
export function legacyEnforcementOf(policy: CollectorPolicy): string {
	return canonicalSettingsJson({
		agentGuard: policy.agentGuard,
		agentGuardFiles: policy.agentGuardFiles,
		guardFailClosed: policy.guardFailClosed,
		editPolicy: policy.editPolicy,
		injectionMode: policy.injectionMode,
		gatewayInjectionMode: policy.gatewayInjectionMode,
		injectionLlmCheck: policy.injectionLlmCheck,
		aiGuard: policy.aiGuard,
		aiGuardKinds: policy.aiGuardKinds,
		aiTools: policy.aiTools,
		aiWarnOverride: policy.aiWarnOverride,
	});
}

