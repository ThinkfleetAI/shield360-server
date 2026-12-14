import type { SignInGap } from "./sign-in-coverage";
import type { EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import { RESPONSE_RULES_PATH } from "@/lib/platform/response-rules/links";
import { AID_ROGUE_PATH } from "@/lib/platform/rogue/shared";
import type { RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import type { RaspAttackType, RaspMode } from "@/lib/security/rasp/types";
import type { OrderEntry, RuleCompilation } from "./compile";
import type { TrafficSample } from "./traffic";
import type { CloudFirewallConnector, IngressPermission, SecurityGroupChange } from "@/lib/platform/connectors/cloud-firewall/types";
import type { SecurityRuleSet } from "./model";
import type { ReportedListener } from "@/lib/platform/edge/firewall";

// SHIELD: security rules engine — what the Rules page reads, and the rows it
// shows read-through: the blocks response rules have in force now (response
// rules stay automation; their blocks show in the same table, each with the
// rule it came from), and, only until an environment's old custom rules
// have been imported (import.ts), the WAF settings' lists and RASP's own
// custom rules. Pure and client-safe.

export const SECURITY_RULES_PATH = "/security/rules";

/**
 * SHIELD: one rules engine — the Rules hub's tabs: every rule in one table
 * (every-time and triggered), and the protection settings each layer uses by
 * default (Edge WAF, RASP, automatic responses, Defend, network and host),
 * which rules override.
 */
// SHIELD: one Security command center — the AI Defense tab ("defense": rogue scores, attack chains and automatic
// containment settings) moved to the Security command center's AI containment tab; ?tab=defense redirects there.
// SHIELD: security consolidation — one Rules screen: "detection" the detection and match rules (was /rule-engine),
// "policy" the AI usage policy (was /compliance/policies), "openshell" OpenShell sandboxes (was /compliance/openshell).
// SHIELD: threat intel in Rules — "threat_intel" the feeds of known-bad addresses, networks, domains and hashes
// (was /security/threat-intel): what Edge blocks from a feed sits beside the rules that block.
export const RULES_PAGE_TABS = ["rules", "settings", "detection", "policy", "openshell", "threat_intel"] as const;
export type RulesPageTab = (typeof RULES_PAGE_TABS)[number];
export const rulesPageTabOf = (raw: string | null | undefined): RulesPageTab => ((RULES_PAGE_TABS as readonly string[]).includes(raw ?? "") ? (raw as RulesPageTab) : "rules");
/** SHIELD: security consolidation — the tabs that were pages of their own; each keeps its own gate (page.tsx). */
export const FOLDED_RULES_TABS: readonly RulesPageTab[] = ["detection", "policy", "openshell", "threat_intel"];
export type FoldedRulesTabId = "detection" | "policy" | "openshell" | "threat_intel";
/** One tab of the Rules screen. */
export const rulesTabHref = (tab: RulesPageTab) => (tab === "rules" ? SECURITY_RULES_PATH : `${SECURITY_RULES_PATH}?tab=${tab}`);

/** SHIELD: threat intel in Rules — the Threat intel tab's parts (?section=), each an anchor on the tab. */
export const THREAT_INTEL_SECTIONS = ["matches", "feeds", "indicators"] as const;
export type ThreatIntelSection = (typeof THREAT_INTEL_SECTIONS)[number];
export const threatIntelSectionOf = (raw: string | null | undefined): ThreatIntelSection | null =>
	(THREAT_INTEL_SECTIONS as readonly string[]).includes(raw ?? "") ? (raw as ThreatIntelSection) : null;
/** A feed id as a link may carry it (?feed=); anything else is dropped. */
export const threatIntelFeedOf = (raw: string | null | undefined): string | null => (raw && /^[A-Za-z0-9_-]{1,64}$/.test(raw) ? raw : null);

/** SHIELD: threat intel in Rules — the Threat intel tab, at one of its parts, or at one feed (its row is marked). */
export function threatIntelHref(at: { section?: ThreatIntelSection; feed?: string } = {}): string {
	const q = new URLSearchParams({ tab: "threat_intel" });
	const section = at.feed ? "feeds" : at.section;
	if (section) q.set("section", section);
	if (at.feed) q.set("feed", at.feed);
	return `${SECURITY_RULES_PATH}?${q.toString()}`;
}

/** SHIELD: one rules engine — the Rules tab's trigger filter (?trigger=). */
export const TRIGGER_FILTERS = ["all", "every_time", "threshold"] as const;
export type TriggerFilter = (typeof TRIGGER_FILTERS)[number];
export const triggerFilterOf = (raw: string | null | undefined): TriggerFilter => (raw === "every_time" || raw === "threshold" ? raw : "all");

/** SHIELD: Edge firewall rules — the Rules tab's layer filter (?layer=), so a link can open every Edge firewall rule. */
export const LAYER_FILTERS = ["all", "edge", "rasp", "sdk_guard", "network", "sdk_defend", "edge_firewall"] as const;
export type LayerFilter = (typeof LAYER_FILTERS)[number];
export const layerFilterOf = (raw: string | null | undefined): LayerFilter => ((LAYER_FILTERS as readonly string[]).includes(raw ?? "") ? (raw as LayerFilter) : "all");
/** SHIELD: Edge firewall rules — every Edge firewall rule in the Rules table. */
export const EDGE_FIREWALL_RULES_HREF = `${SECURITY_RULES_PATH}?layer=edge_firewall`;
/** SHIELD: Edge firewall rules — the built-in decoy rule's row (locked, always on). */
export const DECOY_SYSTEM_RULE_ID = "system-decoy-block";

/** SHIELD: one rules engine — the Protection settings tab's sections (?section=), each an anchor on the page. */
// SHIELD: crawler handling — the Crawlers section (categories, route content, robots.txt).
// SHIELD: our networks — "networks": the organization's named networks the live map marks as ours.
// SHIELD: honeypot controls — the Honeypots section.
// SHIELD: Edge firewall rules — edge_firewall (listeners, IP sets, what instances report), moved from the Edge screen.
export const SETTINGS_SECTIONS = ["waf", "edge_firewall", "crawlers", "honeypots", "rasp", "responses", "layers", "networks"] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];
/** SHIELD: settings sub-menu — the sections grouped by layer, in menu order. */
export const SETTINGS_GROUPS: readonly { key: "edge" | "app" | "response" | "network"; sections: readonly SettingsSection[] }[] = [
	{ key: "edge", sections: ["waf", "edge_firewall", "crawlers", "honeypots"] },
	{ key: "app", sections: ["rasp"] },
	{ key: "response", sections: ["responses", "layers"] },
	{ key: "network", sections: ["networks"] },
];
export const settingsSectionOf = (raw: string | null | undefined): SettingsSection | null => ((SETTINGS_SECTIONS as readonly string[]).includes(raw ?? "") ? (raw as SettingsSection) : null);
export const settingsSectionId = (s: SettingsSection) => `settings-${s}`;
export const settingsHref = (section: SettingsSection, extra?: Record<string, string>) => {
	const q = new URLSearchParams({ tab: "settings", section, ...(extra ?? {}) });
	return `${SECURITY_RULES_PATH}?${q.toString()}`;
};

/**
 * SHIELD: one rules engine — where an address of the old Rules page now
 * leads: ?tab=responses was the Automatic responses tab, now the Rules tab
 * with the Triggered filter. SHIELD: one Security command center — ?tab=defense
 * was the AI Defense tab, now the Security command center's AI containment tab.
 * Null when nothing changes.
 */
export function rulesHubRedirect(search: string): string | null {
	const q = new URLSearchParams(search);
	if (q.get("tab") === "defense") return AID_ROGUE_PATH;
	if (q.get("tab") !== "responses") return null;
	q.delete("tab");
	q.set("trigger", "threshold");
	return `${SECURITY_RULES_PATH}?${q.toString()}`;
}

/**
 * The Rules page, for one app (all apps when empty), with a draft expression
 * rule when given one (page.tsx reads ?draftExpr= and ?draftAction=; nothing
 * is saved until a person who may manage policies saves it).
 */
export function securityRulesHref(app: string, draft?: { expression: string; action: string }): string {
	const q = new URLSearchParams();
	if (app) q.set("app", app);
	if (draft) {
		q.set("draftExpr", draft.expression);
		q.set("draftAction", draft.action);
	}
	const rest = q.toString();
	return rest ? `${SECURITY_RULES_PATH}?${rest}` : SECURITY_RULES_PATH;
}

// SHIELD: threat intel in Rules — "threat_intel": a feed Edge blocks from ("threat_feed"), shown read-only; it is managed in the Threat intel tab.
export type ReadThroughSource = "waf_settings" | "rasp_custom" | "response_rule" | "threat_intel";
export type ReadThroughKind = "access_allow" | "access_deny" | "geo" | "exclusion" | "challenge_path" | "rasp_custom" | "response_block" | "threat_feed";

/** A response rule's row: SHIELD: one rules engine — its triggered rule in the Rules table, opened (?rule=). */
export const responseRuleHref = (ruleId: string) => `${RESPONSE_RULES_PATH}&rule=${encodeURIComponent(ruleId)}`;

/** A block or challenge a response rule has in force now. */
export type ResponseBlock = { id: string; ruleId: string; ruleName: string; target: string; outcome: "blocked" | "challenged"; expiresAt: string | null };

export type ReadThroughRow = {
	key: string;
	source: ReadThroughSource;
	kind: ReadThroughKind;
	layer: "edge" | "rasp";
	name: string;
	/** What it matches, already formatted data (addresses, codes, ids, an expression). */
	match: string;
	action: string;
	enabled: boolean;
	/** A RASP custom rule id: its events are counted as custom.<id>. */
	raspRuleId?: string;
	/** The response rule a block came from (its name is `name`). */
	responseRuleId?: string;
	/** When a response rule's block ends. */
	expiresAt?: string | null;
	/** SHIELD: one rules engine — the response action a block is (undone with POST /api/response-rules/actions/<id>). */
	actionId?: string;
	/** SHIELD: threat intel in Rules — the feed a "threat_feed" row is, and the addresses and networks Edge blocks from it. */
	feedId?: string;
	entries?: number;
};

/** SHIELD: threat intel in Rules — a feed marked "enforce at Edge" that is on (threat-intel/store.ts edgeFeedSummaries). */
export type ThreatFeedBlock = { id: string; name: string; entries: number };

export const READ_THROUGH_MAX = 300;

/** The rules already in force elsewhere, as rows of the one table. */
export function readThroughRows(input: { waf: EdgeWafSettings | null; raspRules: RaspCustomRule[] | null; responseBlocks: ResponseBlock[] | null; threatFeeds?: ThreatFeedBlock[] | null }): ReadThroughRow[] {
	const rows: ReadThroughRow[] = [];
	// SHIELD: threat intel in Rules — every feed Edge blocks from comes first, so the cap never hides one (at most 25 per environment).
	for (const f of input.threatFeeds ?? []) {
		rows.push({ key: `threat_feed:${f.id}`, source: "threat_intel", kind: "threat_feed", layer: "edge", name: f.name, match: "", action: "block", enabled: true, feedId: f.id, entries: f.entries });
	}
	const { waf } = input;
	if (waf) {
		for (const a of waf.access.deny) rows.push({ key: `deny:${a}`, source: "waf_settings", kind: "access_deny", layer: "edge", name: a, match: a, action: "block", enabled: true });
		for (const a of waf.access.allow) rows.push({ key: `allow:${a}`, source: "waf_settings", kind: "access_allow", layer: "edge", name: a, match: a, action: "allow", enabled: true });
		(waf.geo.rules ?? []).forEach((g, i) => {
			const codes = [...g.countries, ...g.asns.map((n) => `AS${n}`)].join(" ");
			rows.push({ key: `geo:${i}`, source: "waf_settings", kind: "geo", layer: "edge", name: codes, match: `${g.except ? "≠ " : ""}${codes}${g.routes.length ? ` · ${g.routes.join(", ")}` : ""}`, action: g.action, enabled: true });
		});
		waf.exclusions.forEach((e, i) => {
			if (e.note?.startsWith("rules engine:")) return;
			rows.push({
				key: `exclusion:${i}`,
				source: "waf_settings",
				kind: "exclusion",
				layer: "edge",
				name: e.note || e.rules.join(", "),
				match: [e.route, e.pathPrefix, e.methods?.join(" "), e.rules.join(", ")].filter(Boolean).join(" · "),
				action: "disable",
				enabled: true,
			});
		});
		for (const [route, paths] of Object.entries(waf.bots.challengePaths)) {
			for (const p of paths) rows.push({ key: `challenge:${route}:${p}`, source: "waf_settings", kind: "challenge_path", layer: "edge", name: p, match: `${route === "*" ? "" : `${route} · `}${p}`, action: "challenge", enabled: true });
		}
	}
	for (const r of input.raspRules ?? []) {
		rows.push({ key: `rasp:${r.id}`, source: "rasp_custom", kind: "rasp_custom", layer: "rasp", name: r.name, match: `${r.apps.length ? `${r.apps.join(", ")} · ` : ""}${r.expression}`, action: r.action, enabled: r.enabled, raspRuleId: r.id });
	}
	for (const b of input.responseBlocks ?? []) {
		rows.push({
			key: `response:${b.id}`,
			source: "response_rule",
			kind: "response_block",
			layer: "edge",
			name: b.ruleName,
			match: b.target,
			action: b.outcome === "blocked" ? "block" : "challenge",
			enabled: true,
			responseRuleId: b.ruleId,
			expiresAt: b.expiresAt,
			actionId: b.id,
		});
	}
	return rows.slice(0, READ_THROUGH_MAX);
}

export type AppView = {
	name: string;
	routes: string[];
	rasp: { active: boolean; enabled: boolean; mode: "monitor" | "block"; attacks: Partial<Record<RaspAttackType, RaspMode>> } | null;
	/** The WAF mode on each of its routes; null: the instance's own edge.yaml decides. */
	edgeModes: Record<string, "monitor" | "block" | "off" | null>;
};

export type RulesView = {
	set: SecurityRuleSet;
	version: number;
	hash: string;
	updatedAt: string | null;
	people: Record<string, string>;
	/** SHIELD: Defend — the apps running it (fetched its policy in the last day); null when that could not be read. */
	defend?: { apps: string[] } | null;
	/**
	 * SHIELD: Edge firewall rules — the Edge instances a rule may be scoped to,
	 * the IP sets that exist (null: could not be read) and, per rule, the
	 * packets each instance counted (its last heartbeat).
	 */
	edgeFirewall?: { instances: { id: string; name: string }[]; ipSets: string[] | null; hits: Record<string, { instance: string; packets: number }[]> };
	compiled: RuleCompilation[];
	/** SHIELD: identity-aware access — sign-in rules active Edge instances cannot enforce, from their heartbeats. */
	signInGaps?: SignInGap[];
	order: OrderEntry[];
	readThrough: ReadThroughRow[];
	apps: AppView[];
	edge: {
		defaults: { enabled: boolean | null; mode: "monitor" | "block" | null; paranoiaLevel: number | null; inboundThreshold: number | null };
		instances: { active: number; total: number };
	};
	packs: { id: string; cve: string; title?: string; inSettings: boolean; override: boolean | null }[];
	crawlerVerify: { inSettings: boolean | null; override: boolean | null };
	raspDefaults: { mode: "monitor" | "block"; attacks: Partial<Record<RaspAttackType, RaspMode>> } | null;
	changeControl: { requireApproval: boolean; commentMode: "off" | "optional" | "required"; frozen: boolean };
	canManage: boolean;
	/** SHIELD: one rules engine — may change threshold rules (what response rules needed); every-time rules need canManage. */
	canManageThreshold?: boolean;
	canReadRasp: boolean;
	/** Parts that could not be read: shown as unavailable, never as empty. SHIELD: threat intel in Rules — "threat_intel", the feeds Edge blocks from. */
	unavailable: ("edge" | "rasp" | "traffic" | "response" | "network" | "threat_intel")[];
	/** The old custom rules could not be imported yet: they stay in force where they were, shown read-through. */
	importPending: boolean;
	/**
	 * SHIELD: network layer — the security group ingress port rules compile to
	 * (desired), and, when a cloud firewall connector is attached and its groups
	 * were read, what would change in each (plan; nothing is applied from here).
	 * Optional for views built before the network layer.
	 */
	network?: {
		attached: boolean;
		binding: CloudFirewallConnector["binding"] | null;
		desired: IngressPermission[];
		plan: SecurityGroupChange[] | null;
		/** SHIELD: Edge firewall — each active Edge instance's listeners and issues, as its last heartbeat reported them. */
		edge?: EdgeFirewallView[];
	};
};

/** SHIELD: Edge firewall — one Edge instance's firewall as it reported it. */
export type EdgeFirewallView = { instance: string; listeners: ReportedListener[]; issues: string[] };

export type HitsView = {
	window: { start: string; end: string };
	/** Per engine rule: matched at Edge, matched in RASP events, reported by the SDKs for its compiled rule. Null: that source cannot count it. */
	rules: Record<string, { edge: number | null; rasp: number | null; reported: number | null }>;
	/** Per read-through RASP custom rule id. */
	raspRules: Record<string, number>;
	unavailable: ("edge" | "rasp")[];
};

export type TestView = {
	compiled: RuleCompilation | null;
	edge: number | null;
	rasp: number | null;
	samples: TrafficSample[];
	refusal: { reason: string; address?: string } | null;
	unavailable: ("edge" | "rasp")[];
};
