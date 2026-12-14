// SHIELD: one Policies page — what the page says about the policy as a whole:
// which section each setting lives in, its label, what blocks right now, and
// the one-line summary of each unsaved change. Pure, so the page and its tests
// share it.

import getMessage from "@/constants/messages";
import { AI_GUARD_KINDS, AI_TOOLS_DEFAULT, AI_WEB_VENDORS } from "@/lib/platform/collector/ai-guard";
import {
	ENFORCEMENT_CHANNELS,
	type EnforcementSettings,
	type EnforcementValue,
	aiToolKey,
	changedSettings,
	keyInfo,
	sensitiveAction,
} from "@/lib/platform/collector/enforcement-settings";
import type { EditRule } from "@/lib/platform/collector/policy-model";

export const POLICY_SECTIONS = ["sensitive-data", "ai-tools", "coding-agents", "sequence-policies"] as const;
export type PolicySection = (typeof POLICY_SECTIONS)[number];

/** The element id of a setting's row, for jump links. */
export const settingAnchor = (key: string) => `setting-${key}`;
export const sequenceAnchor = (key: string) => `sequence-${key}`;

const SENSITIVE_SCALARS = new Set(["aiWarnOverride", "guardFailClosed", "fileUploadScan", "fileUploadUninspectable"]);
const AI_TOOL_SCALARS = new Set(["approvedModelsMode", "customAiHosts", "personalAiAccounts"]);

/** The section a setting key is edited in. */
export function sectionOfKey(key: string): PolicySection {
	const info = keyInfo(key);
	if (info?.type === "sensitive" || SENSITIVE_SCALARS.has(key)) return "sensitive-data";
	if (info?.type === "tool" || AI_TOOL_SCALARS.has(key)) return "ai-tools";
	return "coding-agents";
}

// SHIELD: AI usage policy sub-tabs — each part of the page is a tab, picked by the address's #hash.
export const POLICY_TABS = [...POLICY_SECTIONS, "people-and-groups", "collector-protection", "history"] as const;
export type PolicyTab = (typeof POLICY_TABS)[number];

/** The tab an address #hash opens: a tab's own id, or the tab that holds a setting or sequence policy row. */
export function policyTabOfHash(hash: string): PolicyTab | null {
	const id = hash.replace(/^#/, "");
	if (!id) return null;
	if ((POLICY_TABS as readonly string[]).includes(id)) return id as PolicyTab;
	if (id.startsWith("setting-")) return sectionOfKey(id.slice("setting-".length));
	if (id.startsWith("sequence-")) return "sequence-policies";
	return null;
}

export function sectionLabel(section: PolicySection): string {
	const m = getMessage();
	return {
		"sensitive-data": m.CENTRAL_POLICY_TAB_SENSITIVE,
		"ai-tools": m.CENTRAL_POLICY_TAB_AI_TOOLS,
		"coding-agents": m.CENTRAL_POLICY_TAB_CODING,
		"sequence-policies": m.CENTRAL_POLICY_TAB_SEQUENCE,
	}[section];
}

/** A mode in the page's one vocabulary: Off, Warn, Mask, Block (an allowed AI tool is Off). */
export function modeLabel(mode: string): string {
	return getMessage().POLICIES_MODE_LABELS[mode] || mode;
}

const SCALAR_LABELS = (): Record<string, string> => {
	const m = getMessage();
	return {
		aiWarnOverride: m.COLLECTOR_POLICY_AI_WARN_OVERRIDE_LABEL,
		guardFailClosed: m.COLLECTOR_POLICY_GUARD_FAIL_CLOSED_LABEL,
		fileUploadScan: m.FILE_UPLOADS_SCAN_LABEL,
		fileUploadUninspectable: m.FILE_UPLOADS_UNINSPECTABLE_LABEL,
		approvedModelsMode: m.CENTRAL_POLICY_APPROVED_MODELS_TITLE,
		customAiHosts: m.CUSTOM_AI_HOSTS_TITLE,
		personalAiAccounts: m.AI_ACCOUNT_ENFORCEMENT_LABEL,
		agentGuardFiles: m.COLLECTOR_POLICY_AGENT_GUARD_FILES_LABEL,
		editCostPatterns: m.COLLECTOR_POLICY_EDIT_COST_LABEL,
		editRules: m.COLLECTOR_POLICY_EDIT_RULES_LABEL,
		injectionMode: `${m.COLLECTOR_POLICY_INJECTION_TITLE} · ${m.COLLECTOR_POLICY_INJECTION_AGENTS_LABEL}`,
		gatewayInjectionMode: `${m.COLLECTOR_POLICY_INJECTION_TITLE} · ${m.COLLECTOR_POLICY_INJECTION_GATEWAY_LABEL}`,
		injectionLlmCheck: m.COLLECTOR_POLICY_INJECTION_LLM_LABEL,
		// SHIELD: sandbox policy.
		sandboxEgress: m.SANDBOX_EGRESS_TITLE,
		sandboxPaths: m.SANDBOX_PATHS_TITLE,
	};
};

const kindLabel = (kind: string) => getMessage().COLLECTOR_POLICY_AI_KIND_LABELS[kind] || kind;
const channelLabel = (layer: string) => (layer === "all" ? getMessage().CENTRAL_POLICY_COL_ALL : getMessage().CENTRAL_POLICY_CHANNEL_LABELS[layer] || layer);
const toolName = (vendor: string) =>
	vendor === AI_TOOLS_DEFAULT ? getMessage().COLLECTOR_POLICY_AI_TOOLS_DEFAULT_LABEL : getMessage().COLLECTOR_POLICY_AI_VENDOR_LABELS[vendor] || vendor;

/** A setting's label, as the change summary names it. */
export function settingLabel(key: string): string {
	const m = getMessage();
	const info = keyInfo(key);
	if (info?.type === "sensitive") return `${info.cell === "default" ? m.CENTRAL_POLICY_ROW_DEFAULT : kindLabel(info.cell)} · ${channelLabel(info.layer)}`;
	if (info?.type === "tool") return toolName(info.vendor);
	return SCALAR_LABELS()[key] || key;
}

/** A value in the page's vocabulary. */
export function valueLabel(value: EnforcementValue | null | undefined, inheritedWord: string): string {
	const m = getMessage();
	if (value === null || value === undefined) return inheritedWord;
	if (typeof value === "boolean") return modeLabel(value ? "on" : "off");
	if (typeof value === "string") return modeLabel(value);
	if (Array.isArray(value)) {
		// SHIELD: sandbox policy — egress rules count as rules too.
		const rules = value.length > 0 && typeof value[0] === "object" && value[0] !== null && ("paths" in value[0] || "ports" in value[0]);
		return rules ? m.POLICIES_CHANGE_RULES(value.length) : m.POLICIES_CHANGE_HOSTS(value.length);
	}
	// SHIELD: sandbox policy — the extra paths, counted.
	if (typeof value === "object" && "readOnly" in value) return m.SANDBOX_PATHS_CHANGE(value.readOnly.length + value.readWrite.length);
	return String(value);
}

/** One line per changed enforcement setting: "Sensitive data: Payment card · Browser → Block". */
export function enforcementChanges(saved: EnforcementSettings, draft: EnforcementSettings, scope: "organisation" | "environment"): string[] {
	const m = getMessage();
	const inheritedWord = scope === "environment" ? m.POLICIES_CHANGE_INHERITED : m.POLICIES_CHANGE_DEFAULT;
	return Object.entries(changedSettings(saved, draft)).map(([key, { after }]) =>
		m.POLICIES_CHANGE(sectionLabel(sectionOfKey(key)), settingLabel(key), valueLabel(after, inheritedWord))
	);
}

export type SequenceState = { key: string; name: string; enabled: boolean; mode: string };

/** A sequence policy's mode as it applies: Off when it is switched off. */
export const sequenceMode = (p: Pick<SequenceState, "enabled" | "mode">) => (p.enabled ? p.mode : "off");

/** One line per sequence policy whose effective mode changes: "Sequence: Secret read, then data sent out → Warn". */
export function sequenceChanges(saved: SequenceState[], draft: SequenceState[]): string[] {
	const m = getMessage();
	const before = new Map(saved.map((p) => [p.key, sequenceMode(p)]));
	return draft
		.filter((p) => before.has(p.key) && before.get(p.key) !== sequenceMode(p))
		.map((p) => m.POLICIES_CHANGE(m.POLICIES_SECTION_SEQUENCE_SHORT, p.name, modeLabel(sequenceMode(p))));
}

export type BlockingItem = { section: PolicySection; label: string; anchor: string };

/** Every saved setting whose effective mode is Block, across all sections, with where to jump to. */
export function blockingSettings(effective: EnforcementSettings, sequence: SequenceState[] | null): BlockingItem[] {
	const m = getMessage();
	const out: BlockingItem[] = [];
	for (const channel of ENFORCEMENT_CHANNELS) {
		const kinds = AI_GUARD_KINDS.filter((kind) => sensitiveAction(effective, channel, kind) === "block");
		if (kinds.length) {
			out.push({ section: "sensitive-data", label: m.POLICIES_BLOCKS_SENSITIVE(channelLabel(channel), kinds.map(kindLabel).join(", ")), anchor: "sensitive-data" });
		}
	}
	const level = (key: string) => {
		if (effective[key] === "block") {
			const section = sectionOfKey(key);
			out.push({ section, label: m.POLICIES_BLOCKS_ITEM(sectionLabel(section), settingLabel(key)), anchor: settingAnchor(key) });
		}
	};
	level("fileUploadUninspectable");
	const defaultTool = effective[aiToolKey(AI_TOOLS_DEFAULT)];
	const blockedTools = [...AI_WEB_VENDORS.filter((v) => (effective[aiToolKey(v)] ?? defaultTool) === "block").map(toolName)];
	if (defaultTool === "block") blockedTools.push(toolName(AI_TOOLS_DEFAULT));
	if (blockedTools.length) out.push({ section: "ai-tools", label: m.POLICIES_BLOCKS_TOOLS(blockedTools.join(", ")), anchor: "ai-tools" });
	level("approvedModelsMode");
	level("personalAiAccounts");
	level("editCostPatterns");
	const rules = Array.isArray(effective.editRules) ? (effective.editRules as EditRule[]).filter((r) => r && r.action === "block").length : 0;
	if (rules) out.push({ section: "coding-agents", label: m.POLICIES_BLOCKS_EDIT_RULES(rules), anchor: settingAnchor("editRules") });
	level("injectionMode");
	level("gatewayInjectionMode");
	for (const p of sequence || []) {
		if (sequenceMode(p) === "block") {
			out.push({ section: "sequence-policies", label: m.POLICIES_BLOCKS_ITEM(m.CENTRAL_POLICY_TAB_SEQUENCE, p.name), anchor: sequenceAnchor(p.key) });
		}
	}
	return out;
}

/** Old ?tab= values, and where each now lives. */
export function sectionOfTab(tab: string): PolicySection | null {
	if (tab === "policies") return "sequence-policies";
	return (POLICY_SECTIONS as readonly string[]).includes(tab) ? (tab as PolicySection) : null;
}
