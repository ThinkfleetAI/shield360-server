// SHIELD: OpenShell enforcement — the translator from an environment's
// Shield360 policy to an NVIDIA OpenShell sandbox policy (version 1 schema:
// crates/openshell-policy-schema in github.com/NVIDIA/OpenShell). Pure and
// deterministic: the same policy, in any order, gives the same YAML byte for
// byte, so its hash identifies it. The policy screen previews with it; the
// server signs what it returns for collectors to apply.
//
// Deny by default stays deny by default. OpenShell refuses every connection
// no rule allows and every path no rule grants, so this only ever writes what
// Shield360 allows: a blocked AI tool, a provider outside the approved list or
// a host nobody listed is simply absent.
//
// Every Shield360 rule that enforces something is in the report, translated or
// not. Nothing is dropped silently:
//
//   translated      OpenShell enforces it as Shield360 does
//   partial         OpenShell enforces part of it; the report says which part
//   unsupported     OpenShell has no construct for it; Shield360's own
//                   enforcement points (hooks, proxy, extension) still apply
//   not_applicable  it governs something a sandbox does not have (a browser,
//                   a person)
//
// Mapping (Shield360 → OpenShell):
//
//   aiTools.<vendor> allow / warn    network_policies.shield360_ai_<vendor>:
//                                    the vendor's model API hosts (REST,
//                                    enforce or audit) and product hosts
//   aiTools.<vendor> block           nothing: denied by default
//   approvedModelsMode + list        providers outside the list are left out
//                                    (block) or audited (warn); model names
//                                    are unsupported (they travel in bodies)
//   customAiHosts                    network_policies.shield360_custom_ai_hosts
//   AI endpoints (the environment's) network_policies.shield360_ai_endpoints
//   sandboxEgress                    network_policies.shield360_egress_<name>:
//                                    hosts, ports, access or allow rules,
//                                    deny_rules, binaries, enforce or audit
//   sandboxPaths                     filesystem_policy.read_only / read_write
//   agentGuardFiles                  filesystem_policy: credential stores are
//                                    never granted (partial: files inside the
//                                    working directory cannot be excluded)
//   guardFailClosed                  landlock.compatibility hard_requirement
//   everything else that enforces    reported (see REASONS)

import { stringify } from "yaml";
import { AI_HOST_PATTERNS, AI_PROVIDER_HOSTS, normalizeVendor } from "@/lib/platform/collector/ai-catalog";
import { AI_GUARD_KINDS, AI_TOOLS_DEFAULT, isAiToolAction } from "@/lib/platform/collector/ai-guard";
import { endpointProvider } from "@/lib/platform/collector/ai-endpoints";
import { storedCustomAiHosts } from "@/lib/platform/collector/custom-ai-hosts";
import {
	type EnforcementSettings,
	SENSITIVE_LAYERS,
	keyInfo,
	sensitiveKey,
} from "@/lib/platform/collector/enforcement-settings";
import type { EditRule } from "@/lib/platform/collector/policy-model";
import {
	ANY_BINARY,
	type SandboxEgressRule,
	storedSandboxEgress,
	storedSandboxPaths,
} from "@/lib/platform/openshell/model";

/** Bumped whenever the same input would translate differently. */
export const OPENSHELL_TRANSLATOR_VERSION = "2026-10-23.1";
/** The OpenShell policy schema version written. */
export const OPENSHELL_POLICY_VERSION = 1;

/** OpenShell's own default system paths (docs: default-policy), kept so images keep working. */
export const BASE_READ_ONLY = ["/bin", "/usr", "/lib", "/proc", "/dev/urandom", "/etc", "/var/log"] as const;
export const BASE_READ_WRITE = ["/tmp", "/dev/null"] as const;

export type ToolAction = "allow" | "warn" | "block";

export type ApprovedModelsInput = { enabled: boolean; providers: string[]; models: string[] };
export type SequencePolicyInput = { key: string; name: string; enabled: boolean; mode: string };

/** What the translator reads: one environment's policy and the lists beside it. */
export type OpenShellSource = {
	/** The environment's effective enforcement settings (organisation with its overrides). */
	settings: EnforcementSettings;
	approvedModels: ApprovedModelsInput;
	/** The environment's own cloud AI endpoints. */
	aiEndpoints: { host: string; provider: string }[];
	sequencePolicies: SequencePolicyInput[];
	/** How many group and person targets the organisation has. */
	targets: number;
};

export type ReportStatus = "translated" | "partial" | "unsupported" | "not_applicable";

export const REASONS = [
	"allowed",
	"denied_by_default",
	"warn_as_audit",
	"warn_as_allow",
	"no_api_hosts",
	"provider_list",
	"model_names",
	"egress_rule",
	"egress_rule_audit",
	"extra_paths",
	"credential_stores",
	"fail_closed",
	"content_inspection",
	"prompt_injection",
	"edit_paths",
	"cost_patterns",
	"account_identity",
	"sequence",
	"browser_only",
	"person_targets",
] as const;
export type ReportReason = (typeof REASONS)[number];

export type ReportEntry = {
	/** The Shield360 rule: a setting key, `customAiHosts[host]`, `sandboxEgress[name]`, `sequencePolicies[<key>]`… */
	rule: string;
	status: ReportStatus;
	reason: ReportReason;
	/** The OpenShell construct it became, when it became one. */
	openshell?: string;
	/** The value that matters for the reader (an action, a host, a count). */
	value?: string;
};

type Endpoint = Record<string, unknown>;
type NetworkRule = { name: string; endpoints: Endpoint[]; binaries: { path: string }[] };

export type OpenShellPolicyDocument = {
	version: number;
	filesystem_policy: { include_workdir: boolean; read_only: string[]; read_write: string[] };
	landlock: { compatibility: "best_effort" | "hard_requirement" };
	network_policies: Record<string, NetworkRule>;
};

export type OpenShellTranslation = {
	translatorVersion: string;
	policy: OpenShellPolicyDocument;
	/** The policy file, exactly as delivered. */
	yaml: string;
	report: ReportEntry[];
	summary: Record<ReportStatus, number>;
};

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const sortedUnique = (values: Iterable<string>) => Array.from(new Set(values)).sort(byText);
const ruleKey = (prefix: string, id: string) => `${prefix}${id.toLowerCase().replace(/[^a-z0-9_]/g, "_")}`;

const PRIVATE_IPV4 = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/;
const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/;

/** The hosts each vendor answers on: model APIs (inspected as REST) and product services (connection only). */
function vendorHosts(): Map<string, { api: string[]; app: string[] }> {
	const out = new Map<string, { api: Set<string>; app: Set<string> }>();
	const entry = (vendor: string) => {
		const id = normalizeVendor(vendor);
		if (!out.has(id)) out.set(id, { api: new Set(), app: new Set() });
		return out.get(id)!;
	};
	for (const h of AI_PROVIDER_HOSTS) (h.app ? entry(h.provider).app : entry(h.provider).api).add(h.host);
	for (const p of AI_HOST_PATTERNS) (p.app ? entry(p.provider).app : entry(p.provider).api).add(p.pattern);
	return new Map(Array.from(out.entries()).map(([vendor, hosts]) => [vendor, { api: sortedUnique(hosts.api), app: sortedUnique(hosts.app) }]));
}
const VENDOR_HOSTS = vendorHosts();

const STRICTNESS: Record<ToolAction, number> = { allow: 0, warn: 1, block: 2 };
const stricter = (a: ToolAction, b: ToolAction): ToolAction => (STRICTNESS[b] > STRICTNESS[a] ? b : a);

/** A vendor's own action (its key read the way the catalog names vendors), else the default, else allowed. */
function toolAction(settings: EnforcementSettings, vendor: string): ToolAction {
	let own: ToolAction | undefined;
	for (const [key, value] of Object.entries(settings)) {
		if (!key.startsWith("aiTools.") || !isAiToolAction(value)) continue;
		const named = key.slice("aiTools.".length);
		if (named !== AI_TOOLS_DEFAULT && normalizeVendor(named) === vendor) own = own ? stricter(own, value) : value;
	}
	if (own) return own;
	const fallback = settings[`aiTools.${AI_TOOLS_DEFAULT}`];
	return isAiToolAction(fallback) ? fallback : "allow";
}

/** What applies to a provider once the approved-model list has had its say. */
function providerAction(source: OpenShellSource, vendor: string): ToolAction {
	const action = toolAction(source.settings, vendor);
	const mode = source.settings.approvedModelsMode;
	const list = source.approvedModels;
	if ((mode === "warn" || mode === "block") && list.enabled && list.providers.length && !list.providers.map(normalizeVendor).includes(vendor)) {
		return stricter(action, mode);
	}
	return action;
}

function apiEndpoint(host: string, action: ToolAction): Endpoint {
	const out: Endpoint = { host, port: 443, protocol: "rest", enforcement: action === "warn" ? "audit" : "enforce", access: "full" };
	return out;
}

function connectionEndpoint(host: string): Endpoint {
	const out: Endpoint = { host, port: 443 };
	if (IPV4.test(host) && PRIVATE_IPV4.test(host)) out.allowed_ips = [host];
	return out;
}

const byHostPort = (a: Endpoint, b: Endpoint) => byText(String(a.host), String(b.host)) || Number(a.port ?? 0) - Number(b.port ?? 0);

function egressEndpoints(rule: SandboxEgressRule): Endpoint[] {
	const enforcement = rule.mode === "warn" ? "audit" : "enforce";
	const ports = [...rule.ports].sort((a, b) => a - b);
	return sortedUnique(rule.hosts).map((host) => {
		const endpoint: Endpoint = { host };
		if (ports.length === 1) endpoint.port = ports[0];
		else endpoint.ports = ports;
		if (IPV4.test(host) && PRIVATE_IPV4.test(host)) endpoint.allowed_ips = [host];
		if (rule.protocol === "rest") {
			endpoint.protocol = "rest";
			endpoint.enforcement = enforcement;
			if (rule.allow?.length) {
				endpoint.rules = rule.allow
					.map((r) => ({ allow: { method: r.method, path: r.path } }))
					.sort((a, b) => byText(`${a.allow.method} ${a.allow.path}`, `${b.allow.method} ${b.allow.path}`));
			} else {
				endpoint.access = rule.access ?? "full";
			}
			if (rule.deny?.length) {
				endpoint.deny_rules = rule.deny
					.map((r) => ({ method: r.method, path: r.path }))
					.sort((a, b) => byText(`${a.method} ${a.path}`, `${b.method} ${b.path}`));
			}
		}
		return endpoint;
	});
}

const binariesOf = (paths: string[]) => sortedUnique(paths.length ? paths : [ANY_BINARY]).map((path) => ({ path }));

/** The translation. Deterministic: see the top of this file. */
export function translateToOpenShell(source: OpenShellSource): OpenShellTranslation {
	const settings = source.settings;
	const report: ReportEntry[] = [];
	const network: Record<string, NetworkRule> = {};

	// ---- AI providers: the tool actions, narrowed by the approved list.
	for (const vendor of Array.from(VENDOR_HOSTS.keys()).sort(byText)) {
		const action = providerAction(source, vendor);
		if (action === "block") continue;
		const hosts = VENDOR_HOSTS.get(vendor)!;
		const name = ruleKey("shield360_ai_", vendor);
		network[name] = {
			name,
			endpoints: [...hosts.api.map((h) => apiEndpoint(h, action)), ...hosts.app.map(connectionEndpoint)].sort(byHostPort),
			binaries: binariesOf([]),
		};
	}
	const toolKeys = Object.keys(settings)
		.filter((key) => keyInfo(key)?.type === "tool")
		.sort(byText);
	for (const key of toolKeys) {
		const vendor = key.slice("aiTools.".length);
		const action = settings[key] as ToolAction;
		const id = vendor === AI_TOOLS_DEFAULT ? vendor : normalizeVendor(vendor);
		const openshell = vendor === AI_TOOLS_DEFAULT ? "network_policies.shield360_ai_*" : `network_policies.${ruleKey("shield360_ai_", id)}`;
		if (vendor !== AI_TOOLS_DEFAULT && !VENDOR_HOSTS.has(id)) {
			report.push({ rule: key, status: "not_applicable", reason: "no_api_hosts", value: action });
		} else if (action === "block") {
			report.push({ rule: key, status: "translated", reason: "denied_by_default", value: action });
		} else if (action === "warn") {
			report.push({ rule: key, status: "partial", reason: "warn_as_audit", openshell, value: action });
		} else {
			report.push({ rule: key, status: "translated", reason: "allowed", openshell, value: action });
		}
	}
	const approvedMode = settings.approvedModelsMode;
	if ((approvedMode === "warn" || approvedMode === "block") && source.approvedModels.enabled && source.approvedModels.providers.length) {
		report.push({
			rule: "approvedModelsMode",
			status: approvedMode === "block" ? "translated" : "partial",
			reason: approvedMode === "block" ? "provider_list" : "warn_as_audit",
			openshell: "network_policies.shield360_ai_*",
			value: sortedUnique(source.approvedModels.providers.map(normalizeVendor)).join(", "),
		});
		if (source.approvedModels.models.length) {
			report.push({ rule: "approvedModels.models", status: "unsupported", reason: "model_names", value: sortedUnique(source.approvedModels.models).join(", ") });
		}
	}

	// ---- The organisation's own AI sites: each host and its subdomains.
	const customHosts = storedCustomAiHosts(settings.customAiHosts);
	const customEndpoints: Endpoint[] = [];
	for (const entry of [...customHosts].sort((a, b) => byText(a.host, b.host))) {
		const base = entry.host.replace(/^\*\./, "");
		const rule = `customAiHosts[${entry.host}]`;
		if (entry.action === "block") {
			report.push({ rule, status: "translated", reason: "denied_by_default", value: entry.action });
			continue;
		}
		customEndpoints.push(connectionEndpoint(base));
		if (!IPV4.test(base)) customEndpoints.push({ host: `**.${base}`, port: 443 });
		report.push({
			rule,
			status: entry.action === "warn" ? "partial" : "translated",
			reason: entry.action === "warn" ? "warn_as_allow" : "allowed",
			openshell: "network_policies.shield360_custom_ai_hosts",
			value: entry.action,
		});
	}
	if (customEndpoints.length) {
		network.shield360_custom_ai_hosts = { name: "shield360_custom_ai_hosts", endpoints: dedupe(customEndpoints).sort(byHostPort), binaries: binariesOf([]) };
	}

	// ---- The environment's own cloud AI endpoints, under their provider's action.
	const endpointEntries: Endpoint[] = [];
	for (const endpoint of [...source.aiEndpoints].sort((a, b) => byText(a.host, b.host))) {
		const provider = normalizeVendor(endpoint.provider || endpointProvider(endpoint.host));
		const action = provider === "custom" ? toolAction(settings, AI_TOOLS_DEFAULT) : providerAction(source, provider);
		const rule = `aiEndpoints[${endpoint.host}]`;
		if (action === "block") {
			report.push({ rule, status: "translated", reason: "denied_by_default", value: provider });
			continue;
		}
		const out = apiEndpoint(endpoint.host, action);
		if (IPV4.test(endpoint.host) && PRIVATE_IPV4.test(endpoint.host)) out.allowed_ips = [endpoint.host];
		endpointEntries.push(out);
		report.push({
			rule,
			status: action === "warn" ? "partial" : "translated",
			reason: action === "warn" ? "warn_as_audit" : "allowed",
			openshell: "network_policies.shield360_ai_endpoints",
			value: provider,
		});
	}
	if (endpointEntries.length) {
		network.shield360_ai_endpoints = { name: "shield360_ai_endpoints", endpoints: dedupe(endpointEntries).sort(byHostPort), binaries: binariesOf([]) };
	}

	// ---- Sandbox egress rules, one network rule each.
	for (const rule of [...storedSandboxEgress(settings.sandboxEgress)].sort((a, b) => byText(a.name, b.name))) {
		const name = ruleKey("shield360_egress_", rule.name);
		network[name] = { name, endpoints: egressEndpoints(rule), binaries: binariesOf(rule.binaries) };
		report.push({
			rule: `sandboxEgress[${rule.name}]`,
			status: rule.mode === "warn" ? "partial" : "translated",
			reason: rule.mode === "warn" ? "egress_rule_audit" : "egress_rule",
			openshell: `network_policies.${name}`,
			value: sortedUnique(rule.hosts).join(", "),
		});
	}

	// ---- Files: the base system paths, the extra paths, nothing else.
	const paths = storedSandboxPaths(settings.sandboxPaths);
	const readWrite = [...BASE_READ_WRITE, ...sortedUnique(paths.readWrite).filter((p) => !(BASE_READ_WRITE as readonly string[]).includes(p))];
	const readOnly = [...BASE_READ_ONLY, ...sortedUnique(paths.readOnly).filter((p) => !(BASE_READ_ONLY as readonly string[]).includes(p) && !readWrite.includes(p))];
	if (paths.readOnly.length || paths.readWrite.length) {
		report.push({
			rule: "sandboxPaths",
			status: "translated",
			reason: "extra_paths",
			openshell: "filesystem_policy",
			value: `${paths.readOnly.length + paths.readWrite.length}`,
		});
	}
	if (settings.agentGuardFiles !== false) {
		report.push({ rule: "agentGuardFiles", status: "partial", reason: "credential_stores", openshell: "filesystem_policy" });
	}
	const failClosed = settings.guardFailClosed === true;
	if (failClosed) report.push({ rule: "guardFailClosed", status: "translated", reason: "fail_closed", openshell: "landlock.compatibility" });

	// ---- What OpenShell has no construct for, or a sandbox has no use for.
	for (const layer of SENSITIVE_LAYERS) {
		for (const cell of ["default", ...AI_GUARD_KINDS] as const) {
			const key = sensitiveKey(layer, cell);
			const value = settings[key];
			if (typeof value !== "string" || value === "off") continue;
			report.push({ rule: key, status: layer === "browser" ? "not_applicable" : "unsupported", reason: layer === "browser" ? "browser_only" : "content_inspection", value });
		}
	}
	for (const key of ["injectionMode", "gatewayInjectionMode"] as const) {
		const value = settings[key];
		if (typeof value === "string" && value !== "off") report.push({ rule: key, status: "unsupported", reason: "prompt_injection", value });
	}
	if (settings.injectionLlmCheck === true) report.push({ rule: "injectionLlmCheck", status: "unsupported", reason: "prompt_injection", value: "on" });
	const editRules = Array.isArray(settings.editRules) ? (settings.editRules as EditRule[]) : [];
	editRules.forEach((rule, i) => {
		report.push({ rule: `editRules[${i}]`, status: "unsupported", reason: "edit_paths", value: `${rule.action}: ${(rule.paths || []).join(", ")}` });
	});
	if (typeof settings.editCostPatterns === "string" && settings.editCostPatterns !== "off") {
		report.push({ rule: "editCostPatterns", status: "unsupported", reason: "cost_patterns", value: settings.editCostPatterns });
	}
	if (typeof settings.personalAiAccounts === "string" && settings.personalAiAccounts !== "off") {
		report.push({ rule: "personalAiAccounts", status: "unsupported", reason: "account_identity", value: settings.personalAiAccounts });
	}
	if (settings.aiWarnOverride === true) report.push({ rule: "aiWarnOverride", status: "not_applicable", reason: "browser_only", value: "on" });
	if (settings.fileUploadScan !== false) report.push({ rule: "fileUploadScan", status: "not_applicable", reason: "browser_only", value: "on" });
	if (typeof settings.fileUploadUninspectable === "string" && settings.fileUploadUninspectable !== "off") {
		report.push({ rule: "fileUploadUninspectable", status: "not_applicable", reason: "browser_only", value: settings.fileUploadUninspectable });
	}
	for (const policy of [...source.sequencePolicies].sort((a, b) => byText(a.key, b.key))) {
		if (!policy.enabled || policy.mode === "off") continue;
		report.push({ rule: `sequencePolicies[${policy.key}]`, status: "unsupported", reason: "sequence", value: policy.mode });
	}
	if (source.targets > 0) report.push({ rule: "targets", status: "not_applicable", reason: "person_targets", value: String(source.targets) });

	const policy: OpenShellPolicyDocument = {
		version: OPENSHELL_POLICY_VERSION,
		filesystem_policy: { include_workdir: true, read_only: readOnly, read_write: readWrite },
		landlock: { compatibility: failClosed ? "hard_requirement" : "best_effort" },
		network_policies: Object.fromEntries(Object.keys(network).sort(byText).map((key) => [key, network[key]])),
	};
	report.sort((a, b) => byText(a.rule, b.rule) || byText(a.reason, b.reason));
	const summary: Record<ReportStatus, number> = { translated: 0, partial: 0, unsupported: 0, not_applicable: 0 };
	for (const entry of report) summary[entry.status]++;
	return { translatorVersion: OPENSHELL_TRANSLATOR_VERSION, policy, yaml: renderPolicy(policy), report, summary };
}

function dedupe(endpoints: Endpoint[]): Endpoint[] {
	const seen = new Set<string>();
	return endpoints.filter((e) => {
		const key = JSON.stringify(e);
		if (seen.has(key)) return false;
		seen.add(key);
		return true;
	});
}

/** The policy file: a header naming its origin, then the document. */
export function renderPolicy(policy: OpenShellPolicyDocument): string {
	const header = [
		"# Generated by Shield360 from this environment's enforcement policy.",
		`# Translator ${OPENSHELL_TRANSLATOR_VERSION}. Change the policy in Shield360, not here: the next delivery replaces this file.`,
	].join("\n");
	return `${header}\n${stringify(policy, { lineWidth: 0, indent: 2 })}`;
}
