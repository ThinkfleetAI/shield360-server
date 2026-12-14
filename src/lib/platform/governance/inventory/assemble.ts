import { normalizeVendor, vendorForApp, vendorForService, vendorForTool } from "@/lib/platform/collector/ai-catalog";
import { isApproved, type ApprovedModelsPolicy } from "@/lib/platform/governance/approved-models";
import {
	apiKeyKey,
	// SHIELD: code security — an app found in code only.
	codeAppKey,
	describeKey,
	gatewayAgentKey,
	mcpKey,
	modelKey,
	networkAssetKey,
	telemetryKey,
	toolKey,
	vendorKey,
} from "./keys";
import {
	ASSET_TYPES,
	type Approval,
	type ApprovalCheck,
	type AssetType,
	type AssetUsage,
	type Evidence,
	type EvidenceSource,
	type EvidenceUnit,
	type HumanFields,
	type InventoryAsset,
	type InventoryFilters,
	type InventorySummary,
	type OutsideUse,
	effectiveStatus,
} from "./types";
// SHIELD: NAIC AI system register — each asset's profile in brief.
import type { AiSystemSummary } from "@/lib/platform/governance/ai-systems/types";
// SHIELD: AI software inventory — installed and configured AI software.
import { addInstalled, aiClassOf, aiClassSourceOf, matchesPresence, type InstalledInput } from "./installed";

export { effectiveStatus };

// Putting the inventory together from what the platform already reads.
//
// Nothing here queries anything: it works on the rows passed in, so each rule
// is tested on its own. The reads are in sources.ts.
//
// Every asset is built from evidence rows. A row adds to each asset it is
// evidence of — a coding tool's response is evidence of the tool, the model
// and the provider it went through — with the person and machine it came
// from. Approval is then worked out per asset from the uses recorded against
// it, exactly as the approved-models report (#222) checks each use: a tool's
// own vendor is its provider, so a model reached through Cursor is checked
// against "cursor".

// ---------------------------------------------------------------- input rows

export type UsageInput = { tool: string; model: string; user: string; host: string; responses: number; tokens: number; first: string; last: string };
export type ActivityInput = {
	name: string;
	user: string;
	host: string;
	seconds: number;
	first: string;
	last: string;
	/** SHIELD: the vendor the environment approved it under (its own AI catalogue addition). */
	vendor?: string;
	/** SHIELD: an approved website the collector does not time: counted in visits instead of seconds. */
	visits?: number;
};
export type NetworkInput = {
	provider: string;
	process: string;
	user: string;
	host: string;
	samples: number;
	first: string;
	last: string;
	/** SHIELD: what the process is, where the collector could tell (network_observations). */
	path?: string;
	bundleId?: string;
	appName?: string;
	parent?: string;
	/** SHIELD: api | app | endpoint — what kind of host it reached. */
	kind?: string;
	/** SHIELD: the AI hostnames it contacted (catalog matches only). */
	aiHosts?: string[];
};
/** SHIELD: an application seen with AI inference loaded (shield360_collector_ai_runtimes). */
/**
 * SHIELD: code security — one target's latest scan and the AI components it
 * lists (lib/security/code/governance.ts readCodeAiComponents).
 */
export type CodeAiComponentInput = {
	app: string;
	targetType: string;
	targetName: string;
	scannedAt: string;
	/** "ecosystem:name@version", sorted; at most a bounded number. */
	components: string[];
	/** Every AI component the scan lists, also those not named. */
	count: number;
};
/** SHIELD: code security — AI components named on one piece of evidence; the rest are counted. */
const CODE_EVIDENCE_NAMES = 5;

export type OnDeviceInput = {
	process: string;
	path?: string;
	bundleId?: string;
	appName?: string;
	user: string;
	host: string;
	/** Signature ids: onnxruntime, llama.cpp, coreml… */
	runtimes: string[];
	/** Model formats mapped (gguf, coreml…): it runs a model, not only links a runtime. */
	modelFormats: string[];
	/** An operating-system process: the OS's own AI features. */
	system: boolean;
	instances: number;
	first: string;
	last: string;
};
export type TelemetryInput = {
	agentKey: string;
	serviceName: string;
	/** controller | sdk | both | coding */
	source: string;
	codingVendor: string;
	models: string[];
	providers: string[];
	toolCount: number;
	requests: number;
	/** How many people a coding agent reported, not who. */
	users: number;
	first: string;
	last: string;
};
export type GatewayAgentInput = { id: string; name: string; agentKey: string | null; createdAt: string; lastUsedAt: string | null; grants: number };
export type GatewayResourceInput = {
	id: string;
	kind: string;
	name: string;
	enabled: boolean;
	tools: number;
	createdAt: string;
	/** SHIELD: inventory lifecycle — the tool names in its catalogue and the endpoint's host, for the comparator. */
	toolNames?: string[];
	endpoint?: string;
};
export type GatewayCallInput = { agentId: string; resourceId: string; calls: number; first: string; last: string };
export type SubscriptionInput = { id: string; name: string; vendor: string; plan: string; seats: number; createdAt: string };
export type ConnectorInput = { source: string; product: string; amount: number; first: string; last: string };
export type KeyInput = { source: string; keyId: string; product: string; name: string; token: string; createdAt: string | null; lastActivity: string | null };
/** SHIELD: Microsoft 365 Copilot use by app, per person (m365-copilot/read.ts copilotInventoryRows). */
export type M365CopilotInput = { app: string; user: string; personKey: string; interactions: number; first: string; last: string };

/** SHIELD: the Microsoft 365 Copilot asset, and one related asset per app it is used in. */
export const M365_COPILOT_ASSET = "Microsoft 365 Copilot";
const M365_APP_NAMES: Record<string, string> = {
	word: "Word",
	excel: "Excel",
	powerpoint: "PowerPoint",
	outlook: "Outlook",
	teams: "Teams",
	chat: "Copilot Chat",
	onenote: "OneNote",
	loop: "Loop",
	other: "other apps",
};
export const m365AppAssetName = (app: string) => (app === "chat" ? "Microsoft 365 Copilot Chat" : `Microsoft 365 Copilot in ${M365_APP_NAMES[app] || M365_APP_NAMES.other}`);

export type InventoryInput = {
	usage: UsageInput[];
	apps: ActivityInput[];
	sites: ActivityInput[];
	/** Already filtered as shadow AI filters it: no browsers, no address-only Google. */
	network: NetworkInput[];
	telemetry: TelemetryInput[];
	gatewayAgents: GatewayAgentInput[];
	gatewayResources: GatewayResourceInput[];
	gatewayCalls: GatewayCallInput[];
	subscriptions: SubscriptionInput[];
	connectors: ConnectorInput[];
	/** Live keys only. */
	keys: KeyInput[];
	/** SHIELD: Microsoft 365 Copilot use by app. Optional so inputs built before it existed still type-check. */
	m365?: M365CopilotInput[];
	/** SHIELD: AI software collectors found installed or configured. Optional, as m365 is. */
	installed?: InstalledInput[];
	/** SHIELD: applications with AI inference loaded (on-device AI). Optional, as m365 is. */
	onDevice?: OnDeviceInput[];
	/** SHIELD: code security — the AI components each target's latest scan lists. Optional, as m365 is. */
	code?: CodeAiComponentInput[];
	/** Issues #220's key hygiene found, by vendor key id. */
	keyIssues: Map<string, string[]>;
	/** Findings #224's access review made, by gateway agent id. */
	accessFindings: Map<string, number>;
	/** SHIELD: the environment's approved AI apps, by name, so a process named one is that app's asset. */
	additionalApps?: Record<string, string>;
};

export const EMPTY_INPUT = (): InventoryInput => ({
	usage: [],
	apps: [],
	sites: [],
	network: [],
	telemetry: [],
	gatewayAgents: [],
	gatewayResources: [],
	gatewayCalls: [],
	subscriptions: [],
	connectors: [],
	keys: [],
	m365: [],
	installed: [],
	onDevice: [],
	code: [],
	keyIssues: new Map(),
	accessFindings: new Map(),
});

// ---------------------------------------------------------------- vendors

/** The vendor a spend connector bills for. */
export function vendorForConnector(source: string): string {
	const known: Record<string, string> = {
		openai_costs: "openai",
		anthropic_costs: "anthropic",
		claude_enterprise: "anthropic",
		litellm_budgets: "litellm",
		openrouter: "openrouter",
		chatgpt_enterprise: "openai",
		github_copilot: "github",
		cursor: "cursor",
		azure_openai: "microsoft",
		aws_bedrock: "aws",
	};
	return known[source] ?? normalizeVendor(source.replace(/_(costs|seats|usage)$/, ""));
}

/** Who makes a model, from its name. Empty when the name does not say. */
export function vendorForModel(model: string): string {
	const name = (model || "").toLowerCase();
	const prefix = name.includes("/") ? name.split("/")[0] : "";
	if (prefix) return normalizeVendor(prefix);
	if (/claude|anthropic/.test(name)) return "anthropic";
	if (/^(gpt|o\d|chatgpt|text-embedding|davinci|dall-e|whisper|tts-|codex)|openai/.test(name)) return "openai";
	if (/gemini|gemma|palm|bison/.test(name)) return "google";
	if (/llama/.test(name)) return "meta";
	if (/mistral|mixtral|codestral|magistral|devstral/.test(name)) return "mistral";
	if (/grok/.test(name)) return "xai";
	if (/deepseek/.test(name)) return "deepseek";
	if (/^command|cohere/.test(name)) return "cohere";
	if (/qwen/.test(name)) return "alibaba";
	return "";
}

/** The provider a traced model call went through: the app's own provider when it names one. */
function tracedProvider(model: string, providers: string[]): string {
	const own = providers.map(normalizeVendor).filter(Boolean);
	if (own.length === 1) return own[0];
	return vendorForModel(model) || own[0] || "";
}

// ---------------------------------------------------------------- dates

/** ClickHouse and ISO timestamps alike, as ISO; null when there is none. */
export function toIso(value: string | Date | null | undefined): string | null {
	if (!value) return null;
	if (value instanceof Date) return Number.isFinite(value.getTime()) ? value.toISOString() : null;
	const text = String(value).trim();
	if (!text || text === "\\N" || text.startsWith("1970-01-01")) return null;
	const normalised = text.length === 10 ? `${text}T00:00:00Z` : /[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text.replace(" ", "T") : `${text.replace(" ", "T")}Z`;
	const t = new Date(normalised).getTime();
	return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

const earlier = (a: string | null, b: string | null) => (!a ? b : !b ? a : a < b ? a : b);
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : a > b ? a : b);

// ---------------------------------------------------------------- approval

/**
 * What the approved list says about an asset, from the uses recorded against
 * it. #222's own rule decides each use (isApproved: `*` wildcards, provider
 * prefixes, and a tool's vendor as its provider); an asset is approved only
 * when every use is.
 */
export function deriveApproval(
	policy: ApprovedModelsPolicy,
	checks: ApprovalCheck[]
): { approval: Approval; reason: InventoryAsset["approvalReason"]; outside: OutsideUse[] } {
	if (!policy.enabled) return { approval: "not_covered", reason: "policy_off", outside: [] };
	const usable = checks.filter((c) => c.vendor || c.model);
	if (!usable.length) return { approval: "not_covered", reason: "nothing_to_check", outside: [] };
	const outside: OutsideUse[] = [];
	for (const check of usable) {
		if (isApproved(policy, check.vendor, check.model)) continue;
		const reason = policy.providers.includes(normalizeVendor(check.vendor)) ? "model" : "provider";
		outside.push({ vendor: normalizeVendor(check.vendor), model: check.model, reason });
	}
	return outside.length ? { approval: "not_approved", reason: "outside", outside } : { approval: "approved", reason: "inside", outside: [] };
}

/**
 * SHIELD: the policy with the vendors the register approved (status override
 * `exception`, not expired) added to its providers. Unchanged when the list
 * is off or no vendor has such a decision.
 */
export function withApprovedVendors(policy: ApprovedModelsPolicy, records: Map<string, HumanFields>, now: Date): ApprovedModelsPolicy {
	if (!policy.enabled) return policy;
	const approved: string[] = [];
	for (const [key, record] of Array.from(records.entries())) {
		if (!key.startsWith("vendor:")) continue;
		if (effectiveStatus(record, "not_covered", now).status !== "exception") continue;
		const vendor = normalizeVendor(key.slice("vendor:".length));
		if (vendor && !policy.providers.includes(vendor)) approved.push(vendor);
	}
	return approved.length ? { ...policy, providers: [...policy.providers, ...approved] } : policy;
}

// ---------------------------------------------------------------- assembly

type Acc = {
	key: string;
	type: AssetType;
	name: string;
	vendor: string;
	firstSeen: string | null;
	lastSeen: string | null;
	usage: AssetUsage;
	people: Set<string>;
	machines: Set<string>;
	reportedUsers: number;
	evidence: Map<string, Evidence>;
	checks: Map<string, ApprovalCheck>;
	findings: InventoryAsset["findings"];
	related: Set<string>;
	/** SHIELD: inventory lifecycle — material attributes (lifecycle/model.ts). */
	attrs: Map<string, Set<string>>;
};

const zeroUsage = (): AssetUsage => ({ responses: 0, tokens: 0, seconds: 0, samples: 0, requests: 0, calls: 0 });

type Use = {
	user?: string;
	host?: string;
	first?: string | null;
	last?: string | null;
	usage?: Partial<AssetUsage>;
	evidence?: { source: EvidenceSource; name: string; count: number; unit: EvidenceUnit; detail?: string };
	check?: ApprovalCheck;
	related?: string[];
};

class Register {
	readonly assets = new Map<string, Acc>();

	touch(key: string, type: AssetType, name: string, vendor: string): Acc {
		let acc = this.assets.get(key);
		if (!acc) {
			acc = {
				key,
				type,
				name,
				vendor: normalizeVendor(vendor),
				firstSeen: null,
				lastSeen: null,
				usage: zeroUsage(),
				people: new Set(),
				machines: new Set(),
				reportedUsers: 0,
				evidence: new Map(),
				checks: new Map(),
				findings: {},
				related: new Set(),
				attrs: new Map(),
			};
			this.assets.set(key, acc);
		}
		if (!acc.vendor && vendor) acc.vendor = normalizeVendor(vendor);
		return acc;
	}

	use(acc: Acc, use: Use) {
		if (use.user) acc.people.add(use.user);
		if (use.host) acc.machines.add(use.host);
		const first = toIso(use.first ?? null);
		const last = toIso(use.last ?? null) ?? first;
		acc.firstSeen = earlier(acc.firstSeen, first ?? last);
		acc.lastSeen = later(acc.lastSeen, last);
		for (const [field, value] of Object.entries(use.usage ?? {}) as [keyof AssetUsage, number][]) {
			acc.usage[field] += Number.isFinite(value) ? value : 0;
		}
		if (use.evidence) {
			const e = use.evidence;
			const id = `${e.source}|${e.name}|${e.unit}|${e.detail ?? ""}`;
			const prior = acc.evidence.get(id);
			acc.evidence.set(id, {
				source: e.source,
				name: e.name,
				unit: e.unit,
				...(e.detail ? { detail: e.detail } : {}),
				count: (prior?.count ?? 0) + (Number.isFinite(e.count) ? e.count : 0),
				first: earlier(prior?.first ?? null, first ?? last),
				last: later(prior?.last ?? null, last),
			});
		}
		if (use.check && (use.check.vendor || use.check.model)) {
			const check = { vendor: normalizeVendor(use.check.vendor), model: use.check.model };
			acc.checks.set(`${check.vendor}|${check.model.toLowerCase()}`, check);
		}
		for (const key of use.related ?? []) if (key !== acc.key) acc.related.add(key);
	}

	/** SHIELD: inventory lifecycle — records values of a material attribute. */
	attr(acc: Acc, field: string, ...values: (string | null | undefined)[]) {
		const set = acc.attrs.get(field) ?? new Set<string>();
		for (const value of values) if (value) set.add(value);
		acc.attrs.set(field, set);
	}
}

/** Keys that stand for no asset: an empty name squashes to "tool:". */
const namedKey = (key: string) => !key.endsWith(":");

/**
 * SHIELD: NAIC AI system register — an asset's profile as the inventory uses
 * it: the summary it carries, and for an entry registered by hand, the name
 * and vendor it was given.
 */
export type RegisteredProfile = { summary: AiSystemSummary; name: string; vendor: string };

export function assembleInventory(
	input: InventoryInput,
	policy: ApprovedModelsPolicy,
	records: Map<string, HumanFields>,
	now = new Date(),
	profiles: Map<string, RegisteredProfile> = new Map()
): InventoryAsset[] {
	const reg = new Register();

	const vendorUse = (vendor: string, use: Use) => {
		const id = normalizeVendor(vendor);
		if (!id) return;
		reg.use(reg.touch(vendorKey(id), "vendor", id, id), { ...use, check: { vendor: id, model: "" } });
	};

	// Coding tools, from the collector's usage table.
	for (const row of input.usage) {
		const tKey = toolKey(row.tool);
		if (!namedKey(tKey)) continue;
		const provider = vendorForTool(row.tool);
		const model = row.model.trim();
		const mKey = model ? modelKey(model) : "";
		const base = { user: row.user, host: row.host, first: row.first, last: row.last, usage: { responses: row.responses, tokens: row.tokens } };
		const check = { vendor: provider, model };
		const toolAcc = reg.touch(tKey, "tool", row.tool, provider);
		reg.use(toolAcc, {
			...base,
			check,
			evidence: { source: "collector_usage", name: row.tool, count: row.responses, unit: "responses" },
			related: mKey ? [mKey, vendorKey(provider)] : [vendorKey(provider)],
		});
		reg.attr(toolAcc, "models", model);
		if (mKey) {
			reg.attr(reg.touch(mKey, "model", model, vendorForModel(model) || provider), "providers", normalizeVendor(provider));
			reg.use(reg.touch(mKey, "model", model, vendorForModel(model) || provider), {
				...base,
				check,
				evidence: { source: "collector_usage", name: row.tool, count: row.responses, unit: "responses" },
				related: [tKey],
			});
		}
		vendorUse(provider, { ...base, evidence: { source: "collector_usage", name: row.tool, count: row.responses, unit: "responses" }, related: [tKey] });
		const maker = vendorForModel(model);
		if (maker && maker !== normalizeVendor(provider)) {
			vendorUse(maker, { ...base, usage: {}, evidence: { source: "collector_usage", name: model, count: row.responses, unit: "responses" }, related: [mKey] });
		}
	}

	// AI desktop applications and AI websites.
	const activity = (rows: ActivityInput[], source: "app_activity" | "site_activity") => {
		for (const row of rows) {
			const tKey = toolKey(row.name);
			if (!namedKey(tKey)) continue;
			const vendor = row.vendor || (source === "app_activity" ? vendorForApp(row.name) : vendorForService(row.name));
			const visited = row.visits !== undefined;
			const base = { user: row.user, host: row.host, first: row.first, last: row.last, usage: visited ? {} : { seconds: row.seconds } };
			const evidence = visited
				? { source, name: row.name, count: row.visits ?? 0, unit: "visits" as const }
				: { source, name: row.name, count: row.seconds, unit: "seconds" as const };
			reg.use(reg.touch(tKey, "tool", row.name, vendor), { ...base, evidence, check: { vendor, model: "" }, related: [vendorKey(vendor)] });
			vendorUse(vendor, { ...base, evidence, related: [tKey] });
		}
	};
	activity(input.apps, "app_activity");
	activity(input.sites, "site_activity");

	// Processes talking to a provider directly: scripts, apps and agents.
	for (const row of input.network) {
		// SHIELD: keyed by bundle, then install path, then name; generic
		// runtimes per machine (keys.ts networkAssetKey).
		const { key: tKey, name } = networkAssetKey(row, input.additionalApps);
		if (!namedKey(tKey)) continue;
		const base = { user: row.user, host: row.host, first: row.first, last: row.last, usage: { samples: row.samples } };
		// SHIELD: the AI hostnames it contacted, where the collector saw them.
		const hosts = row.aiHosts ?? [];
		const detail = hosts.length ? `${normalizeVendor(row.provider)} · ${hosts.join(", ")}` : normalizeVendor(row.provider);
		const evidence = { source: "network" as const, name: row.process || name, count: row.samples, unit: "samples" as const, detail };
		const toolAcc = reg.touch(tKey, "tool", name, row.provider);
		reg.use(toolAcc, { ...base, evidence, check: { vendor: row.provider, model: "" }, related: [vendorKey(row.provider)] });
		reg.attr(toolAcc, "providers", normalizeVendor(row.provider));
		reg.attr(toolAcc, "hosts", ...hosts);
		vendorUse(row.provider, { ...base, evidence, related: [tKey] });
	}

	// SHIELD: on-device AI — an application with AI inference loaded is in
	// use, whether or not anything reaches the network. Keyed as network
	// observations are, so the same program is one asset either way.
	for (const row of input.onDevice ?? []) {
		if (!row.runtimes.length) continue;
		const { key: tKey, name } = networkAssetKey(row, input.additionalApps);
		if (!namedKey(tKey)) continue;
		const acc = reg.touch(tKey, "tool", name, "");
		const detail = [row.runtimes.join(", "), row.modelFormats.length ? `${row.modelFormats.join(", ")} model` : ""].filter(Boolean).join(" · ");
		reg.use(acc, {
			user: row.user,
			host: row.host,
			first: row.first,
			last: row.last,
			evidence: { source: "on_device", name: row.process || name, count: Math.max(1, row.instances), unit: "processes", detail },
		});
		reg.attr(acc, "onDeviceRuntimes", ...row.runtimes);
		reg.attr(acc, "onDevice", row.modelFormats.length ? "local_model" : "runtime");
		if (row.system) reg.attr(acc, "onDevice", "os_feature");
	}

	// Applications, agents and coding agents that send traces.
	const telemetryChecks = new Map<string, ApprovalCheck[]>();
	for (const row of input.telemetry) {
		if (!row.agentKey) continue;
		const coding = row.source === "coding";
		const name = coding ? row.codingVendor || row.serviceName : row.serviceName || row.agentKey;
		const key = coding ? toolKey(name) : telemetryKey(row.agentKey);
		if (!namedKey(key)) continue;
		const type: AssetType = coding ? "tool" : row.toolCount > 0 ? "agent" : "application";
		const toolVendor = coding ? vendorForTool(name) : "";
		const checks: ApprovalCheck[] = row.models.length
			? row.models.map((model) => ({ vendor: coding ? toolVendor : tracedProvider(model, row.providers), model }))
			: coding
				? [{ vendor: toolVendor, model: "" }]
				: row.providers.map((p) => ({ vendor: p, model: "" }));
		telemetryChecks.set(row.agentKey, checks);
		const evidence = { source: "traces" as const, name: row.serviceName || name, count: row.requests, unit: "requests" as const, detail: row.source };
		const base = { first: row.first, last: row.last, usage: { requests: row.requests } };
		const acc = reg.touch(key, type, name, coding ? toolVendor : row.providers[0] ?? "");
		// A row listed as an agent anywhere makes the asset an agent.
		if (acc.type === "application" && type === "agent") acc.type = "agent";
		acc.reportedUsers = Math.max(acc.reportedUsers, row.users);
		const modelKeys = row.models.map(modelKey);
		reg.use(acc, { ...base, evidence, related: modelKeys });
		reg.attr(acc, "models", ...row.models);
		if (!coding) {
			reg.attr(acc, "providers", ...row.providers.map(normalizeVendor));
			if (row.toolCount > 0) reg.attr(acc, "tools", String(row.toolCount));
		}
		for (const check of checks) reg.use(acc, { check });
		for (let i = 0; i < row.models.length; i++) {
			const model = row.models[i];
			const vendor = checks[i]?.vendor ?? "";
			reg.attr(reg.touch(modelKeys[i], "model", model, vendorForModel(model) || vendor), "providers", normalizeVendor(vendor));
			reg.use(reg.touch(modelKeys[i], "model", model, vendorForModel(model) || vendor), {
				first: row.first,
				last: row.last,
				evidence,
				check: { vendor, model },
				related: [key],
			});
		}
		for (const provider of Array.from(new Set([...row.providers, ...checks.map((c) => c.vendor)].map(normalizeVendor).filter(Boolean)))) {
			vendorUse(provider, { first: row.first, last: row.last, evidence, related: [key] });
		}
	}

	// SHIELD: code security — an app whose latest scans list AI components is
	// found in code. The evidence goes on the app's traced asset when it sends
	// traces under the same service name, else on an app known from its scans
	// alone. A package in the code says the app depends on it, not that it
	// calls a model, so no vendor or model is counted as used.
	const tracedApps = new Map<string, string>();
	for (const row of input.telemetry) {
		if (row.source !== "coding" && row.agentKey && row.serviceName && !tracedApps.has(row.serviceName)) tracedApps.set(row.serviceName, telemetryKey(row.agentKey));
	}
	for (const target of input.code ?? []) {
		if (!target.app || !target.count) continue;
		const key = tracedApps.get(target.app) ?? codeAppKey(target.app);
		if (!namedKey(key)) continue;
		const shown = target.components.slice(0, CODE_EVIDENCE_NAMES);
		const more = target.count - shown.length;
		reg.use(reg.touch(key, "application", target.app, ""), {
			first: target.scannedAt,
			last: target.scannedAt,
			evidence: {
				source: "code",
				name: target.targetName,
				count: target.count,
				unit: "components",
				detail: `${target.targetType} · ${shown.join(", ")}${more > 0 ? ` +${more}` : ""}`,
			},
		});
	}

	// The agent gateway: registered agents, their calls, and the servers they reach.
	const callsByAgent = new Map<string, { calls: number; first: string; last: string }>();
	const callsByResource = new Map<string, { calls: number; first: string; last: string; agents: Set<string> }>();
	for (const call of input.gatewayCalls) {
		const a = callsByAgent.get(call.agentId) ?? { calls: 0, first: call.first, last: call.last };
		a.calls += call.calls;
		a.first = earlier(a.first, call.first) ?? a.first;
		a.last = later(a.last, call.last) ?? a.last;
		callsByAgent.set(call.agentId, a);
		const r = callsByResource.get(call.resourceId) ?? { calls: 0, first: call.first, last: call.last, agents: new Set<string>() };
		r.calls += call.calls;
		r.first = earlier(r.first, call.first) ?? r.first;
		r.last = later(r.last, call.last) ?? r.last;
		r.agents.add(call.agentId);
		callsByResource.set(call.resourceId, r);
	}
	for (const agent of input.gatewayAgents) {
		const acc = reg.touch(gatewayAgentKey(agent.id), "agent", agent.name, "");
		const calls = callsByAgent.get(agent.id);
		reg.use(acc, {
			first: agent.createdAt,
			last: later(toIso(agent.lastUsedAt), toIso(calls?.last ?? null)) ?? agent.createdAt,
			usage: { calls: calls?.calls ?? 0 },
			evidence: { source: "gateway", name: agent.name, count: agent.grants, unit: "grants" },
			related: agent.agentKey ? [telemetryKey(agent.agentKey)] : [],
		});
		if (calls) reg.use(acc, { evidence: { source: "gateway", name: agent.name, count: calls.calls, unit: "calls" }, first: calls.first, last: calls.last });
		// An identity linked to the agent's traces is checked by the models those show.
		for (const check of telemetryChecks.get(agent.agentKey ?? "") ?? []) reg.use(acc, { check });
		reg.attr(acc, "grants", String(agent.grants));
		reg.attr(acc, "linked", agent.agentKey ? telemetryKey(agent.agentKey) : "");
		for (const check of telemetryChecks.get(agent.agentKey ?? "") ?? []) {
			reg.attr(acc, "models", check.model);
			reg.attr(acc, "providers", normalizeVendor(check.vendor));
		}
		const findings = input.accessFindings.get(agent.id);
		if (findings) acc.findings.accessFindings = findings;
	}
	for (const resource of input.gatewayResources) {
		const acc = reg.touch(mcpKey(resource.id), "mcp_server", resource.name, "");
		const calls = callsByResource.get(resource.id);
		reg.use(acc, {
			first: resource.createdAt,
			last: calls?.last ?? resource.createdAt,
			usage: { calls: calls?.calls ?? 0 },
			evidence: { source: "gateway", name: resource.name, count: resource.tools, unit: "tools", detail: resource.kind },
			related: Array.from(calls?.agents ?? []).map(gatewayAgentKey),
		});
		if (calls) reg.use(acc, { evidence: { source: "gateway", name: resource.name, count: calls.calls, unit: "calls", detail: resource.kind } });
		reg.attr(acc, "kind", resource.kind);
		reg.attr(acc, "enabled", resource.enabled ? "yes" : "no");
		reg.attr(acc, "tools", ...(resource.toolNames ?? []));
		reg.attr(acc, "endpoint", resource.endpoint);
	}

	// What the organisation pays for: subscriptions, connectors and keys.
	for (const sub of input.subscriptions) {
		const subVendor = normalizeVendor(sub.vendor);
		if (subVendor) {
			const vAcc = reg.touch(vendorKey(subVendor), "vendor", subVendor, subVendor);
			reg.attr(vAcc, "paid", "subscription");
			reg.attr(vAcc, "plans", sub.plan);
		}
		vendorUse(sub.vendor, { first: sub.createdAt, last: sub.createdAt, evidence: { source: "subscription", name: sub.name, count: sub.seats, unit: "seats", detail: sub.plan || undefined } });
	}
	for (const row of input.connectors) {
		const connectorVendor = normalizeVendor(vendorForConnector(row.source));
		if (connectorVendor) reg.attr(reg.touch(vendorKey(connectorVendor), "vendor", connectorVendor, connectorVendor), "paid", "connector");
		vendorUse(vendorForConnector(row.source), {
			first: row.first,
			last: row.last,
			evidence: { source: "connector", name: row.source, count: Math.round(row.amount * 100) / 100, unit: "amount", detail: row.product || undefined },
		});
	}
	for (const key of input.keys) {
		if (!key.keyId) continue;
		const vendor = vendorForConnector(key.source);
		const kKey = apiKeyKey(key.source, key.keyId);
		const acc = reg.touch(kKey, "api_key", key.name || key.keyId, vendor);
		reg.use(acc, {
			first: key.createdAt,
			last: key.lastActivity ?? key.createdAt,
			evidence: { source: "vendor_keys", name: key.source, count: 1, unit: "keys", detail: key.token || undefined },
			check: { vendor, model: "" },
			related: [vendorKey(vendor)],
		});
		reg.attr(acc, "name", key.name);
		reg.attr(acc, "product", key.product);
		const keyVendor = normalizeVendor(vendor);
		if (keyVendor) reg.attr(reg.touch(vendorKey(keyVendor), "vendor", keyVendor, keyVendor), "paid", "vendor_keys");
		const issues = input.keyIssues.get(key.keyId);
		if (issues?.length) acc.findings.keyIssues = issues;
		vendorUse(vendor, { first: key.createdAt, last: key.lastActivity, evidence: { source: "vendor_keys", name: key.source, count: 1, unit: "keys" }, related: [kKey] });
	}

	// SHIELD: Microsoft 365 Copilot — the product as one asset, and each app it
	// is used in as a related asset, from the connector's usage report and
	// audited interactions. A person known only by hash is counted, not named.
	const m365People = new Map<string, Set<string>>();
	for (const row of input.m365 ?? []) {
		const base = toolKey(M365_COPILOT_ASSET);
		const appName = m365AppAssetName(row.app);
		const appKey = toolKey(appName);
		const person = row.personKey || row.user;
		// Each person counts once per asset, however many apps they use.
		const firstTime = (key: string) => {
			const seen = m365People.get(key) ?? new Set<string>();
			const fresh = !seen.has(person);
			seen.add(person);
			m365People.set(key, seen);
			return { fresh, size: seen.size };
		};
		const recordCopilotUse = (acc: Acc, name: string, related: string[]) => {
			const { fresh, size } = firstTime(acc.key);
			reg.use(acc, {
				user: row.user || undefined,
				first: row.first,
				last: row.last,
				...(fresh ? { evidence: { source: "m365_copilot" as const, name, count: 1, unit: "people" as const } } : {}),
				check: { vendor: "microsoft", model: "" },
				related,
			});
			if (row.interactions > 0) reg.use(acc, { evidence: { source: "m365_copilot", name, count: row.interactions, unit: "interactions" } });
			acc.reportedUsers = Math.max(acc.reportedUsers, size);
		};
		const product = reg.touch(base, "tool", M365_COPILOT_ASSET, "microsoft");
		recordCopilotUse(product, M365_COPILOT_ASSET, [appKey, vendorKey("microsoft")]);
		reg.attr(product, "apps", row.app);
		recordCopilotUse(reg.touch(appKey, "tool", appName, "microsoft"), appName, [base]);
		const vendor = firstTime(vendorKey("microsoft"));
		vendorUse("microsoft", {
			user: row.user || undefined,
			first: row.first,
			last: row.last,
			...(vendor.fresh ? { evidence: { source: "m365_copilot" as const, name: M365_COPILOT_ASSET, count: 1, unit: "people" as const } } : {}),
			related: [base],
		});
	}

	// SHIELD: AI software inventory — apps, runtimes, extensions and MCP
	// servers collectors found installed or configured (installed.ts).
	const installs = addInstalled(input.installed ?? [], {
		touch: (key, type, name, vendor) => reg.touch(key, type, name, vendor),
		use: (acc, use) => reg.use(acc, use),
		attr: (acc, field, ...values) => reg.attr(acc, field, ...values),
		vendorUse,
	});

	// ---------------------------------------------------------------- finish

	// SHIELD: a vendor approved by exception in the register (as an AI
	// request's decision records it) is an approved provider for
	// the assets that use it, until the decision expires, though the
	// approved-models list does not name it. Its models are still checked
	// against the list.
	const assetPolicy = withApprovedVendors(policy, records, now);
	const assets: InventoryAsset[] = [];
	for (const acc of Array.from(reg.assets.values())) {
		const { approval, reason, outside } = deriveApproval(assetPolicy, Array.from(acc.checks.values()));
		const record = records.get(acc.key) ?? null;
		assets.push({
			key: acc.key,
			type: acc.type,
			name: acc.name,
			vendor: acc.vendor,
			active: true,
			firstSeen: acc.firstSeen,
			lastSeen: acc.lastSeen,
			usage: acc.usage,
			people: Array.from(acc.people).sort(),
			machines: Array.from(acc.machines).sort(),
			reportedUsers: acc.reportedUsers,
			evidence: Array.from(acc.evidence.values()).sort((a, b) => a.source.localeCompare(b.source) || b.count - a.count),
			approval,
			approvalReason: reason,
			outside,
			...effectiveStatus(record, approval, now),
			record,
			findings: acc.findings,
			related: Array.from(acc.related).filter((k) => reg.assets.has(k)).sort(),
			// SHIELD: inventory lifecycle — the asset's vendor is an attribute too.
			attributes: Object.fromEntries([
				...Array.from(acc.attrs.entries()).map(([field, values]) => [field, Array.from(values).sort()] as const),
				["vendor", acc.vendor ? [acc.vendor] : []] as const,
			]),
			...(installs.has(acc.key) ? { installs: installs.get(acc.key) } : {}),
			// SHIELD: AI tool or AI built in, and whether a reviewer here set it.
			...aiClassFields(acc.attrs),
			// SHIELD: NAIC AI system register — the profile in brief.
			...(profiles.get(acc.key) ? { aiSystem: profiles.get(acc.key)!.summary } : {}),
		});
	}

	// Register entries for assets not seen in the period stay in the register.
	// SHIELD: NAIC AI system register — so does an AI system or model registered
	// by hand, under the name and vendor it was given; one in production is in
	// use, so impact assessments, the EU AI Act and the controls count it.
	const unseen = Array.from(records.entries()) as [string, HumanFields | null][];
	for (const [key, profile] of Array.from(profiles.entries())) {
		if (profile.summary.registered && !records.has(key)) unseen.push([key, null]);
	}
	for (const [key, record] of unseen) {
		if (reg.assets.has(key)) continue;
		const { type, name: keyName } = describeKey(key);
		const profile = profiles.get(key);
		const registered = !!profile?.summary.registered;
		const name = (registered && profile?.name) || keyName;
		const { approval, reason } = deriveApproval(policy, []);
		const status = effectiveStatus(record, approval, now);
		assets.push({
			key,
			type,
			name,
			vendor: type === "vendor" ? name : registered ? profile?.vendor || "" : "",
			active: registered && profile?.summary.productionStatus === "production" && status.status !== "retired" && status.status !== "rejected",
			firstSeen: null,
			lastSeen: null,
			usage: zeroUsage(),
			people: [],
			machines: [],
			reportedUsers: 0,
			evidence: [],
			approval,
			approvalReason: reason,
			outside: [],
			...status,
			record,
			findings: {},
			related: [],
			...(profile ? { aiSystem: profile.summary } : {}),
		});
	}

	const statusRank: Record<string, number> = { rejected: 0, not_approved: 1, under_review: 2, not_covered: 3, exception: 4, approved: 5, retired: 6 };
	return assets.sort(
		(a, b) =>
			Number(b.active) - Number(a.active) ||
			(statusRank[a.status] ?? 9) - (statusRank[b.status] ?? 9) ||
			b.people.length - a.people.length ||
			a.type.localeCompare(b.type) ||
			a.name.localeCompare(b.name)
	);
}

/** SHIELD: an asset's AI class, where it came from, and the identifiers a reviewer may classify it by. */
function aiClassFields(attrs: Map<string, Set<string>>): Pick<InventoryAsset, "aiClass" | "aiClassSource" | "appIdentifiers"> {
	const plain = Object.fromEntries(Array.from(attrs.entries()).map(([field, values]) => [field, Array.from(values)]));
	const source = aiClassSourceOf(plain);
	const installed = plain.installed ?? [];
	const identifiers = installed.includes("app") || installed.includes("installed_app") ? (plain.identifiers ?? []).filter(Boolean).sort().slice(0, 20) : [];
	return { aiClass: aiClassOf(plain), ...(source ? { aiClassSource: source } : {}), ...(identifiers.length ? { appIdentifiers: identifiers } : {}) };
}

// ---------------------------------------------------------------- summary and filters

/** Not reviewed yet, and still in the register (a retired asset needs no review). */
export const isUnreviewed = (asset: InventoryAsset) => !asset.record?.reviewedAt && asset.status !== "retired";

export function summarise(assets: InventoryAsset[]): InventorySummary {
	const byType = Object.fromEntries(ASSET_TYPES.map((t) => [t, 0])) as Record<AssetType, number>;
	for (const a of assets) byType[a.type] += 1;
	return {
		total: assets.length,
		active: assets.filter((a) => a.active).length,
		byType,
		notApproved: assets.filter((a) => a.status === "not_approved").length,
		unreviewed: assets.filter(isUnreviewed).length,
		highRisk: assets.filter((a) => a.record?.riskRating === "high").length,
		unowned: assets.filter((a) => a.status !== "retired" && !a.record?.owner).length,
		rejectedInUse: assets.filter((a) => a.status === "rejected" && a.active).length,
		decisionsExpired: assets.filter((a) => a.decisionExpired).length,
		// SHIELD: NAIC AI system register.
		highRiskSystems: assets.filter((a) => a.status !== "retired" && a.aiSystem?.effectiveRisk === "high").length,
	};
}

export function filterAssets(assets: InventoryAsset[], filters: InventoryFilters): InventoryAsset[] {
	const owner = filters.owner?.trim().toLowerCase();
	const q = filters.q?.trim().toLowerCase();
	const vendor = filters.vendor ? normalizeVendor(filters.vendor) : "";
	return assets.filter((a) => {
		if (filters.type && a.type !== filters.type) return false;
		if (filters.status && a.status !== filters.status) return false;
		if (filters.risk === "unrated" ? !!a.record?.riskRating : filters.risk && a.record?.riskRating !== filters.risk) return false;
		if (owner) {
			const own = (a.record?.owner || "").toLowerCase();
			if (owner === "unassigned" ? !!own : !own.includes(owner)) return false;
		}
		if (vendor && a.vendor !== vendor) return false;
		if (q && !a.name.toLowerCase().includes(q) && !a.key.toLowerCase().includes(q)) return false;
		// SHIELD: AI software inventory — installed, seen in use, or installed only.
		if (!matchesPresence(a, filters.presence)) return false;
		// SHIELD: AI tools, or applications with AI built in.
		if (filters.aiClass && (a.aiClass ?? "ai_tool") !== filters.aiClass) return false;
		// SHIELD: NAIC AI system register — the risk tier reported, or untiered.
		if (filters.tier && (a.aiSystem?.effectiveRisk ?? "untiered") !== filters.tier) return false;
		// SHIELD: drill-down (C12) — the same tests the unreviewed and expired-decision tiles count with.
		if (filters.review === "unreviewed" && !isUnreviewed(a)) return false;
		if (filters.review === "expired" && !a.decisionExpired) return false;
		return true;
	});
}
