// SHIELD: host agent — the host layer.
import { compileHost, type HostCompileContext, type HostNoteCode } from "./host";
import crsCatalogue from "@/lib/security/runtime-events/crs-rules.json";
import {
	MAX_EDGE_GEO_RULES,
	MAX_EDGE_WAF_CIDRS,
	MAX_EDGE_WAF_EXCLUSIONS,
	MAX_EDGE_CHALLENGE_PATHS,
	emptyEdgeWaf,
	emptyRouteSettings,
	routeWafOverride,
	type EdgeClientAction,
	type EdgeGeoRule,
	type EdgeRateLimit,
	type EdgeWafExclusion,
	type EdgeWafRouteSettings,
	type EdgeWafSettings,
} from "@/lib/platform/edge/waf-settings";
import { emptyAIApp } from "@/lib/platform/edge/ai-app-settings";
// SHIELD: virtual patching — packs come from the effective catalog (bundled + CVE protection feed).
import { getEdgeRulePacks } from "@/lib/security/patch-feed/effective";
import { compileRuleExpr, utf8Length } from "@/lib/security/rasp/rule-expr";
import { RASP_CUSTOM_RULE_LIMITS, type RaspCustomRule } from "@/lib/security/rasp/custom-rules";
import { NEVER_BLOCKS, type RaspAttackType, type RaspMode } from "@/lib/security/rasp/types";
import type { EdgeListenerCoverage } from "@/lib/platform/edge/firewall";
import { RULES_ENGINE_PREFIX, edgeFirewallSkip, type EdgeNetworkCoverage } from "@/lib/platform/edge/network-firewall";
import { engineDescription, MAX_SG_INGRESS, opensPort, type CloudFirewallProvider, type IngressPermission, type SecurityGroupState } from "@/lib/platform/connectors/cloud-firewall/types";
import { cidrsOverlap } from "./evaluate";
import { compiledIdOf, crawlerCategoriesOf, edgeFirewallIdOf, isSignInRule, isWholeFamily, layerRules, type AttackCategory, type EdgeEntry, type RuleLayer, type SecurityRule, type SecurityRuleSet, type SignInSettings } from "./model";

// SHIELD: RASP checks in the rules engine — the categories "any attack" has
// always meant. The categories added for RASP's own checks (remote command
// execution, file writes, outbound calls, decoys, virtual patches) apply only
// when a rule names them: "any attack" must never start blocking an app's
// file writes, outbound calls or shells.
const ANY_ATTACK_CATEGORIES: readonly AttackCategory[] = [
	"sql_injection",
	"nosql_injection",
	"xss",
	"command_injection",
	"code_injection",
	"template_injection",
	"path_traversal",
	"ssrf",
	"deserialization",
	"xxe",
	"prompt_injection",
];

// SHIELD: security rules engine — the compiler. One ordered rule set in,
// each layer's own existing config out:
//
//   Edge WAF   access lists (allow, deny, challenge), country and network
//              owner rules, CRS rule exclusions, browser check paths, route
//              rate limits, AI app prompt checks, rule packs and crawler
//              verification — the same fields the WAF settings write, merged
//              over them when the policy is served (serve.ts)
//   RASP       per-app attack modes and custom rules (the SDK's expression
//              language), merged into each app's signed config
//   SDK guard  the prompt guard is configured in code: never compiled, said so
//
// The compiler never widens what a rule says. A condition a layer cannot
// express (a source range on a CRS category at Edge, a country in RASP) is a
// note on the rule, and that layer does nothing for it; nothing is dropped
// silently and nothing is enforced more broadly than written. The compiler
// never changes a layer's settings either: when a rule needs one changed (an
// app's custom-rule mode raised to block, a check that is off turned to
// monitor), it says so as a setting change (RaspCompiled.settingChanges) and
// the rule waits. The person saving confirms the change and the save writes
// it (overrides.ts); nothing is raised silently when the policy is served.
//
// Raw rules (a RASP expression, an Edge entry: the old custom rules, imported)
// compile to exactly what they hold, in their one layer.
//
// First match wins within each layer. At Edge the order is Edge's own
// (cli/internal/edge/server.go ServeHTTP): access lists (deny before allow),
// crawler checks, country rules in order, decoys, browser check paths, rate
// limits, the WAF (exclusions before the rule set), AI app checks. In RASP
// the rules are custom rules in priority order, and an exception above a
// block is folded into that block's expression (`&& !(exception)`), since a
// RASP custom rule cannot stop another from blocking. When an exception must
// beat a built-in check, that check is lowered to monitor and its blocking is
// re-expressed as a custom rule below every exception.
//
// SHIELD: identity-aware access — "require sign-in" rules, rules about who is
// signed in, and the exceptions placed above a sign-in rule ("allow /health")
// compile to Edge's sign-in rules (EdgeCompiled.auth, the policy's edgeAuth
// section), in rule order: Edge's auth proxy checks them first match wins,
// after the access lists and country rules. They are Edge's alone: RASP and
// the SDKs see a request after Edge and cannot send anyone to sign in, so
// they never compile there (and an identity rule never becomes a RASP block).
// The auth proxy is licensed: with Edge instances of the community edition
// the rule says so.
//
// Pure: no database and no network. Server and tests use it.

export type NoteCode =
	| "edge_env_wide"
	| "edge_no_path"
	| "edge_no_method"
	| "edge_no_source"
	| "edge_no_monitor"
	| "edge_no_route"
	| "edge_deny_wins"
	| "edge_waf_mode"
	| "edge_waf_local"
	| "edge_waf_monitor"
	| "edge_no_category"
	| "edge_geo_replaces_local"
	| "edge_whole_route"
	| "edge_trusted_client"
	| "edge_cannot"
	| "edge_full"
	| "edge_sign_in"
	| "edge_sign_in_bypass"
	| "edge_identity_session"
	| "edge_needs_commercial"
	| "edge_provider_missing"
	| "edge_sign_in_nobody"
	| "edge_not_enforced_instances"
	| "rasp_no_sign_in"
	| "rasp_no_geo"
	| "rasp_no_our_people"
	| "rasp_no_challenge"
	| "rasp_cannot"
	| "rasp_ip_as_reported"
	| "rasp_never_blocks"
	| "rasp_broader_check"
	| "rasp_builtin_lowered"
	| "rasp_custom_mode_needed"
	| "rasp_custom_mode_monitor"
	| "rasp_check_off"
	| "rasp_expression_as_written"
	| "rasp_too_complex"
	| "rasp_too_many"
	| "rasp_exception_phase"
	| "rasp_off"
	| "rasp_not_reporting"
	| "rasp_already_monitor"
	// SHIELD: RASP checks in the rules engine.
	| "edge_decoys_in_settings"
	| "edge_rule_packs"
	| "edge_upload_scan"
	| "rasp_vp_cap"
	| "rasp_deception_cap"
	| "rasp_deception_whole_app"
	| "rasp_no_decoys"
	| "rasp_outbound_no_list"
	| "shadowed"
	| "sdk_guard_in_code"
	| "guardrail_dropped"
	// SHIELD: client type.
	| "edge_no_client_type"
	| "rasp_no_client_type"
	// SHIELD: crawler rules.
	| "edge_crawler_rules_update"
	| "edge_crawler_rules_full"
	// SHIELD: network layer.
	| "network_no_connector"
	| "network_sg_no_deny"
	| "network_implicit_deny"
	| "network_existing_opens"
	| "network_full"
	| "network_http_only"
	// SHIELD: Edge firewall — Edge enforces port rules on its TCP/UDP listeners.
	| "network_edge_enforced"
	| "network_edge_pending"
	| "network_edge_down"
	// SHIELD: Edge network firewall — Edge enforces port rules on packets (nftables).
	| "network_edge_packet_enforced"
	| "network_edge_packet_pending"
	// SHIELD: Edge firewall rules — Edge's stateful packet firewall.
	| "edge_firewall_enforced"
	| "edge_firewall_pending"
	| "edge_firewall_no_instance"
	| "edge_firewall_log_only"
	| "edge_firewall_unknown_ip_set"
	| "edge_firewall_ip_sets_unknown"
	// SHIELD: behavior learning.
	| "behavior_engine"
	// SHIELD: host agent (host.ts).
	| HostNoteCode
	// SHIELD: Defend (the app-protection API).
	| "defend_not_installed"
	| "defend_challenge_app"
	| "defend_rate_per_instance"
	| "defend_geo_needs_header"
	| "defend_content_only"
	| "defend_rasp_covers"
	| "defend_no_bot"
	| "defend_no_our_people"
	| "defend_client_type";


export type CompileNote = { code: NoteCode; detail?: string };
export type LayerStatus = "enforced" | "report_only" | "not_enforced" | "not_applicable";
export type OutputCode =
	| "edge_deny"
	| "edge_allow"
	| "edge_challenge"
	| "edge_geo"
	| "edge_exclusion"
	| "edge_challenge_path"
	| "edge_rate_limit"
	| "edge_ai_app"
	| "edge_crawler"
	// SHIELD: crawler rules — a rule in the edgeCrawlers section's rules.
	| "edge_crawler_rule"
	| "rasp_attack_mode"
	| "rasp_custom_rule"
	| "edge_sign_in"
	| "edge_sign_in_bypass"
	| "edge_identity"
	| "network_ingress"
	// SHIELD: Edge firewall.
	| "network_edge_listener"
	| "network_edge_packet"
	// SHIELD: Edge firewall rules — the instance that has the rule in force.
	| "edge_firewall_rule"
	| "defend_rule";
export type CompileOutput = { code: OutputCode; value: string };
export type LayerResult = { layer: RuleLayer; status: LayerStatus; notes: CompileNote[]; outputs: CompileOutput[] };

const result = (layer: RuleLayer): LayerResult => ({ layer, status: "not_applicable", notes: [], outputs: [] });
const note = (r: LayerResult, code: NoteCode, detail?: string) => {
	if (!r.notes.some((n) => n.code === code && n.detail === detail)) r.notes.push(detail === undefined ? { code } : { code, detail });
};
const wants = (rule: SecurityRule, layer: "edge" | "rasp") => rule.enforcedAt === "auto" || rule.enforcedAt === layer;

// ---------------------------------------------------------------- mappings

/** The RASP checks behind a category (sdk/rasp/README.md attack types). */
export const RASP_TYPES_OF: Record<AttackCategory, RaspAttackType[]> = {
	sql_injection: ["sql_injection"],
	nosql_injection: ["nosql_injection"],
	xss: ["xss"],
	command_injection: ["command_injection"],
	code_injection: ["code_injection"],
	// RASP has no template-only check: its code injection check covers templates and eval alike.
	template_injection: ["code_injection"],
	path_traversal: ["path_traversal"],
	ssrf: ["ssrf"],
	deserialization: ["deserialization"],
	xxe: ["xxe"],
	prompt_injection: [],
	// SHIELD: RASP checks in the rules engine — each its own RASP check (sdk/rasp/README.md).
	shell_spawn: ["shell_spawn"],
	file_write: ["file_write"],
	outbound: ["outbound"],
	deception: ["deception"],
	virtual_patch: ["virtual_patch"],
	// SHIELD: uploads — what the file is and what the app does with it.
	upload_backdoor: ["malicious_upload", "upload_backdoor"],
};
/** Every RASP check a rule about "any attack" covers: the original categories' only (ANY_ATTACK_CATEGORIES). */
export const ALL_RASP_TYPES: RaspAttackType[] = Array.from(new Set(ANY_ATTACK_CATEGORIES.flatMap((c) => RASP_TYPES_OF[c])));

/** The CRS categories Edge reports (crs-rules.json `category`, the events' shield360.edge.waf.attacks). */
export const CRS_CATEGORIES_OF: Record<AttackCategory, string[]> = {
	sql_injection: ["sqli"],
	nosql_injection: [],
	xss: ["xss"],
	command_injection: ["rce"],
	code_injection: ["injection-php", "injection-java"],
	template_injection: ["ssti"],
	path_traversal: ["lfi"],
	ssrf: ["ssrf", "rfi"],
	deserialization: [],
	xxe: [],
	prompt_injection: [],
	// SHIELD: RASP checks in the rules engine. Edge sees the request, never what
	// the app then does, so only one of these has an Edge half:
	//   shell_spawn    CRS `rce` (932xxx) catches shell command payloads in the
	//                  request: the request side of remote command execution.
	//                  RASP catches the app actually starting a shell.
	//   file_write     no: Edge cannot see the app write a file.
	//   outbound       no: Edge sees inbound requests only.
	//   deception      no CRS category. Edge's own decoy paths are set in the
	//                  Edge settings; a rule does not change them (a note says so).
	//   virtual_patch  no CRS category. Edge's virtual patches are its CVE rule
	//                  packs, turned on under Managed rule groups (a note says so).
	shell_spawn: ["rce"],
	file_write: [],
	outbound: [],
	deception: [],
	virtual_patch: [],
	//   upload_backdoor no CRS category. Edge inspects every multipart file part
	//                  with the SDK's scanner and follows the app's signed
	//                  malicious_upload mode and uploads policy through its
	//                  runtime protection (a note says so).
	upload_backdoor: [],
};
/** The CRS categories "any attack" covers at Edge: the original categories' only. */
const ANY_ATTACK_CRS_CATEGORIES: string[] = Array.from(new Set(ANY_ATTACK_CATEGORIES.flatMap((c) => CRS_CATEGORIES_OF[c])));

/**
 * SHIELD: RASP checks in the rules engine — the layers that can act on a
 * category, for the editor's "Works at" badges and its grouping. Prompt
 * injection is Edge's AI app checks and the SDK's prompt guard.
 */
export function categoryLayers(category: AttackCategory): RuleLayer[] {
	const layers: RuleLayer[] = [];
	if (CRS_CATEGORIES_OF[category].length || category === "prompt_injection") layers.push("edge");
	if (RASP_TYPES_OF[category].length) layers.push("rasp");
	if (category === "prompt_injection") layers.push("sdk_guard");
	return layers;
}

export const CATEGORY_GROUPS = ["both", "rasp", "edge"] as const;
export type CategoryGroup = (typeof CATEGORY_GROUPS)[number];
/** SHIELD: the editor's group for a category: Edge WAF and RASP, RASP only, or Edge only (the SDK guard is never compiled). */
export function categoryGroup(category: AttackCategory): CategoryGroup {
	const layers = categoryLayers(category);
	return layers.includes("edge") && layers.includes("rasp") ? "both" : layers.includes("rasp") ? "rasp" : "edge";
}

/** SHIELD: every RASP check a rule can name, in category order: the Layer settings list them. */
export const RULE_RASP_TYPES: RaspAttackType[] = Array.from(new Set(Object.values(RASP_TYPES_OF).flat()));

/**
 * SHIELD: the layers a rule is written for, before it is compiled (an unsaved
 * rule in the table): its threat's layers, narrowed to the one it is pinned to.
 * What each layer really does is the compiled result, never this.
 */
export function intendedLayers(rule: SecurityRule): RuleLayer[] {
	const t = rule.threat;
	if (t.kind === "rasp_expression") return ["rasp"];
	if (t.kind === "edge_entry" || isSignInRule(rule)) return ["edge"];
	// SHIELD: network layer — a port rule is the cloud firewall's alone.
	if (t.kind === "port") return ["network"];
	// SHIELD: Edge firewall rules — Edge's packet firewall alone.
	if (t.kind === "edge_firewall") return ["edge_firewall"];
	const layers: RuleLayer[] = t.kind === "attack" ? categoryLayers(t.category) : t.kind === "any_attack" || t.kind === "any_request" ? ["edge", "rasp"] : ["edge"];
	return rule.enforcedAt === "auto" ? layers : layers.filter((l) => l === rule.enforcedAt);
}

/** SHIELD: a category whose RASP checks only ever report (NEVER_BLOCKS). */
export const raspReportsOnly = (category: AttackCategory) => RASP_TYPES_OF[category].length > 0 && RASP_TYPES_OF[category].every((t) => NEVER_BLOCKS.has(t));

type CrsRule = { category?: string };
const CRS_RULES = (crsCatalogue as { rules: Record<string, CrsRule> }).rules;

/** The CRS rule ids Edge runs for these categories, in order. */
export function crsRuleIds(categories: string[]): number[] {
	return Object.entries(CRS_RULES)
		.filter(([, r]) => r.category && categories.includes(r.category))
		.map(([id]) => Number(id))
		.sort((a, b) => a - b);
}

export const isKnownCrsRule = (id: number) => Object.prototype.hasOwnProperty.call(CRS_RULES, String(id));

/** Edge exclusions hold at most this many rules each (waf-settings.ts). */
const RULES_PER_EXCLUSION = 50;

// ------------------------------------------------------------------- Edge

export type EdgeCompileContext = {
	settings: EdgeWafSettings;
	/** SHIELD: virtual patching — the environment's own approved pack ids (patch-feed/org-patches.ts), known beside the catalog's. */
	envPackIds?: string[];
	/** The Edge routes that serve each app (from Edge's own reports). */
	appRoutes: Record<string, string[]>;
	/** Addresses the organization's people used recently (our_people). */
	ourPeople: string[];
	/** SHIELD: identity-aware access — the enabled identity providers (slugs); undefined: not known (nothing is filtered). */
	providers?: string[];
	/** SHIELD: the editions the environment's active Edge instances report ("" for older Edge). */
	editions?: string[];
	/** SHIELD: per sign-in rule, how many active Edge instances on its routes cannot enforce it (sign-in-coverage.ts). */
	gapCounts?: Record<string, number>;
	/** SHIELD: crawler rules — active Edge instances that do not report crawlers.rules; undefined: not known. */
	crawlerRuleGaps?: string[];
};

/**
 * SHIELD: crawler rules — the Edge capability of an instance that reads the
 * edgeCrawlers section's rules (cli/internal/edge crawler_rules.go). Older
 * instances parse that section strictly, so they are never sent rules.
 */
export const CRAWLER_RULES_CAPABILITY = "crawlers.rules";
/** SHIELD: crawler rules — the names of active Edge instances that do not report crawlers.rules. */
export function crawlerRuleGapsOf(instances: readonly { status: string; name: string; capabilities?: unknown }[]): string[] {
	return instances.filter((i) => i.status === "active" && !(Array.isArray(i.capabilities) && i.capabilities.includes(CRAWLER_RULES_CAPABILITY))).map((i) => i.name);
}

/** Edge's own limit (crawler_rules.go maxCrawlerRules). */
export const MAX_EDGE_CRAWLER_RULES = 100;

/** SHIELD: crawler rules — one rule as Edge reads it (cli/internal/edge CrawlerRule). */
export type EdgeCrawlerRule = {
	id: string;
	action: "allow" | "monitor" | "challenge" | "block";
	categories: string[];
	names?: string[];
	routes?: string[];
	paths?: string[];
	methods?: string[];
};

/** SHIELD: identity-aware access — one of Edge's sign-in rules (cli/ee/edgeauth config.go). */
export type EdgeAuthRule = {
	id: string;
	/** Edge route names; empty: every route. */
	routes: string[];
	paths: string[];
	methods: string[];
	/** bypass only: the client ranges the exception is for (empty: anyone). */
	cidrs: string[];
	action: "bypass" | "require" | "allow" | "block";
	identity?: { providers: string[]; signedIn: boolean; users: string[]; groups: string[]; emailDomains: string[] };
	signIn?: SignInSettings;
};

export type EdgeCompiled = {
	allow: string[];
	deny: string[];
	challenge: string[];
	geo: EdgeGeoRule[];
	exclusions: EdgeWafExclusion[];
	challengePaths: Record<string, string[]>;
	routes: Record<string, { rateLimit?: EdgeRateLimit; aiApp?: { mode: "monitor" | "block"; injection: boolean } }>;
	packsOn: string[];
	packsOff: string[];
	/** SHIELD: virtual patching — pack modes from the rule set (known packs only); absent: none. */
	packModes?: Record<string, "monitor" | "block">;
	crawler: { verify: boolean | null; fakeAction: EdgeClientAction | null };
	/** Deny entries of raw Edge entries: sent as the WAF settings sent them, not filtered again on the way out. */
	rawDeny: string[];
	/** SHIELD: identity-aware access — Edge's sign-in rules, in rule order. */
	auth: EdgeAuthRule[];
	/** SHIELD: crawler rules — in rule order (sent in the edgeCrawlers section, not the WAF's); absent: none, so every other compile is what it was. */
	crawlerRules?: EdgeCrawlerRule[];
};

export const emptyEdgeCompiled = (): EdgeCompiled => ({
	allow: [],
	deny: [],
	rawDeny: [],
	challenge: [],
	geo: [],
	exclusions: [],
	challengePaths: {},
	routes: {},
	packsOn: [],
	packsOff: [],
	crawler: { verify: null, fakeAction: null },
	auth: [],
});

/** The routes a rule's apps are served on: ["*"] for every app, [] when none is known. */
function routesFor(rule: SecurityRule, ctx: EdgeCompileContext): string[] {
	if (!rule.target.apps.length) return ["*"];
	return Array.from(new Set(rule.target.apps.flatMap((a) => ctx.appRoutes[a] ?? []))).sort();
}

/** The WAF mode in force on a route, as the console sets it; null: the instance's own file decides. */
export function wafModeOn(settings: EdgeWafSettings, route: string): "monitor" | "block" | "off" | null {
	const own = route === "*" ? null : routeWafOverride(settings, route);
	const r = own ?? settings.defaults;
	if (r.enabled === false) return "off";
	return r.mode;
}

const edgeAction = (t: string): EdgeClientAction | null => (t === "block" ? "block" : t === "challenge" ? "challenge" : t === "monitor" ? "monitor" : null);
const addUnique = (list: string[], values: string[]) => {
	for (const v of values) if (!list.includes(v)) list.push(v);
};

function compileEdgeRule(rule: SecurityRule, ctx: EdgeCompileContext, out: EdgeCompiled, all: SecurityRule[]): LayerResult {
	const r = result("edge");
	const { threat, source, target, action } = rule;
	const routes = routesFor(rule, ctx);
	const envWide = !target.apps.length && !target.paths.length && !target.methods.length;
	const enforce = (outputs: CompileOutput[], reportOnly = action.type === "monitor" || action.type === "allow") => {
		r.outputs.push(...outputs);
		r.status = reportOnly ? "report_only" : "enforced";
	};
	const cannot = (code: NoteCode) => {
		note(r, code);
		r.status = "not_enforced";
		return r;
	};
	if (threat.kind === "edge_entry") return compileEdgeEntry(r, threat.entry, out);
	// SHIELD: network layer — Edge sees HTTP only: a port rule is not Edge's (not applicable, never widened).
	if (threat.kind === "port") return r;
	// SHIELD: Edge firewall rules — packets, not HTTP: the Edge firewall layer's, not the WAF's.
	if (threat.kind === "edge_firewall") return r;
	if (threat.kind === "rasp_expression") return cannot("edge_cannot");
	// SHIELD: client type — Edge classifies clients for its own context header but has no client-type rules yet.
	if (source.kind === "client_type") return cannot("edge_no_client_type");
	// SHIELD: crawler rules — checked by Edge before its crawler category actions.
	if (source.kind === "crawler") {
		if (target.apps.length && !routes.length) return cannot("edge_no_route");
		if ((out.crawlerRules?.length ?? 0) >= MAX_EDGE_CRAWLER_RULES) return cannot("edge_crawler_rules_full");
		const categories = crawlerCategoriesOf(source);
		(out.crawlerRules ??= []).push({
			id: rule.id,
			action: action.type as EdgeCrawlerRule["action"],
			categories,
			...(source.names.length ? { names: source.names } : {}),
			...(routes.includes("*") ? {} : { routes }),
			...(target.paths.length ? { paths: target.paths } : {}),
			...(target.methods.length ? { methods: target.methods } : {}),
		});
		if (ctx.crawlerRuleGaps?.length) note(r, "edge_crawler_rules_update", ctx.crawlerRuleGaps.join(", "));
		enforce([{ code: "edge_crawler_rule", value: `${action.type} ${[...categories, ...source.names].join(" ")}` }], action.type === "monitor");
		return r;
	}
	// SHIELD: behavior learning — decided by the learning engine, which acts through response actions Edge enforces.
	if (threat.kind === "abnormal_behavior") {
		note(r, "behavior_engine");
		return r;
	}
	// SHIELD: identity-aware access.
	if (isSignInRule(rule)) return compileEdgeAuth(r, rule, routes, ctx, out);
	if (action.type === "allow" && threat.kind === "any_request" && (source.kind === "any" || source.kind === "cidr") && signInBelow(rule, all, routes, ctx)) {
		// An exception above a sign-in rule: these requests are not asked to sign in (the other Edge checks still apply).
		if (target.apps.length && !routes.length) return cannot("edge_no_route");
		out.auth.push({ id: rule.id, routes: routes.includes("*") ? [] : routes, paths: target.paths, methods: target.methods, cidrs: source.kind === "cidr" ? source.cidrs : [], action: "bypass" });
		r.outputs.push({ code: "edge_sign_in_bypass", value: target.paths.length ? target.paths.join(" ") : routes.join(" ") });
		note(r, "edge_sign_in_bypass");
		editionNotes(r, ctx);
		if (r.status === "not_applicable") r.status = "enforced";
		if (source.kind === "any" || !envWide) return r;
	}
	if (target.apps.length && !routes.length && threat.kind !== "any_request") return cannot("edge_no_route");

	switch (threat.kind) {
		case "any_request": {
			if (source.kind === "cidr" || source.kind === "our_people") {
				if (!envWide) return cannot(target.paths.length ? "edge_no_path" : target.methods.length ? "edge_no_method" : "edge_env_wide");
				const cidrs = source.kind === "cidr" ? source.cidrs : ctx.ourPeople;
				if (action.type === "monitor") return cannot("edge_no_monitor");
				const list = action.type === "block" ? out.deny : action.type === "challenge" ? out.challenge : out.allow;
				const code: OutputCode = action.type === "block" ? "edge_deny" : action.type === "challenge" ? "edge_challenge" : "edge_allow";
				if (list.length + cidrs.length > MAX_EDGE_WAF_CIDRS) return cannot("edge_full");
				addUnique(list, cidrs);
				if (action.type === "allow") {
					// An allow-listed client is reported, never stopped, by every Edge check.
					note(r, "edge_trusted_client");
					// Edge checks its deny list before its allow list, whatever the order here.
					const denied = all.slice(all.indexOf(rule) + 1).filter((e) => e.enabled && e.threat.kind === "any_request" && e.action.type === "block" && e.source.kind === "cidr");
					if (cidrs.some((c) => denied.some((d) => (d.source as { cidrs: string[] }).cidrs.some((x) => cidrsOverlap(c, x))))) note(r, "edge_deny_wins");
				}
				enforce(cidrs.map((value) => ({ code, value })), false);
				return r;
			}
			if (source.kind === "geo") {
				if (target.paths.length) return cannot("edge_no_path");
				if (target.methods.length) return cannot("edge_no_method");
				if (out.geo.length >= MAX_EDGE_GEO_RULES) return cannot("edge_full");
				const geoRoutes = routes.includes("*") ? [] : routes;
				out.geo.push({ action: action.type as EdgeGeoRule["action"], countries: source.countries, asns: source.asns, except: source.except, routes: geoRoutes });
				note(r, "edge_geo_replaces_local");
				enforce([{ code: "edge_geo", value: `${action.type} ${source.except ? "except " : ""}${[...source.countries, ...source.asns.map((a) => `AS${a}`)].join(" ")}` }], action.type === "monitor");
				if (action.type === "allow") r.status = "enforced";
				return r;
			}
			// Anyone: only the browser check has a path list at Edge.
			if (action.type === "challenge" && target.paths.length) {
				if (target.methods.length) note(r, "edge_no_method");
				const outputs: CompileOutput[] = [];
				for (const route of routes) {
					const list = (out.challengePaths[route] ??= []);
					if (list.length + target.paths.length > MAX_EDGE_CHALLENGE_PATHS) return cannot("edge_full");
					addUnique(list, target.paths);
					outputs.push(...target.paths.map((p) => ({ code: "edge_challenge_path" as const, value: route === "*" ? p : `${route} ${p}` })));
				}
				enforce(outputs, false);
				return r;
			}
			return cannot(target.paths.length ? "edge_cannot" : "edge_no_source");
		}
		case "rate": {
			if (source.kind !== "any") return cannot("edge_no_source");
			if (target.paths.length) return cannot("edge_no_path");
			if (target.methods.length) return cannot("edge_no_method");
			const outputs: CompileOutput[] = [];
			for (const route of routes) {
				const slot = (out.routes[route] ??= {});
				// First match wins: a higher-priority rate on the route stays.
				if (!slot.rateLimit) slot.rateLimit = { requestsPerSecond: threat.requestsPerSecond, burst: threat.burst };
				else note(r, "shadowed");
				outputs.push({ code: "edge_rate_limit", value: `${route} ${threat.requestsPerSecond}/s` });
			}
			enforce(outputs, false);
			return r;
		}
		case "bot": {
			if (source.kind !== "any" || !envWide) return cannot(source.kind !== "any" ? "edge_no_source" : "edge_env_wide");
			if (out.crawler.fakeAction) return cannot("shadowed");
			out.crawler = { verify: true, fakeAction: edgeAction(action.type) };
			enforce([{ code: "edge_crawler", value: action.type }], action.type === "monitor");
			return r;
		}
		case "managed_rule": {
			if (source.kind !== "any") return cannot("edge_no_source");
			return exclude(r, rule, [threat.ruleId], routes, out) ?? r;
		}
		case "attack":
		case "any_attack": {
			if (threat.kind === "attack" && threat.category === "prompt_injection") {
				if (source.kind !== "any") return cannot("edge_no_source");
				if (action.type === "challenge") return cannot("edge_cannot");
				const named = routes.includes("*") ? Array.from(new Set(Object.values(ctx.appRoutes).flat())).sort() : routes;
				if (!named.length) return cannot("edge_no_route");
				if (target.paths.length || target.methods.length) note(r, "edge_whole_route");
				const outputs: CompileOutput[] = [];
				for (const route of named) {
					const slot = (out.routes[route] ??= {});
					if (slot.aiApp) {
						note(r, "shadowed");
						continue;
					}
					slot.aiApp = { mode: action.type === "block" ? "block" : "monitor", injection: action.type !== "allow" };
					outputs.push({ code: "edge_ai_app", value: `${route} ${action.type === "allow" ? "off" : action.type}` });
				}
				if (!outputs.length) return cannot("shadowed");
				enforce(outputs, action.type !== "block");
				return r;
			}
			const categories = threat.kind === "attack" ? CRS_CATEGORIES_OF[threat.category] : ANY_ATTACK_CRS_CATEGORIES;
			if (!categories.length) {
				// SHIELD: RASP checks in the rules engine — where Edge has its own feature for this, say where it is set.
				if (threat.kind === "attack" && threat.category === "deception") note(r, "edge_decoys_in_settings");
				if (threat.kind === "attack" && threat.category === "virtual_patch") note(r, "edge_rule_packs");
				if (threat.kind === "attack" && threat.category === "upload_backdoor") note(r, "edge_upload_scan");
				return cannot("edge_no_category");
			}
			if (action.type === "allow") {
				if (source.kind !== "any") {
					// The only exception Edge has by source is a trusted client, for every check: only when pinned to Edge.
					if (rule.enforcedAt === "edge" && source.kind === "cidr" && envWide) {
						if (out.allow.length + source.cidrs.length > MAX_EDGE_WAF_CIDRS) return cannot("edge_full");
						addUnique(out.allow, source.cidrs);
						note(r, "edge_trusted_client");
						enforce(source.cidrs.map((value) => ({ code: "edge_allow" as const, value })), false);
						return r;
					}
					return cannot("edge_no_source");
				}
				return exclude(r, rule, crsRuleIds(categories), routes, out) ?? r;
			}
			if (action.type === "challenge") return cannot("edge_cannot");
			// Block or monitor: Edge's rule set scores every category together; its mode decides.
			if (source.kind !== "any") return cannot("edge_no_source");
			note(r, "edge_waf_mode");
			const modes = routes.map((route) => wafModeOn(ctx.settings, route));
			if (modes.some((m) => m === null)) note(r, "edge_waf_local");
			if (action.type === "block" && modes.some((m) => m === "monitor")) note(r, "edge_waf_monitor");
			r.status = action.type === "monitor" ? "report_only" : modes.every((m) => m === "block") ? "enforced" : modes.some((m) => m === "block") ? "enforced" : "report_only";
			if (modes.every((m) => m === "off")) r.status = "not_enforced";
			return r;
		}
	}
}

// ------------------------------------------- identity-aware access (Edge)

/** The routes two rules are on overlap ("*": every route). */
const routesOverlap = (a: string[], b: string[]) => a.includes("*") || b.includes("*") || a.some((x) => b.includes(x));

/** Whether an enabled sign-in rule below this one covers any of its routes. */
function signInBelow(rule: SecurityRule, all: SecurityRule[], routes: string[], ctx: EdgeCompileContext): boolean {
	return all.slice(all.indexOf(rule) + 1).some((x) => x.enabled && wants(x, "edge") && x.action.type === "require_sign_in" && routesOverlap(routes, routesFor(x, ctx)));
}

/** The community edition has no auth proxy: a covered route is refused there. */
function editionNotes(r: LayerResult, ctx: EdgeCompileContext, ruleId?: string) {
	const gaps = ruleId ? (ctx.gapCounts?.[ruleId] ?? 0) : 0;
	if (gaps) {
		// Measured from the instances' heartbeats: stronger than the edition guess below.
		note(r, "edge_not_enforced_instances", String(gaps));
		return;
	}
	const editions = ctx.editions ?? [];
	if (!editions.length || editions.every((e) => e === "commercial")) return;
	note(r, "edge_needs_commercial");
	if (editions.every((e) => e !== "commercial")) r.status = "not_enforced";
}

function compileEdgeAuth(r: LayerResult, rule: SecurityRule, routes: string[], ctx: EdgeCompileContext, out: EdgeCompiled): LayerResult {
	if (rule.target.apps.length && !routes.length) {
		note(r, "edge_no_route");
		r.status = "not_enforced";
		return r;
	}
	const known = (ids: string[]) => (ctx.providers ? ids.filter((id) => ctx.providers?.includes(id)) : ids);
	const base = { id: rule.id, routes: routes.includes("*") ? [] : routes, paths: rule.target.paths, methods: rule.target.methods, cidrs: [] as string[] };
	const where = rule.target.paths.length ? rule.target.paths.join(" ") : routes.join(" ");
	if (rule.action.type === "require_sign_in" && rule.action.signIn) {
		const s = rule.action.signIn;
		const providers = known(s.providers);
		const missing = s.providers.filter((p) => !providers.includes(p));
		if (missing.length) note(r, "edge_provider_missing", missing.join(", "));
		// With no provider left the rule still goes out: Edge refuses everyone it covers rather than open the app.
		out.auth.push({ ...base, action: "require", signIn: { ...s, providers } });
		r.outputs.push({ code: "edge_sign_in", value: `${where}: ${s.providers.join(", ")}` });
		note(r, "edge_sign_in");
		r.status = providers.length ? "enforced" : "not_enforced";
		editionNotes(r, ctx, rule.id);
		return r;
	}
	if (rule.source.kind !== "identity") return r;
	const src = rule.source;
	const providers = known(src.providers);
	if (src.providers.length && !providers.length) {
		// Every provider it names is gone: it matches nobody.
		note(r, "edge_provider_missing", src.providers.join(", "));
		note(r, "edge_sign_in_nobody");
		r.status = "not_enforced";
		return r;
	}
	out.auth.push({ ...base, action: rule.action.type === "block" ? "block" : "allow", identity: { providers, signedIn: src.signedIn, users: src.users, groups: src.groups, emailDomains: src.emailDomains } });
	r.outputs.push({ code: "edge_identity", value: `${rule.action.type} ${where}` });
	note(r, "edge_identity_session");
	r.status = "enforced";
	editionNotes(r, ctx, rule.id);
	return r;
}

/** A raw Edge entry: the list as it is, joined to what the other rules compiled. */
function compileEdgeEntry(r: LayerResult, e: EdgeEntry, out: EdgeCompiled): LayerResult {
	const summary = (code: OutputCode, n: number) => ({ code, value: String(n) });
	switch (e.type) {
		case "access":
			addUnique(e.list === "deny" ? out.rawDeny : out.allow, e.cidrs);
			r.outputs.push(summary(e.list === "deny" ? "edge_deny" : "edge_allow", e.cidrs.length));
			r.status = "enforced";
			if (e.list === "allow") note(r, "edge_trusted_client");
			return r;
		case "geo": {
			const room = MAX_EDGE_GEO_RULES - out.geo.length;
			if (room < e.rules.length) {
				note(r, "edge_full");
				r.status = "not_enforced";
				return r;
			}
			out.geo.push(...e.rules);
			r.outputs.push(summary("edge_geo", e.rules.length));
			r.status = e.rules.every((g) => g.action === "monitor") ? "report_only" : "enforced";
			return r;
		}
		case "exclusions":
			if (out.exclusions.length + e.exclusions.length > MAX_EDGE_WAF_EXCLUSIONS) {
				note(r, "edge_full");
				r.status = "not_enforced";
				return r;
			}
			out.exclusions.push(...e.exclusions);
			r.outputs.push(summary("edge_exclusion", e.exclusions.length));
			r.status = "enforced";
			return r;
		case "challenge_paths": {
			let n = 0;
			for (const [route, paths] of Object.entries(e.paths)) {
				addUnique((out.challengePaths[route] ??= []), paths);
				n += paths.length;
			}
			r.outputs.push(summary("edge_challenge_path", n));
			r.status = "enforced";
			return r;
		}
	}
}

/** CRS rules taken out for the rule's routes, paths and methods. */
function exclude(r: LayerResult, rule: SecurityRule, ids: number[], routes: string[], out: EdgeCompiled): LayerResult | null {
	if (!ids.length) {
		note(r, "edge_no_category");
		r.status = "not_enforced";
		return r;
	}
	const paths = rule.target.paths.length ? rule.target.paths : [undefined];
	const chunks: number[][] = [];
	for (let i = 0; i < ids.length; i += RULES_PER_EXCLUSION) chunks.push(ids.slice(i, i + RULES_PER_EXCLUSION));
	const needed = routes.length * paths.length * chunks.length;
	if (out.exclusions.length + needed > MAX_EDGE_WAF_EXCLUSIONS) {
		note(r, "edge_full");
		r.status = "not_enforced";
		return r;
	}
	for (const route of routes) {
		for (const path of paths) {
			for (const rules of chunks) {
				out.exclusions.push({ route, rules, ...(path ? { pathPrefix: path } : {}), ...(rule.target.methods.length ? { methods: rule.target.methods } : {}), note: `rules engine: ${rule.id}` });
			}
			r.outputs.push({ code: "edge_exclusion", value: `${route}${path ? ` ${path}` : ""}: ${ids.length === 1 ? ids[0] : `${ids.length} rules`}` });
		}
	}
	// A rule taken out is not checked: an exception is enforced.
	r.status = "enforced";
	return null;
}

/** The Edge side of a rule set: what to merge over the WAF settings, and what each rule became. */
export function compileEdge(input: SecurityRuleSet, ctx: EdgeCompileContext): { edge: EdgeCompiled; results: Record<string, LayerResult> } {
	// SHIELD: one rules engine — threshold rules are the threshold evaluator's, never a layer's.
	const set = layerRules(input);
	const out = emptyEdgeCompiled();
	const results: Record<string, LayerResult> = {};
	for (const rule of set.rules) {
		results[rule.id] = rule.enabled && wants(rule, "edge") ? compileEdgeRule(rule, ctx, out, set.rules) : result("edge");
	}
	const known = new Set([...getEdgeRulePacks().map((p) => p.id), ...(ctx.envPackIds ?? [])]);
	for (const [id, on] of Object.entries(set.groups.packs)) {
		if (!known.has(id)) continue;
		(on ? out.packsOn : out.packsOff).push(id);
	}
	// SHIELD: virtual patching — pack modes, for known packs only.
	for (const [id, mode] of Object.entries(set.groups.packModes ?? {})) {
		if (known.has(id)) out.packModes = { ...out.packModes, [id]: mode };
	}
	if (set.groups.crawlerVerify !== null && out.crawler.verify === null) out.crawler.verify = set.groups.crawlerVerify;
	return { edge: out, results };
}

/**
 * SHIELD: crawler rules — the rule set's crawler rules as Edge reads them, in
 * rule order, exactly as the page compiles them (enabled, not pinned to RASP,
 * routes from the apps' routes).
 */
export function edgeCrawlerRulesOf(set: SecurityRuleSet, appRoutes: Record<string, string[]>): EdgeCrawlerRule[] {
	if (!set.rules.some((r) => r.source.kind === "crawler")) return [];
	return compileEdge(set, { settings: emptyEdgeWaf(), appRoutes, ourPeople: [] }).edge.crawlerRules ?? [];
}

/**
 * The WAF settings with the compiled rules merged over them, as Edge is sent
 * them. Rules come first where order matters (country rules); lists are
 * joined. A route a rule changes gets the defaults it had copied in first:
 * a route with any value of its own replaces the defaults whole at Edge.
 * `refuse` drops an address from the deny and challenge lists (the
 * guardrails, checked again on the way out).
 */
export function applyEdge(settings: EdgeWafSettings, c: EdgeCompiled, refuse: (address: string) => boolean = () => false): EdgeWafSettings {
	const access = settings.access as EdgeWafSettings["access"] & { challenge?: string[] };
	const deny = Array.from(new Set([...access.deny, ...c.deny.filter((a) => !refuse(a)), ...c.rawDeny])).slice(0, MAX_EDGE_WAF_CIDRS);
	const allow = Array.from(new Set([...access.allow, ...c.allow])).slice(0, MAX_EDGE_WAF_CIDRS);
	const challenge = Array.from(new Set([...(access.challenge ?? []), ...c.challenge.filter((a) => !refuse(a))])).filter((a) => !deny.includes(a));
	const routes: Record<string, EdgeWafRouteSettings> = { ...settings.routes };
	let defaults = settings.defaults;
	for (const [route, change] of Object.entries(c.routes)) {
		if (route === "*") {
			if (change.rateLimit) defaults = { ...defaults, rateLimit: change.rateLimit };
			continue;
		}
		const own = routeWafOverride(settings, route);
		const base: EdgeWafRouteSettings = own ? { ...own } : { ...emptyRouteSettings(), ...settings.defaults, aiApp: null };
		if (change.rateLimit) base.rateLimit = change.rateLimit;
		if (change.aiApp) base.aiApp = { ...(base.aiApp ?? emptyAIApp()), enabled: true, mode: change.aiApp.mode, injection: change.aiApp.injection };
		routes[route] = base;
	}
	// A named route that copied the defaults must carry a new default rate too.
	if (defaults !== settings.defaults && c.routes["*"]?.rateLimit) {
		for (const [route, r] of Object.entries(routes)) if (c.routes[route] && !c.routes[route].rateLimit && !routeWafOverride(settings, route)) routes[route] = { ...r, rateLimit: c.routes["*"].rateLimit ?? r.rateLimit };
	}
	const challengePaths = { ...settings.bots.challengePaths };
	for (const [route, paths] of Object.entries(c.challengePaths)) challengePaths[route] = Array.from(new Set([...(challengePaths[route] ?? []), ...paths])).slice(0, MAX_EDGE_CHALLENGE_PATHS);
	const geoRules = c.geo.length ? [...c.geo, ...(settings.geo.rules ?? [])].slice(0, MAX_EDGE_GEO_RULES) : settings.geo.rules;
	const packs = Array.from(new Set([...settings.rulePacks, ...c.packsOn])).filter((p) => !c.packsOff.includes(p));
	return {
		...settings,
		defaults,
		routes,
		exclusions: [...settings.exclusions, ...c.exclusions].slice(0, MAX_EDGE_WAF_EXCLUSIONS),
		rulePacks: packs,
		// SHIELD: virtual patching — the modes of packs that are on.
		...(c.packModes && packs.some((p) => c.packModes?.[p]) ? { packModes: Object.fromEntries(packs.filter((p) => c.packModes?.[p]).map((p) => [p, c.packModes![p]])) } : {}),
		access: { ...access, allow, deny, ...(challenge.length ? { challenge } : {}) } as EdgeWafSettings["access"],
		bots: {
			verify: c.crawler.verify ?? settings.bots.verify,
			fakeAction: c.crawler.fakeAction ?? settings.bots.fakeAction,
			challengePaths,
		},
		geo: { ...settings.geo, rules: geoRules },
	};
}

// ------------------------------------------------------------------- RASP

/** One app's RASP settings as it gets them now (the environment defaults applied). */
export type RaspAppContext = {
	app: string;
	mode: "monitor" | "block";
	attacks: Partial<Record<RaspAttackType, RaspMode>>;
	enabled: boolean;
	killSwitch: boolean;
	/** The app reported RASP events or saved settings recently: the layer is in place. */
	active: boolean;
	/** SHIELD: the app has an outbound allow-list (the outbound check runs only with one); undefined: not known. */
	outboundAllowList?: boolean;
	/** SHIELD: the app has decoy paths, its own or the environment's (deception runs only with some); undefined: not known. */
	decoys?: boolean;
};

/**
 * A setting of the app a rule needs changed before it can do what it says.
 * Never applied by the compiler: the save asks the person and writes it.
 */
export type SettingChange = { attack: RaspAttackType; from: RaspMode; to: RaspMode; ruleIds: string[] };

export type RaspCompiled = {
	attacks: Partial<Record<RaspAttackType, RaspMode>>;
	customRules: RaspCustomRule[];
	settingChanges: SettingChange[];
};

/** Compiled custom rule ids: events report them as custom.<id>. */
export const COMPILED_RULE_PREFIX = "s360-";
export const compiledRuleId = (ruleId: string) => `${COMPILED_RULE_PREFIX}${ruleId}`;
export const defaultRuleId = (attack: RaspAttackType) => `${COMPILED_RULE_PREFIX}default-${attack}`;

const q = (s: string) => JSON.stringify(s);
const pathExpr = (p: string) => (p === "/" ? null : `(request.path == ${q(p)} || request.path.startsWith(${q(`${p}/`)}))`);
const or = (xs: string[]) => (xs.length === 1 ? xs[0] : `(${xs.join(" || ")})`);
const and = (xs: (string | null)[]) => {
	const parts = xs.filter((x): x is string => !!x);
	return parts.length ? parts.join(" && ") : null;
};

/** The source and target of a rule as an expression, or null when it has none (it matches everything). */
function conditionExpr(rule: SecurityRule): string | null {
	const parts: string[] = [];
	if (rule.source.kind === "cidr") {
		const cidrs = rule.source.cidrs.filter((c) => !isWholeFamily(c));
		const families = rule.source.cidrs.filter(isWholeFamily);
		const items = [...cidrs.map((c) => `request.ip.inCidr(${q(c.includes("/") ? c : `${c}/${c.includes(":") ? 128 : 32}`)})`), ...families.map((c) => `request.ip.inCidr(${q(c)})`)];
		parts.push(or(items));
	}
	if (rule.target.paths.length) {
		const ps = rule.target.paths.map(pathExpr).filter((x): x is string => !!x);
		if (ps.length) parts.push(or(ps));
	}
	if (rule.target.methods.length) parts.push(`request.method in [${rule.target.methods.map(q).join(", ")}]`);
	return and(parts);
}

type Types = RaspAttackType[] | "request";

function typesOf(rule: SecurityRule): Types | null {
	switch (rule.threat.kind) {
		case "any_request":
			return "request";
		case "any_attack":
			return ALL_RASP_TYPES;
		case "attack":
			return RASP_TYPES_OF[rule.threat.category].length ? RASP_TYPES_OF[rule.threat.category] : null;
		default:
			return null;
	}
}

const typeExpr = (types: Types): string | null => {
	if (types === "request") return null;
	if (types.length === ALL_RASP_TYPES.length) return `attack.type in [${types.map(q).join(", ")}]`;
	return types.length === 1 ? `attack.type == ${q(types[0])}` : `attack.type in [${types.map(q).join(", ")}]`;
};

const overlaps = (a: Types, b: Types) => a === "request" || b === "request" || a.some((t) => b.includes(t));

type Exception = { rule: SecurityRule; types: Types; expr: string | null };

function exceptionExpr(e: Exception): string {
	const body = and([typeExpr(e.types), conditionExpr(e.rule)]);
	return body ? `!(${body})` : "false";
}

/** Whether an expression is one every SDK accepts (same grammar and limits). */
const compiles = (expr: string) => compileRuleExpr(expr).ok;

/**
 * One app's RASP side of a rule set: the attack modes and custom rules to
 * merge over its settings, and what each rule became there.
 */
export function compileRaspForApp(input: SecurityRuleSet, ctx: RaspAppContext): { rasp: RaspCompiled; results: Record<string, LayerResult> } {
	// SHIELD: one rules engine — threshold rules are the threshold evaluator's, never a layer's.
	const set = layerRules(input);
	const results: Record<string, LayerResult> = {};
	const explicit: Partial<Record<RaspAttackType, RaspMode>> = {};
	const lowered = new Set<RaspAttackType>();
	const exceptions: Exception[] = [];
	const custom: RaspCustomRule[] = [];
	const blockingCustom: string[] = [];
	const findingRules = new Map<RaspAttackType, string[]>();
	const owners = new Map<string, string>();
	const settingMode = (t: RaspAttackType): RaspMode => ctx.attacks[t] ?? ctx.mode;
	// Custom rules block only when the app's custom-rule mode is block; the compiler never raises it.
	const customBlocks = settingMode("custom_rule") === "block";
	const needsCustomBlock: string[] = [];

	for (const rule of set.rules) {
		const r = result("rasp");
		results[rule.id] = r;
		if (!rule.enabled || !wants(rule, "rasp")) continue;
		if (rule.target.apps.length && !rule.target.apps.includes(ctx.app)) continue;
		// SHIELD: identity-aware access — Edge's alone; never a RASP rule (it would block without knowing who is signed in).
		if (isSignInRule(rule)) {
			if (rule.enforcedAt === "rasp") {
				note(r, "rasp_no_sign_in");
				r.status = "not_enforced";
			}
			continue;
		}
		if (rule.threat.kind === "rasp_expression") {
			// As written: the SDK's own expression, its own action, under the app's custom-rule mode as before.
			const id = compiledIdOf(rule) as string;
			const action = rule.action.type === "block" ? "block" : rule.action.type === "alert" ? "alert" : "monitor";
			custom.push({ id, name: rule.name.slice(0, RASP_CUSTOM_RULE_LIMITS.name), expression: rule.threat.expression, action, enabled: true, apps: [] });
			owners.set(id, rule.id);
			if (exceptions.length) note(r, "rasp_expression_as_written");
			r.outputs.push({ code: "rasp_custom_rule", value: id });
			if (settingMode("custom_rule") === "off") {
				// Sent as before; the SDK runs no custom rule while the mode is off.
				note(r, "rasp_check_off", "custom_rule");
				r.status = "not_enforced";
				continue;
			}
			if (action === "block" && !customBlocks) note(r, "rasp_custom_mode_monitor");
			r.status = action === "block" && customBlocks ? "enforced" : "report_only";
			continue;
		}
		const types = typesOf(rule);
		if (!types) {
			if (rule.enforcedAt === "rasp") {
				note(r, "rasp_cannot");
				r.status = "not_enforced";
			}
			continue;
		}
		const cannot = (code: NoteCode) => {
			note(r, code);
			r.status = "not_enforced";
		};
		// SHIELD: client type — RASP sees inputs at sinks, not who the client is.
		if (rule.source.kind === "client_type") {
			cannot("rasp_no_client_type");
			continue;
		}
		if (rule.source.kind === "geo") {
			cannot("rasp_no_geo");
			continue;
		}
		if (rule.source.kind === "our_people") {
			cannot("rasp_no_our_people");
			continue;
		}
		if (rule.action.type === "challenge") {
			cannot("rasp_no_challenge");
			continue;
		}
		if (rule.source.kind === "cidr") note(r, "rasp_ip_as_reported");
		if (rule.threat.kind === "attack" && rule.threat.category === "template_injection") note(r, "rasp_broader_check");
		const cond = conditionExpr(rule);
		// SHIELD: deception is decided before the app runs, from the check's mode alone: no conditions, no folded exceptions.
		if (types !== "request" && types.includes("deception") && (cond !== null || (rule.action.type !== "allow" && exceptions.some((e) => overlaps(e.types, types))))) {
			cannot("rasp_deception_whole_app");
			continue;
		}
		// Shadowed: an earlier rule already decided every check this one is about, for every request.
		if (types !== "request" && types.every((t) => explicit[t] !== undefined)) {
			cannot("shadowed");
			continue;
		}
		const action = rule.action.type;

		if (action === "allow") {
			if (cond === null && types !== "request") {
				const outputs: CompileOutput[] = [];
				for (const t of types) {
					if (explicit[t] !== undefined) continue;
					explicit[t] = "monitor";
					outputs.push({ code: "rasp_attack_mode", value: `${t} monitor` });
				}
				r.outputs.push(...outputs);
				r.status = "enforced";
			} else {
				exceptions.push({ rule, types, expr: cond });
				// A built-in check that blocks would act before the exception: lowered, its block re-expressed below.
				for (const t of types === "request" ? ALL_RASP_TYPES : types) {
					if (explicit[t] === undefined) lowered.add(t);
				}
				r.status = "enforced";
			}
			continue;
		}

		// Block or monitor.
		const before = exceptions.filter((e) => overlaps(e.types, types));
		if (types === "request" && before.some((e) => e.types !== "request")) note(r, "rasp_exception_phase");
		const folding = types === "request" ? before.filter((e) => e.types === "request") : before;
		if (cond === null && !folding.length && types !== "request") {
			const outputs: CompileOutput[] = [];
			for (const t of types) {
				if (explicit[t] !== undefined) continue;
				const mode: RaspMode = action === "block" && NEVER_BLOCKS.has(t) ? "monitor" : action === "block" ? "block" : "monitor";
				if (action === "block" && NEVER_BLOCKS.has(t)) note(r, "rasp_never_blocks");
				explicit[t] = mode;
				outputs.push({ code: "rasp_attack_mode", value: `${t} ${mode}` });
			}
			r.outputs.push(...outputs);
			r.status = action === "block" && outputs.some((o) => o.value.endsWith("block")) ? "enforced" : "report_only";
			continue;
		}
		const expr = and([types === "request" ? null : typeExpr(types.filter((t) => explicit[t] === undefined)), cond, ...folding.map(exceptionExpr)]);
		if (!expr) {
			cannot("rasp_cannot");
			continue;
		}
		if (!compiles(expr)) {
			cannot("rasp_too_complex");
			continue;
		}
		const id = compiledRuleId(rule.id);
		custom.push({ id, name: rule.name.slice(0, RASP_CUSTOM_RULE_LIMITS.name), expression: expr, action: action === "block" ? "block" : "monitor", enabled: true, apps: [] });
		owners.set(id, rule.id);
		if (action === "block") blockingCustom.push(rule.id);
		if (types !== "request") for (const t of types) findingRules.set(t, [...(findingRules.get(t) ?? []), rule.id]);
		if (folding.length && types !== "request") {
			for (const t of types) if (explicit[t] === undefined) lowered.add(t);
		}
		r.outputs.push({ code: "rasp_custom_rule", value: id });
		r.status = action === "block" ? "enforced" : "report_only";
	}

	// The settings' own blocks, below every rule, for the checks lowered so an exception could win.
	const attacks: Partial<Record<RaspAttackType, RaspMode>> = { ...explicit };
	for (const t of Array.from(lowered)) {
		if (explicit[t] !== undefined) continue;
		// The check only reports already: nothing to re-express.
		if (settingMode(t) !== "block" || NEVER_BLOCKS.has(t)) continue;
		const folding = exceptions.filter((e) => e.types === "request" || e.types.includes(t));
		if (!customBlocks) {
			// The re-expressed block would only report: keep the built-in block until the mode is raised.
			for (const e of folding) {
				note(results[e.rule.id], "rasp_custom_mode_needed", t);
				results[e.rule.id].status = "not_enforced";
				if (!needsCustomBlock.includes(e.rule.id)) needsCustomBlock.push(e.rule.id);
			}
			continue;
		}
		const expr = and([typeExpr([t]), ...folding.map(exceptionExpr)]) as string;
		if (!compiles(expr)) {
			// Keep the built-in block: an exception that cannot be expressed never weakens it.
			for (const e of folding) {
				note(results[e.rule.id], "rasp_too_complex");
				results[e.rule.id].status = "not_enforced";
			}
			continue;
		}
		attacks[t] = "monitor";
		custom.push({ id: defaultRuleId(t), name: `Settings: block ${t}`, expression: expr, action: "block", enabled: true, apps: [] });
		for (const e of folding) {
			note(results[e.rule.id], "rasp_builtin_lowered", t);
			results[e.rule.id].outputs.push({ code: "rasp_custom_rule", value: defaultRuleId(t) });
		}
	}
	// A finding rule runs only on findings of a check that is not off: turning the check on is a setting change.
	const settingChanges: SettingChange[] = [];
	for (const [t, ids] of Array.from(findingRules.entries())) {
		if (attacks[t] !== undefined || settingMode(t) !== "off") continue;
		settingChanges.push({ attack: t, from: "off", to: "monitor", ruleIds: ids });
		for (const id of ids) {
			note(results[id], "rasp_check_off", t);
			const types = typesOf(set.rules.find((x) => x.id === id) as SecurityRule);
			if (Array.isArray(types) && types.every((x) => attacks[x] === undefined && settingMode(x) === "off")) results[id].status = "not_enforced";
		}
	}
	// Folded exceptions show where they went.
	for (const e of exceptions) {
		const r = results[e.rule.id];
		if (!r.outputs.length) {
			const into = custom.filter((c) => c.expression.includes(exceptionExpr(e))).map((c) => c.id);
			if (into.length) r.outputs.push(...into.map((value) => ({ code: "rasp_custom_rule" as const, value: `${value} (exception)` })));
			else if (!r.notes.some((n) => n.code === "rasp_already_monitor" || n.code === "rasp_too_complex")) note(r, "rasp_already_monitor");
		}
	}
	// Custom rules block only when the app's custom-rule mode is block: until it is, these rules report.
	if (!customBlocks) {
		for (const id of blockingCustom) {
			if (!results[id]) continue;
			note(results[id], "rasp_custom_mode_needed");
			if (results[id].status === "enforced") results[id].status = "report_only";
			if (!needsCustomBlock.includes(id)) needsCustomBlock.push(id);
		}
	}
	if (needsCustomBlock.length) settingChanges.unshift({ attack: "custom_rule", from: settingMode("custom_rule"), to: "block", ruleIds: needsCustomBlock });
	// The SDKs keep 64 rules and 64 KiB; the engine's rules come first.
	let bytes = 2;
	const kept: RaspCustomRule[] = [];
	for (const c of custom) {
		bytes += utf8Length(JSON.stringify(c)) + 1;
		if (kept.length >= RASP_CUSTOM_RULE_LIMITS.rules || bytes > RASP_CUSTOM_RULE_LIMITS.totalBytes) {
			const owner = owners.get(c.id);
			if (owner && results[owner]) {
				note(results[owner], "rasp_too_many");
				results[owner].status = "not_enforced";
			}
			continue;
		}
		kept.push(c);
	}
	// SHIELD: RASP checks in the rules engine — what a check needs besides its mode.
	for (const rule of set.rules) {
		const r = results[rule.id];
		if (rule.threat.kind !== "attack" || (r.status !== "enforced" && r.status !== "report_only")) continue;
		const c = rule.threat.category;
		if (c === "virtual_patch" && rule.action.type === "block") note(r, "rasp_vp_cap");
		if (c === "deception" && rule.action.type === "block") note(r, "rasp_deception_cap");
		if (c === "deception" && ctx.decoys === false) note(r, "rasp_no_decoys");
		if (c === "outbound" && ctx.outboundAllowList === false) {
			note(r, "rasp_outbound_no_list");
			r.status = "not_enforced";
		}
	}
	// The layer itself.
	for (const r of Object.values(results)) {
		if (r.status === "not_applicable") continue;
		if (!ctx.enabled || ctx.killSwitch) {
			note(r, "rasp_off");
			r.status = "not_enforced";
		} else if (!ctx.active) note(r, "rasp_not_reporting");
	}
	return { rasp: { attacks, customRules: kept, settingChanges }, results };
}

/**
 * An app's settings and custom rules with its compiled rules merged in: the
 * engine's attack modes over the app's, its custom rules ahead of the
 * environment's own, within the SDKs' limits.
 */
export function applyRasp<S extends { attacks: Partial<Record<RaspAttackType, RaspMode>> }>(settings: S, own: RaspCustomRule[], c: RaspCompiled): { settings: S; customRules: RaspCustomRule[] } {
	if (!c.customRules.length && !Object.keys(c.attacks).length) return { settings, customRules: own };
	const ids = new Set(c.customRules.map((r) => r.id));
	const rules = [...c.customRules, ...own.filter((r) => !ids.has(r.id))];
	let bytes = 2;
	const kept: RaspCustomRule[] = [];
	for (const r of rules) {
		bytes += utf8Length(JSON.stringify(r)) + 1;
		if (kept.length >= RASP_CUSTOM_RULE_LIMITS.rules || bytes > RASP_CUSTOM_RULE_LIMITS.totalBytes) break;
		kept.push(r);
	}
	return { settings: { ...settings, attacks: { ...settings.attacks, ...c.attacks } }, customRules: kept };
}

// ---------------------------------------------------------- SHIELD: network

/**
 * SHIELD: network layer — port rules as the ingress permissions a security
 * group should hold. A security group only allows: what it does not let in
 * stays out. So, first match wins:
 *
 *   allow from ranges or anywhere   one ingress permission per range
 *   block from anywhere             no permission for that port: kept out
 *                                   (an allow above it still lets its
 *                                   ranges in; an allow below is shadowed)
 *   block from some ranges only     a group cannot deny some sources while
 *                                   letting others in: that needs network
 *                                   ACLs, not supported yet, and said so
 *
 * A permission someone wrote outside Shield360 that opens the same port
 * still lets traffic in: when the groups are known, the block says so.
 * Without a connector nothing is enforced, and every port rule says so; the
 * permissions are still computed, for the dry run.
 */
export type NetworkCompileContext = {
	connector: { provider: CloudFirewallProvider } | null;
	/** The chosen groups as the connector read them; null: not known. */
	groups: SecurityGroupState[] | null;
	/**
	 * SHIELD: Edge firewall — the listeners active Edge instances report (lib/platform/edge/firewall.ts).
	 * A port rule is enforced by Edge only where a listening listener on its port says it applied the rule.
	 */
	edge?: EdgeListenerCoverage[];
	/** SHIELD: Edge network firewall — what active instances' packet firewalls have in force (lib/platform/edge/network-firewall.ts). */
	edgeNetwork?: EdgeNetworkCoverage[];
	/** SHIELD: Edge firewall rules — the IP sets that exist (Protection settings → Edge firewall); null or absent: not known. */
	ipSets?: string[] | null;
};

export const noNetwork = (): NetworkCompileContext => ({ connector: null, groups: null });

const portsOverlap = (a: { protocol: string; fromPort: number; toPort: number }, b: { protocol: string; fromPort: number; toPort: number }) => a.protocol === b.protocol && a.fromPort <= b.toPort && a.toPort >= b.fromPort;
const asCidr = (c: string) => (c.includes("/") ? c : `${c}/${c.includes(":") ? 128 : 32}`);

export function compileNetwork(input: SecurityRuleSet, ctx: NetworkCompileContext): { ingress: IngressPermission[]; results: Record<string, LayerResult> } {
	// SHIELD: one rules engine — threshold rules are the threshold evaluator's, never a layer's.
	const set = layerRules(input);
	const results: Record<string, LayerResult> = {};
	const ingress: IngressPermission[] = [];
	const closed: { protocol: string; fromPort: number; toPort: number }[] = [];
	for (const rule of set.rules) {
		const r = result("network");
		results[rule.id] = r;
		const t = rule.threat;
		if (!rule.enabled || t.kind !== "port") continue;
		const cannot = (code: NoteCode, detail?: string) => {
			note(r, code, detail);
			r.status = "not_enforced";
		};
		if (rule.action.type === "allow") {
			if (closed.some((c) => portsOverlap(c, t))) {
				cannot("shadowed");
				continue;
			}
			const cidrs = rule.source.kind === "cidr" ? rule.source.cidrs.map(asCidr) : ["0.0.0.0/0", "::/0"];
			if (ingress.length + cidrs.length > MAX_SG_INGRESS) {
				cannot("network_full");
				continue;
			}
			for (const cidr of cidrs) {
				ingress.push({ protocol: t.protocol, fromPort: t.fromPort, toPort: t.toPort, cidr, description: engineDescription(rule.id) });
				r.outputs.push({ code: "network_ingress", value: `${t.protocol} ${t.fromPort === t.toPort ? t.fromPort : `${t.fromPort}-${t.toPort}`} ${cidr}` });
			}
			r.status = "enforced";
		} else if (rule.action.type === "block") {
			if (rule.source.kind !== "any") {
				cannot("network_sg_no_deny");
				continue;
			}
			closed.push(t);
			r.status = "enforced";
			if (!ctx.groups) note(r, "network_implicit_deny");
			else {
				const open = ctx.groups.filter((g) => g.ingress.some((p) => opensPort(p, t.protocol, t.fromPort, t.toPort))).map((g) => g.id);
				if (open.length) cannot("network_existing_opens", open.join(", "));
			}
		}
	}
	// SHIELD: Edge firewall — Edge applies port rules first match wins per listener port, and can keep out some sources while letting others in.
	const byEdge = new Set<string>();
	for (const rule of set.rules) {
		const t = rule.threat;
		if (!rule.enabled || t.kind !== "port" || !ctx.edge?.length) continue;
		const r = results[rule.id];
		const covering = ctx.edge.filter((l) => l.protocol === t.protocol && l.port >= t.fromPort && l.port <= t.toPort);
		if (!covering.length) continue;
		const enforcing = covering.filter((l) => l.listening && l.networkRules.includes(rule.id));
		for (const l of enforcing) r.outputs.push({ code: "network_edge_listener", value: `${l.listener}:${l.port} (${l.instance})` });
		const down = covering.filter((l) => !l.listening);
		if (down.length) note(r, "network_edge_down", down.map((l) => `${l.listener}:${l.port} (${l.instance})`).join(", "));
		const pending = covering.filter((l) => l.listening && !l.networkRules.includes(rule.id));
		if (pending.length) note(r, "network_edge_pending", pending.map((l) => `${l.listener}:${l.port} (${l.instance})`).join(", "));
		if (enforcing.length && !r.notes.some((n) => n.code === "shadowed")) {
			note(r, "network_edge_enforced", enforcing.map((l) => `${l.listener}:${l.port}`).join(", "));
			byEdge.add(rule.id);
		}
	}
	// SHIELD: Edge network firewall — every port and protocol, on packets; in force where an enforcing instance reports the rule's id.
	for (const rule of set.rules) {
		const t = rule.threat;
		if (!rule.enabled || t.kind !== "port" || !ctx.edgeNetwork?.length) continue;
		const r = results[rule.id];
		const id = `${RULES_ENGINE_PREFIX}${rule.id}`;
		const enforcing = ctx.edgeNetwork.filter((c) => c.enforcing && c.ruleIds.includes(id));
		const pending = ctx.edgeNetwork.filter((c) => !c.enforcing || !c.ruleIds.includes(id));
		for (const c of enforcing) r.outputs.push({ code: "network_edge_packet", value: c.instance });
		if (pending.length) note(r, "network_edge_packet_pending", pending.map((c) => c.instance).join(", "));
		if (enforcing.length && !r.notes.some((n) => n.code === "shadowed")) {
			note(r, "network_edge_packet_enforced", enforcing.map((c) => c.instance).join(", "));
			byEdge.add(rule.id);
		}
	}
	for (const [id, r] of Object.entries(results)) {
		if (r.status === "not_applicable") continue;
		if (byEdge.has(id)) {
			r.status = "enforced";
			continue;
		}
		if (!ctx.connector) {
			note(r, "network_no_connector");
			r.status = "not_enforced";
		}
	}
	return { ingress, results };
}

// ---------------------------------------------- SHIELD: Edge firewall rules

/**
 * SHIELD: Edge firewall rules — what each Edge firewall rule does on the
 * environment's Edge instances. A rule is enforced where an instance that
 * runs the packet firewall (trial or confirmed) reports its id in force; a
 * rule scoped to some instances counts only those. A log (monitor) rule goes
 * only to instances that report network_firewall.log (an older Edge decides
 * allow or deny on the first match and has no log rule): the others are named
 * in a note. A rule naming an IP set that does not exist is left out (Edge
 * would refuse the whole section for it). Both say so.
 */
export function compileEdgeFirewall(input: SecurityRuleSet, ctx: NetworkCompileContext): Record<string, LayerResult> {
	const set = layerRules(input);
	const results: Record<string, LayerResult> = {};
	const ipSets = ctx.ipSets ? new Set(ctx.ipSets) : null;
	for (const rule of set.rules) {
		const r = result("edge_firewall");
		results[rule.id] = r;
		const t = rule.threat;
		if (t.kind !== "edge_firewall" || !rule.enabled) continue;
		const cannot = (code: NoteCode, detail?: string) => {
			note(r, code, detail);
			r.status = "not_enforced";
		};
		// SHIELD: Edge firewall log rules — sent where the instance reads them (checked per instance below).
		const skip = edgeFirewallSkip(rule, undefined, ipSets ?? new Set(t.ipSets), true);
		if (skip === "log_only") {
			cannot("edge_firewall_log_only");
			continue;
		}
		if (skip === "unknown_ip_set") {
			cannot("edge_firewall_unknown_ip_set", t.ipSets.filter((g) => !ipSets?.has(g)).join(", "));
			continue;
		}
		if (t.ipSets.length && !ipSets) note(r, "edge_firewall_ip_sets_unknown");
		const id = edgeFirewallIdOf(rule) as string;
		let scoped = (ctx.edgeNetwork ?? []).filter((c) => !t.instances.length || (c.id !== undefined && t.instances.includes(c.id)));
		if (!scoped.length) {
			cannot("edge_firewall_no_instance");
			continue;
		}
		const log = rule.action.type === "monitor";
		if (log) {
			// Only instances that read log rules get it; the rest are named.
			const older = scoped.filter((c) => !c.log);
			if (older.length) note(r, "edge_firewall_log_only", older.map((c) => c.instance).join(", "));
			scoped = scoped.filter((c) => c.log);
			if (!scoped.length) {
				r.status = "not_enforced";
				continue;
			}
		}
		const enforcing = scoped.filter((c) => c.enforcing && c.ruleIds.includes(id));
		const pending = scoped.filter((c) => !c.enforcing || !c.ruleIds.includes(id));
		for (const c of enforcing) r.outputs.push({ code: "edge_firewall_rule", value: c.instance });
		if (pending.length) note(r, "edge_firewall_pending", pending.map((c) => c.instance).join(", "));
		if (enforcing.length) {
			note(r, "edge_firewall_enforced", enforcing.map((c) => c.instance).join(", "));
			// A log rule counts and reports: it never decides.
			r.status = log ? "report_only" : "enforced";
		} else r.status = "not_enforced";
	}
	return results;
}

// ----------------------------------------------------------- whole set

export type AppLayerResult = LayerResult & { app: string };
// SHIELD: host agent — the host layer, when the page read it.
// SHIELD: Edge firewall rules — edgeFirewall, Edge's packet firewall (absent on views built before it).
export type RuleCompilation = { id: string; edge: LayerResult; rasp: AppLayerResult[]; sdkGuard: LayerResult; network: LayerResult; host?: LayerResult; defend?: LayerResult; edgeFirewall?: LayerResult };

/** Every rule's result in every layer, for the page: Edge once, RASP per app, the network once. */
export function compileAll(input: SecurityRuleSet, edgeCtx: EdgeCompileContext, apps: RaspAppContext[], networkCtx: NetworkCompileContext = noNetwork(), hostCtx?: HostCompileContext | null, defendCtx: DefendCompileContext = { ourPeople: edgeCtx.ourPeople, installedApps: [] }): { edge: EdgeCompiled; rules: RuleCompilation[]; network: IngressPermission[] } {
	// SHIELD: one rules engine — threshold rules get a result in every layer: not applicable.
	const set = layerRules(input);
	const edge = compileEdge(set, edgeCtx);
	// SHIELD: host agent.
	const host = hostCtx === undefined ? null : compileHost(set, hostCtx);
	const network = compileNetwork(set, networkCtx);
	const edgeFirewall = compileEdgeFirewall(set, networkCtx);
	const defend = compileDefend(set, defendCtx);
	const rasp = apps.map((a) => ({ app: a.app, ...compileRaspForApp(set, a) }));
	return {
		edge: edge.edge,
		rules: set.rules.map((rule) => {
			const sdkGuard = result("sdk_guard");
			if (rule.enabled && rule.threat.kind === "attack" && rule.threat.category === "prompt_injection") {
				note(sdkGuard, "sdk_guard_in_code");
				sdkGuard.status = "not_enforced";
			}
			return {
				id: rule.id,
				edge: edge.results[rule.id],
				rasp: rasp.map((x) => ({ app: x.app, ...x.results[rule.id] })).filter((x) => x.status !== "not_applicable" || x.notes.length),
				sdkGuard,
				network: network.results[rule.id],
				...(host ? { host: host[rule.id] } : {}),
				defend: defend.results[rule.id],
				// SHIELD: Edge firewall rules — only on Edge firewall rules, so every other rule compiles to exactly what it did.
				...(rule.threat.kind === "edge_firewall" ? { edgeFirewall: edgeFirewall[rule.id] } : {}),
			};
		}),
		network: network.ingress,
	};
}

/**
 * Where each enabled rule sits in each layer's evaluation order: Edge's
 * phases (server.go), then RASP's custom rules in priority order.
 */
export const EDGE_PHASES = ["access_deny", "access_allow", "access_challenge", "crawler", "geo", "sign_in", "challenge_path", "rate_limit", "waf_exclusion", "waf", "ai_app"] as const;
export type EdgePhase = (typeof EDGE_PHASES)[number];

export function edgePhaseOf(rule: SecurityRule, r: LayerResult | undefined): EdgePhase | null {
	if (!r || (r.status !== "enforced" && r.status !== "report_only")) return null;
	const code = r.outputs[0]?.code;
	switch (code) {
		case "edge_deny":
			return "access_deny";
		case "edge_allow":
			return "access_allow";
		case "edge_challenge":
			return "access_challenge";
		case "edge_crawler":
		case "edge_crawler_rule":
			return "crawler";
		case "edge_geo":
			return "geo";
		case "edge_challenge_path":
			return "challenge_path";
		case "edge_rate_limit":
			return "rate_limit";
		case "edge_exclusion":
			return "waf_exclusion";
		case "edge_ai_app":
			return "ai_app";
		case "edge_sign_in":
		case "edge_sign_in_bypass":
		case "edge_identity":
			return "sign_in";
		default:
			return rule.threat.kind === "attack" || rule.threat.kind === "any_attack" ? "waf" : null;
	}
}

export type OrderEntry = { ruleId: string; layer: "edge" | "rasp"; phase: string; position: number };

/** The evaluated order: Edge's rules by phase then priority, RASP's by priority. */
export function evaluatedOrder(input: SecurityRuleSet, compiled: RuleCompilation[]): OrderEntry[] {
	// SHIELD: one rules engine — threshold rules have no place in a layer's order.
	const set = layerRules(input);
	const by = new Map(compiled.map((c) => [c.id, c]));
	const edge = set.rules
		.map((rule, priority) => ({ rule, priority, phase: edgePhaseOf(rule, by.get(rule.id)?.edge) }))
		.filter((x): x is { rule: SecurityRule; priority: number; phase: EdgePhase } => x.phase !== null)
		.sort((a, b) => EDGE_PHASES.indexOf(a.phase) - EDGE_PHASES.indexOf(b.phase) || a.priority - b.priority);
	const rasp = set.rules.filter((rule) => by.get(rule.id)?.rasp.some((x) => x.status === "enforced" || x.status === "report_only"));
	return [
		...edge.map((x, i) => ({ ruleId: x.rule.id, layer: "edge" as const, phase: x.phase, position: i + 1 })),
		...rasp.map((rule, i) => ({ ruleId: rule.id, layer: "rasp" as const, phase: "custom_rule", position: i + 1 })),
	];
}

// ------------------------------------------------------------ Defend

// SHIELD: Defend — the app-protection API (sdk/typescript/src/defend,
// shield360/defend in Python). The SDK decides in the app from a signed
// policy (/api/defend/policy), first match wins, in rule order. What it can
// enforce, per rule:
//
//   any request   by address range, country / network owner (only when the
//                 app passes them from a proxy it trusts), path prefix and
//                 method: block, challenge (the app answers it), allow, monitor
//   rate          per client address and rule, per instance (shared across
//                 instances only with sharedRateLimits, /api/defend/decide);
//                 paths and methods are kept, unlike Edge
//   prompt inj.   only on the text the app passes to defend() (content)
//
// It cannot see the other attack categories in a request: RASP checks them
// where the input reaches a sink, so those rules are "not used" here with a
// note (never "not enforced": a layer that was never meant to run a rule must
// not turn an enforced row into a partial one). Sign-in rules, managed rules,
// raw RASP expressions and Edge lists stay with their own layer.

export type DefendCompileContext = {
	/** Addresses the organization's people used recently (our_people). */
	ourPeople: string[];
	/** Apps that fetched the Defend policy recently (DefendApp rows). */
	installedApps: string[];
};

/** One rule as the signed policy carries it (sdk/typescript/src/defend/types.ts DefendRule), with the apps it applies to. */
export type DefendCompiledRule = {
	id: string;
	action: "block" | "challenge" | "allow" | "monitor";
	cidrs?: string[];
	countries?: string[];
	asns?: number[];
	except?: boolean;
	paths?: string[];
	methods?: string[];
	attacks?: string[];
	/** SHIELD: client type — the client types the rule is about. */
	clientTypes?: string[];
	rate?: { rps: number; burst: number };
	/** Empty: every app. Not sent to the SDK. */
	apps: string[];
};

const DEFEND_ACTIONS = ["block", "challenge", "allow", "monitor"] as const;

function compileDefendRule(rule: SecurityRule, ctx: DefendCompileContext): { r: LayerResult; out: DefendCompiledRule | null } {
	const r = result("sdk_defend");
	const none = { r, out: null };
	const { threat, source, target, action } = rule;
	if (!rule.enabled || rule.enforcedAt !== "auto") return none;
	// SHIELD: Edge firewall rules — packets at Edge, never an app's request.
	if (threat.kind === "rasp_expression" || threat.kind === "edge_entry" || threat.kind === "managed_rule" || threat.kind === "edge_firewall" || isSignInRule(rule)) return none;
	if (!(DEFEND_ACTIONS as readonly string[]).includes(action.type)) return none;
	// Only the sources Defend knows; any other (identity, and kinds added later) is never read as "anyone".
	if (source.kind !== "any" && source.kind !== "cidr" && source.kind !== "geo" && source.kind !== "our_people" && source.kind !== "client_type") return none;
	const out: DefendCompiledRule = { id: rule.id, action: action.type as DefendCompiledRule["action"], apps: target.apps };
	if (threat.kind === "bot") {
		note(r, "defend_no_bot");
		return none;
	}
	if (threat.kind === "any_attack" || (threat.kind === "attack" && threat.category !== "prompt_injection")) {
		note(r, "defend_rasp_covers");
		return none;
	}
	if (threat.kind === "attack") {
		out.attacks = ["prompt_injection"];
		note(r, "defend_content_only");
	}
	if (threat.kind === "rate") {
		out.rate = { rps: threat.requestsPerSecond, burst: threat.burst };
		note(r, "defend_rate_per_instance");
	}
	if (source.kind === "cidr") out.cidrs = source.cidrs;
	// SHIELD: client type — Defend classifies the client (its signals and reasons in the SDK) and matches the types.
	if (source.kind === "client_type") {
		out.clientTypes = source.clientTypes;
		note(r, "defend_client_type");
	}
	if (source.kind === "our_people") {
		if (!ctx.ourPeople.length) {
			// No address known yet: an empty list would mean "anyone", so nothing is sent.
			note(r, "defend_no_our_people");
			r.status = "not_enforced";
			return { r, out: null };
		}
		out.cidrs = ctx.ourPeople.slice(0, RULE_LIMITS_CIDRS);
	}
	if (source.kind === "geo") {
		if (source.countries.length) out.countries = source.countries;
		if (source.asns.length) out.asns = source.asns;
		if (source.except) out.except = true;
		note(r, "defend_geo_needs_header");
	}
	if (target.paths.length) out.paths = target.paths;
	if (target.methods.length) out.methods = target.methods;
	if (action.type === "challenge") note(r, "defend_challenge_app");
	r.outputs.push({ code: "defend_rule", value: `${action.type} ${rule.id}` });
	r.status = action.type === "monitor" ? "report_only" : "enforced";
	const installed = target.apps.length ? target.apps.some((a) => ctx.installedApps.includes(a)) : ctx.installedApps.length > 0;
	if (!installed) note(r, "defend_not_installed");
	return { r, out };
}

const RULE_LIMITS_CIDRS = 50;

/** The Defend side of a rule set: the ordered rules for the signed policy, and what each rule became. */
export function compileDefend(input: SecurityRuleSet, ctx: DefendCompileContext): { rules: DefendCompiledRule[]; results: Record<string, LayerResult> } {
	// SHIELD: one rules engine — threshold rules are the threshold evaluator's, never a layer's.
	const set = layerRules(input);
	const rules: DefendCompiledRule[] = [];
	const results: Record<string, LayerResult> = {};
	for (const rule of set.rules) {
		const { r, out } = compileDefendRule(rule, ctx);
		results[rule.id] = r;
		if (out) rules.push(out);
	}
	return { rules, results };
}

/** The rules one app's policy carries: those for every app and those naming it, without the apps field. */
export function defendRulesFor(rules: DefendCompiledRule[], app: string): Omit<DefendCompiledRule, "apps">[] {
	return rules.filter((r) => !r.apps.length || r.apps.includes(app)).map(({ apps: _apps, ...rest }) => rest);
}
