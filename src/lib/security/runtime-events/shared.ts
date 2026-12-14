// SHIELD: runtime events — the web application firewall in Shield360 Edge
// (OWASP Coraza with the Core Rule Set) and Tetragon (eBPF runtime security)
// as Detections sources.
//
//   waf       shield360.edge.event span events whose shield360.edge.rule is
//             waf.matched (monitored: forwarded), waf.blocked (answered 403)
//             or waf.failed (could not inspect), on the Edge request span,
//             so each one leads to the request's trace.
//   tetragon  log records with log.source=tetragon that a TracingPolicy
//             matched (process_kprobe, _tracepoint, _lsm, _uprobe); process
//             starts (process_exec) are inventory, not detections.
//
// Only what the producers already reduce events to is read: rule ids, attack
// categories, decisions, the route name, the binary, policy, hook, file and
// workload. Never a request value, a URL or a command line: Edge never sends
// the matched data, and Tetragon's arguments stay in Logs, masked.
//
// Pure and client-safe: query text and parameters, parsing and row shapes.
// Every value a caller supplies is a bound parameter or from a fixed list.

import { LOGS_PATH } from "@/lib/platform/logs/links";

export const RUNTIME_EVENT_SOURCES = ["waf", "tetragon"] as const;
export type RuntimeEventSource = (typeof RUNTIME_EVENT_SOURCES)[number];
export const isRuntimeEventSource = (v: unknown): v is RuntimeEventSource => typeof v === "string" && (RUNTIME_EVENT_SOURCES as readonly string[]).includes(v);

export const WAF_DECISIONS = ["blocked", "monitored", "failed"] as const;
export type WafDecision = (typeof WAF_DECISIONS)[number];
/** The Edge rule each decision is raised under. */
export const WAF_RULE_OF: Record<WafDecision, string> = { blocked: "waf.blocked", monitored: "waf.matched", failed: "waf.failed" };

// SHIELD: every Shield360 Edge event, not only the WAF's (cli/internal/edge:
// shield360.edge.rule), grouped for the report.
export const EDGE_CATEGORIES = ["waf", "decoy", "ratelimit", "access", "reputation", "openapi", "inspection", "budget", "ai_app", "bots", "geo", "agent_keys", "sign_in", "ai_agents", "ids", "dns", "netfw"] as const;
export type EdgeCategory = (typeof EDGE_CATEGORIES)[number];
export const EDGE_RULES_OF: Record<EdgeCategory, string[]> = {
	waf: ["waf.matched", "waf.blocked", "waf.failed", "waf.response_matched"],
	// SHIELD: dynamic honeypots — crumb and decoy hits, and requests a hit blocked (cli/internal/edge/honeypots.go).
	decoy: ["deception.hit", "deception.suspicious", "honeypot.hit", "honeypot.blocked"],
	ratelimit: ["ratelimit.exceeded"],
	// SHIELD: response rules — access.challenge: the console sent the client to the browser check.
	access: ["access.denied", "access.feed", "access.challenge"],
	reputation: ["reputation.escalated", "reputation.flagged"],
	openapi: ["openapi.violation"],
	// SHIELD: request body inspection — a body too large, or in an encoding Edge cannot decode, on a route (inspect_body.go).
	inspection: ["inspect.failed", "inspect.oversize", "inspect.encoding", "inspect.multipart"],
	budget: ["budget.exceeded"],
	ai_app: ["ai_app.injection", "ai_app.sensitive_data", "ai_app.too_long", "ai_app.failed"],
	// SHIELD: crawler verification and the browser check (cli/internal/edge/bots.go, challenge.go).
	bots: ["bot.fake", "challenge.issued", "challenge.required", "challenge.failed", "challenge.passed"],
	// SHIELD: country and network owner rules (cli/internal/edge/geo.go).
	geo: ["geo.rule"],
	// SHIELD: agent model keys (cli/internal/edge/agent_keys.go).
	agent_keys: ["agent_key.refused"],
	// SHIELD: identity-aware access — sign-in at Edge (cli/ee/edgeauth): who signed in, who was refused and why.
	sign_in: ["auth.signed_in", "auth.denied", "auth.failed", "auth.required", "auth.provider_unavailable", "auth.unavailable", "auth.fail_open", "auth.signed_out"],
	// SHIELD: AI attack agents (cli/internal/edge/agents.go): a client marked, refused, or that followed the LLM tripwire.
	ai_agents: ["agent.suspected", "agent.blocked", "agent.tripwire"],
	// SHIELD: network events — intrusion detection (cli/internal/edge/ids.go), the DNS filter (dnsfilter.go) and the network firewall (netfirewall.go).
	ids: ["ids.alert", "ids.flow"],
	dns: ["dns.block", "dns.query"],
	netfw: ["netfw.flow", "netfw.log"],
};
/** SHIELD: sampled traffic records (for the flow view), not findings: listed only when their family is picked. */
export const EDGE_FLOW_RULES: readonly string[] = ["ids.flow", "dns.query", "netfw.flow"];
export const EDGE_RULES = Object.values(EDGE_RULES_OF)
	.flat()
	.filter((r) => !EDGE_FLOW_RULES.includes(r));
export function edgeCategoryOf(rule: string): EdgeCategory {
	return (EDGE_CATEGORIES.find((c) => EDGE_RULES_OF[c].includes(rule)) ?? "waf") as EdgeCategory;
}
export const EDGE_CLIENT_KINDS = ["browser", "bot", "scanner", "tool", "unknown"] as const;

export const TETRAGON_POLICY_EVENTS = ["process_kprobe", "process_tracepoint", "process_lsm", "process_uprobe"] as const;

export const EDGE_EVENT_NAME = "shield360.edge.event";

export type RuntimeWindow = { start: Date; end: Date };
/** Detections read cheap windows: at most 30 days. */
export const RUNTIME_MAX_WINDOW_MS = 30 * 86_400_000;
export const RUNTIME_DEFAULT_LIMIT = 100;
export const RUNTIME_MAX_LIMIT = 500;
/** About this many buckets in the counts over time. */
const SERIES_BUCKETS = 48;
const STEPS = [60, 300, 900, 1800, 3600, 3 * 3600, 6 * 3600, 12 * 3600, 86_400];

export type WafFilters = {
	decision?: WafDecision;
	attack?: string;
	route?: string;
	app?: string;
	/**
	 * SHIELD: app identity — one app's events, whatever names it went by: the
	 * events carrying one of `names` or served on one of `routes`
	 * (lib/security/app-aliases.ts). Set by the route from `app`, never by the request.
	 */
	appAliases?: { names: string[]; routes: string[] };
	/** SHIELD: the report's filters. */
	category?: EdgeCategory;
	host?: string;
	client?: string;
	rule?: string;
	path?: string;
	/** SHIELD: one Edge instance (service.instance.id, or its host). */
	instance?: string;
	/** SHIELD: security drill-down — client kinds as Edge classified them (browser, bot, scanner, tool, unknown), comma-separated. */
	kind?: string;
	/** SHIELD: security drill-down — one country (ISO 3166 alpha-2) the request came from. */
	country?: string;
	/** SHIELD: network events — a DNS name or the TLS server name / HTTP host an IDS record saw. */
	name?: string;
	/** SHIELD: network events — one inside address (the IDS record's inside side, or the machine that asked the DNS filter). */
	inside?: string;
	/** SHIELD: security drill-down — one rule of the rules engine (?srule=<id>); the route turns it into ruleSql. */
	securityRule?: string;
	/** SHIELD: security drill-down — that rule's Edge condition (rules/traffic.ts edgeCondition), built server-side from the stored rule. */
	ruleSql?: { sql: string; params: Record<string, unknown> };
};
export type TetragonFilters = { policy?: string; action?: string; namespace?: string; pod?: string; binary?: string; node?: string };
export type RuntimeFilters = WafFilters & TetragonFilters;

export type WafEventRow = {
	time: string;
	traceId: string;
	spanId: string;
	service: string;
	decision: WafDecision;
	route: string;
	app: string;
	requestId: string;
	method: string;
	serverAddress: string;
	statusCode: number;
	/** The rule set rules that matched (ids, as Edge reports them). */
	ruleIds: string[];
	/** Their attack categories: sqli, xss, rce, lfi, ... */
	attacks: string[];
	mode: string;
	/** The rule that interrupted the request, when one did. */
	blockingRule: string;
	host: string;
	namespace: string;
	pod: string;
	// SHIELD: report context (Edge 1.0.3 and later; empty before).
	/** The Edge rule: waf.matched, deception.hit, ratelimit.exceeded, ... */
	rule: string;
	category: EdgeCategory;
	/** The request path's first segment (/api, /login), never the rest. */
	path: string;
	/** The anomaly score, the threshold it was held to and the paranoia level. */
	score: number;
	threshold: number;
	paranoia: number;
	/** The inputs that matched, by name only: ARGS:id, REQUEST_HEADERS:user-agent. */
	targets: string[];
	/** The client's network (/24, /48), its full address only when the organization opted in, and its kind. */
	clientNetwork: string;
	clientIp: string;
	clientKind: string;
	allowlisted: boolean;
	feed: string;
	rateLimitRule: string;
	decoy: string;
	/** SHIELD: AI attack agents — why the client is one (fingerprint, oast, behavior, tripwire), the signals that counted and what Edge did. */
	agentReason: string;
	agentSignals: string[];
	agentAction: string;
	openapiReason: string;
	openapiParameter: string;
	openapiOperation: string;
	/** SHIELD: network events — intrusion detection: the Suricata rule (sid), its message, category and severity (1 high .. 3 low). */
	idsSid: string;
	idsSignature: string;
	idsCategory: string;
	idsSeverity: number;
	/** inbound, outbound or internal (IDS), in or out (network firewall). */
	direction: string;
	/** The organization's own side: the IDS record's inside address or the machine that asked the DNS filter. */
	insideAddress: string;
	insidePort: number;
	outsidePort: number;
	/** tcp, udp ... or the application protocol (tls, http, dns) when the record names one. */
	protocol: string;
	/** The outside name an IDS record saw: the TLS server name, the HTTP host or the DNS question. */
	peerName: string;
	/** The DNS filter: the name, its type, the block list that matched, whether the question or a CNAME did, and the transport. */
	dnsName: string;
	dnsType: string;
	dnsList: string;
	dnsVia: string;
	dnsTransport: string;
	/** The network firewall's log rule that matched (netfw.log). */
	netfwRule: string;
};

export type TetragonEventRow = {
	time: string;
	event: string;
	policy: string;
	hook: string;
	/** The policy's action: Post (reported), Sigkill, Override, ... */
	action: string;
	binary: string;
	parentBinary: string;
	pid: string;
	uid: string;
	filePath: string;
	namespace: string;
	pod: string;
	container: string;
	image: string;
	workload: string;
	node: string;
};

export type RuntimeBucket = { at: string; key: string; count: number };
export type RuntimeSummary = {
	total: number;
	/** WAF: by decision. Tetragon: by action. */
	byKey: { key: string; count: number }[];
	/** WAF: attack categories. Tetragon: policies. */
	top: { value: string; count: number }[];
};

export type RuntimeCount = { value: string; count: number };
/** SHIELD: the Edge report: what was caught, where, by whom, and what block mode would have stopped. */
export type EdgeInsights = {
	byCategory: RuntimeCount[];
	rules: RuntimeCount[];
	routes: { route: string; app: string; count: number; blocked: number; monitored: number }[];
	clients: { network: string; kind: string; count: number; blocked: number; rules: number; last: string }[];
	hosts: RuntimeCount[];
	paths: RuntimeCount[];
	clientKinds: RuntimeCount[];
	/** WAF matches let through in monitor mode: what block mode would have answered 403. */
	wouldBlock: number;
	distinctClients: number;
	distinctApps: number;
};

export type RuntimeEventsAnswer =
	| { source: "waf"; rows: WafEventRow[]; series: RuntimeBucket[]; summary: RuntimeSummary; stepSeconds: number; insights?: EdgeInsights; /** SHIELD: the summary panels were asked for and could not be read; the events still were. */ insightsFailed?: boolean }
	| { source: "tetragon"; rows: TetragonEventRow[]; series: RuntimeBucket[]; summary: RuntimeSummary; stepSeconds: number };

const TEXT = /^[^\u0000-\u001f'"\\]{1,200}$/;
const TOKEN = /^[A-Za-z0-9_.-]{1,64}$/;
const text = (v: string | null): string | undefined => (v !== null && TEXT.test(v.trim()) ? v.trim() : undefined);
const token = (v: string | null): string | undefined => (v !== null && TOKEN.test(v.trim()) ? v.trim() : undefined);

/** The window from `start`/`end` (ISO): the last 24 hours by default, at most 30 days. null when malformed. */
export function parseRuntimeWindow(params: URLSearchParams, now = new Date()): RuntimeWindow | null {
	const asDate = (v: string | null) => {
		if (!v) return null;
		const d = new Date(v);
		return Number.isNaN(d.getTime()) ? undefined : d;
	};
	const end = asDate(params.get("end"));
	const start = asDate(params.get("start"));
	if (end === undefined || start === undefined) return null;
	const e = end ?? now;
	const s = start ?? new Date(e.getTime() - 86_400_000);
	if (s >= e || e.getTime() - s.getTime() > RUNTIME_MAX_WINDOW_MS) return null;
	return { start: s, end: e };
}

/** Filters from query parameters, keeping only well-formed values. */
export function parseRuntimeFilters(params: URLSearchParams): RuntimeFilters {
	const decision = params.get("decision");
	const category = params.get("category");
	const rule = params.get("rule");
	const client = params.get("client");
	return {
		decision: (WAF_DECISIONS as readonly string[]).includes(decision ?? "") ? (decision as WafDecision) : undefined,
		attack: token(params.get("attack")),
		route: text(params.get("route")),
		app: text(params.get("app")),
		category: (EDGE_CATEGORIES as readonly string[]).includes(category ?? "") ? (category as EdgeCategory) : undefined,
		host: token(params.get("host")),
		client: client !== null && /^[0-9a-fA-F:.]{2,45}(\/\d{1,3})?$/.test(client.trim()) ? client.trim() : undefined,
		rule: rule !== null && /^\d{1,9}$/.test(rule.trim()) ? rule.trim() : undefined,
		instance: text(params.get("instance")),
		kind: params.get("kind") !== null && /^[a-z_]{1,32}(,[a-z_]{1,32}){0,5}$/.test(params.get("kind")!.trim()) ? params.get("kind")!.trim() : undefined,
		country: params.get("country") !== null && /^[A-Za-z]{2}$/.test(params.get("country")!.trim()) ? params.get("country")!.trim().toUpperCase() : undefined,
		securityRule: params.get("srule") !== null && /^[A-Za-z0-9_-]{1,64}$/.test(params.get("srule")!.trim()) ? params.get("srule")!.trim() : undefined,
		path: params.get("path") !== null && /^\/[A-Za-z0-9._~-]{0,64}$/.test(params.get("path")!.trim()) ? params.get("path")!.trim() : undefined,
		// SHIELD: network events — a DNS or server name, and one inside address.
		name: params.get("name") !== null && /^[A-Za-z0-9_*-]([A-Za-z0-9_.*-]{0,252})$/.test(params.get("name")!.trim()) ? params.get("name")!.trim().toLowerCase() : undefined,
		inside: params.get("inside") !== null && /^[0-9a-fA-F:.]{2,45}$/.test(params.get("inside")!.trim()) ? params.get("inside")!.trim() : undefined,
		policy: text(params.get("policy")),
		action: token(params.get("action")),
		namespace: text(params.get("namespace")),
		pod: text(params.get("pod")),
		binary: text(params.get("binary")),
		node: text(params.get("node")),
	};
}

// SHIELD: security overview perf — a caller names the parts it shows
// (?parts=summary or ?parts=list), so the others are not read. Each part is a
// scan of the window; unnamed means all four.
export const RUNTIME_PARTS = ["list", "series", "summary", "top"] as const;
export type RuntimePart = (typeof RUNTIME_PARTS)[number];
export const ALL_RUNTIME_PARTS: ReadonlySet<RuntimePart> = new Set(RUNTIME_PARTS);

/** The parts asked for; every part when none is named, null when one is unknown. */
export function parseRuntimeParts(value: string | null): ReadonlySet<RuntimePart> | null {
	if (value === null || value.trim() === "") return ALL_RUNTIME_PARTS;
	const names = value.split(",").map((v) => v.trim());
	if (!names.every((n) => (RUNTIME_PARTS as readonly string[]).includes(n))) return null;
	return new Set(names as RuntimePart[]);
}

export function parseRuntimeLimit(value: string | null): number {
	const n = Math.floor(Number(value));
	return Number.isFinite(n) && n > 0 ? Math.min(RUNTIME_MAX_LIMIT, n) : RUNTIME_DEFAULT_LIMIT;
}

/** The bucket width, in seconds, for about SERIES_BUCKETS buckets. */
export function stepFor(window: RuntimeWindow): number {
	const want = (window.end.getTime() - window.start.getTime()) / 1000 / SERIES_BUCKETS;
	return STEPS.find((s) => s >= want) ?? STEPS[STEPS.length - 1];
}

type Built = { sql: string; params: Record<string, unknown> };
type Queries = { list: Built; series: Built; summary: Built; top: Built };
/** SHIELD: the Edge report's extra reads (buildEdgeInsightQueries). */
export type InsightQueries = Record<"byCategory" | "rules" | "routes" | "clients" | "hosts" | "paths" | "clientKinds" | "totals", Built>;

const windowParams = (w: RuntimeWindow) => ({ start: Math.floor(w.start.getTime() / 1000), end: Math.ceil(w.end.getTime() / 1000) });

// --- WAF: span events on the Edge request span ----------------------------

const ev = (key: string) => `ev_attrs['${key}']`;
// SHIELD: every Edge event says its decision (shield360.edge.decision); a
// failed check is its own outcome.
const WAF_DECISION_SQL = `multiIf(endsWith(${ev("shield360.edge.rule")}, '.failed'), 'failed', ${ev("shield360.edge.rule")} = 'waf.blocked' OR ${ev("shield360.edge.decision")} IN ('blocked', 'challenged'), 'blocked', 'monitored')`;

function wafWhere(window: RuntimeWindow, f: WafFilters): Built {
	const params: Record<string, unknown> = windowParams(window);
	const parts = [
		"Timestamp >= toDateTime64({start:UInt64}, 9)",
		"Timestamp <= toDateTime64({end:UInt64}, 9)",
		`has(Events.Name, '${EDGE_EVENT_NAME}')`,
		`ev_name = '${EDGE_EVENT_NAME}'`,
		`${ev("shield360.edge.rule")} IN {rules:Array(String)}`,
	];
	params.rules = f.category ? EDGE_RULES_OF[f.category] : EDGE_RULES;
	if (f.decision) {
		params.decision = f.decision;
		parts.push(`${WAF_DECISION_SQL} = {decision:String}`);
	}
	if (f.host) {
		params.host = f.host;
		parts.push(`SpanAttributes['server.address'] = {host:String}`);
	}
	if (f.client) {
		params.client = f.client;
		parts.push(`(${ev("shield360.edge.client.network")} = {client:String} OR ${ev("shield360.edge.client.ip")} = {client:String})`);
	}
	if (f.rule) {
		params.ruleId = f.rule;
		parts.push(`has(splitByChar(',', ${ev("shield360.edge.waf.rules")}), {ruleId:String})`);
	}
	if (f.path) {
		params.path = f.path;
		parts.push(`${ev("shield360.edge.path")} = {path:String}`);
	}
	if (f.instance) {
		params.instance = f.instance;
		parts.push(`if(ResourceAttributes['service.instance.id'] != '', ResourceAttributes['service.instance.id'], ResourceAttributes['host.name']) = {instance:String}`);
	}
	if (f.attack) {
		params.attack = f.attack;
		parts.push(`has(splitByChar(',', ${ev("shield360.edge.waf.attacks")}), {attack:String})`);
	}
	if (f.kind) {
		params.kinds = f.kind.split(",");
		parts.push(`has({kinds:Array(String)}, ${ev("shield360.edge.client.kind")})`);
	}
	if (f.country) {
		params.country = f.country;
		parts.push(`upper(SpanAttributes['shield360.edge.geo.country']) = {country:String}`);
	}
	if (f.route) {
		params.route = f.route;
		parts.push(`${ev("shield360.edge.route")} = {route:String}`);
	}
	if (f.appAliases && (f.appAliases.names.length || f.appAliases.routes.length)) {
		params.appNames = f.appAliases.names;
		params.appRoutes = f.appAliases.routes;
		parts.push(`(has({appNames:Array(String)}, ${ev("shield360.rasp.app")}) OR has({appRoutes:Array(String)}, ${ev("shield360.edge.route")}))`);
	} else if (f.app) {
		params.app = f.app;
		parts.push(`${ev("shield360.rasp.app")} = {app:String}`);
	}
	// SHIELD: network events — the name a DNS or IDS record carries, and the inside address.
	if (f.name) {
		params.name = f.name;
		parts.push(`has([lower(${ev("shield360.edge.dns.name")}), lower(${ev("shield360.edge.ids.tls.sni")}), lower(${ev("shield360.edge.ids.http.host")}), lower(${ev("shield360.edge.ids.dns.query")})], {name:String})`);
	}
	if (f.inside) {
		params.inside = f.inside;
		parts.push(`(${ev("shield360.edge.ids.inside.address")} = {inside:String} OR ${ev("shield360.edge.dns.client.address")} = {inside:String})`);
	}
	// SHIELD: security drill-down — the events of requests one rule matches (the same condition its hit count uses).
	if (f.ruleSql) {
		Object.assign(params, f.ruleSql.params);
		parts.push(`(${f.ruleSql.sql})`);
	}
	return { sql: parts.join(" AND "), params };
}

const WAF_FROM = (table: string) => `FROM ${table} ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs`;

const WAF_COLUMNS = [
	"toString(ev_ts) AS time",
	"TraceId AS trace_id",
	"SpanId AS span_id",
	"ServiceName AS service",
	`${WAF_DECISION_SQL} AS decision`,
	`${ev("shield360.edge.route")} AS route`,
	`${ev("shield360.rasp.app")} AS app`,
	`${ev("shield360.edge.request_id")} AS request_id`,
	"SpanAttributes['http.request.method'] AS method",
	"SpanAttributes['server.address'] AS server_address",
	"SpanAttributes['http.response.status_code'] AS status_code",
	`${ev("shield360.edge.waf.rules")} AS rules`,
	`${ev("shield360.edge.waf.attacks")} AS attacks`,
	`${ev("shield360.edge.waf.mode")} AS mode`,
	`${ev("shield360.edge.waf.rule")} AS blocking_rule`,
	"ResourceAttributes['host.name'] AS host",
	"ResourceAttributes['k8s.namespace.name'] AS namespace",
	"ResourceAttributes['k8s.pod.name'] AS pod",
	`${ev("shield360.edge.rule")} AS edge_rule`,
	`${ev("shield360.edge.path")} AS path`,
	`${ev("shield360.edge.waf.score")} AS score`,
	`${ev("shield360.edge.waf.threshold")} AS threshold`,
	`${ev("shield360.edge.waf.paranoia")} AS paranoia`,
	`${ev("shield360.edge.waf.targets")} AS targets`,
	`${ev("shield360.edge.client.network")} AS client_network`,
	`${ev("shield360.edge.client.ip")} AS client_ip`,
	`${ev("shield360.edge.client.kind")} AS client_kind`,
	`${ev("shield360.edge.allowlisted")} AS allowlisted`,
	`${ev("shield360.edge.feed")} AS feed`,
	`${ev("shield360.edge.ratelimit.rule")} AS ratelimit_rule`,
	`${ev("shield360.edge.decoy")} AS decoy`,
	`${ev("shield360.edge.agent.reason")} AS agent_reason`,
	`${ev("shield360.edge.agent.signals")} AS agent_signals`,
	`${ev("shield360.edge.agent.action")} AS agent_action`,
	`${ev("shield360.edge.openapi.reason")} AS openapi_reason`,
	`${ev("shield360.edge.openapi.parameter")} AS openapi_parameter`,
	`${ev("shield360.edge.openapi.operation")} AS openapi_operation`,
	// SHIELD: network events — never an HTTP path or a payload; names, ports and rule labels only.
	`${ev("shield360.edge.ids.sid")} AS ids_sid`,
	`${ev("shield360.edge.ids.signature")} AS ids_signature`,
	`${ev("shield360.edge.ids.category")} AS ids_category`,
	`${ev("shield360.edge.ids.severity")} AS ids_severity`,
	`if(${ev("shield360.edge.ids.direction")} != '', ${ev("shield360.edge.ids.direction")}, ${ev("shield360.edge.netfw.direction")}) AS net_direction`,
	`if(${ev("shield360.edge.ids.inside.address")} != '', ${ev("shield360.edge.ids.inside.address")}, ${ev("shield360.edge.dns.client.address")}) AS inside_address`,
	`${ev("shield360.edge.ids.inside.port")} AS inside_port`,
	`if(${ev("shield360.edge.ids.outside.port")} != '', ${ev("shield360.edge.ids.outside.port")}, ${ev("shield360.edge.netfw.port")}) AS outside_port`,
	`multiIf(${ev("shield360.edge.ids.app_proto")} != '', ${ev("shield360.edge.ids.app_proto")}, ${ev("shield360.edge.ids.proto")} != '', ${ev("shield360.edge.ids.proto")}, ${ev("shield360.edge.netfw.protocol")}) AS net_protocol`,
	`multiIf(${ev("shield360.edge.ids.tls.sni")} != '', ${ev("shield360.edge.ids.tls.sni")}, ${ev("shield360.edge.ids.http.host")} != '', ${ev("shield360.edge.ids.http.host")}, ${ev("shield360.edge.ids.dns.query")}) AS peer_name`,
	`${ev("shield360.edge.dns.name")} AS dns_name`,
	`${ev("shield360.edge.dns.type")} AS dns_type`,
	`${ev("shield360.edge.dns.list")} AS dns_list`,
	`${ev("shield360.edge.dns.via")} AS dns_via`,
	`${ev("shield360.edge.dns.transport")} AS dns_transport`,
	`${ev("shield360.edge.netfw.rule")} AS netfw_rule`,
].join(", ");

const TOP = 10;
const EDGE_ROUTE_MODES_LIMIT = 500;

/** SHIELD: Application security — the WAF mode Edge last reported on each route. Routes with no WAF event are not here. */
export function buildEdgeRouteModesQuery(table: string, window: RuntimeWindow): Built {
	const { sql: where, params } = wafWhere(window, {});
	return {
		sql: `SELECT ${ev("shield360.edge.route")} AS route, argMaxIf(${ev("shield360.edge.waf.mode")}, ev_ts, ${ev("shield360.edge.waf.mode")} != '') AS mode ${WAF_FROM(table)} WHERE ${where} GROUP BY route HAVING route != '' LIMIT ${EDGE_ROUTE_MODES_LIMIT}`,
		params,
	};
}

/**
 * SHIELD: WAF & RASP — each route's decisions over the window and the mode Edge
 * last stamped on a WAF event, as evidence of what is in force.
 */
export function buildEdgeAppActivityQuery(table: string, window: RuntimeWindow): Built {
	const { sql: where, params } = wafWhere(window, {});
	const mode = ev("shield360.edge.waf.mode");
	return {
		sql: `SELECT ${ev("shield360.edge.route")} AS route, ${ev("shield360.rasp.app")} AS app,
			countIf(${WAF_DECISION_SQL} = 'blocked') AS blocked, countIf(${WAF_DECISION_SQL} = 'monitored') AS monitored,
			argMaxIf(${mode}, ev_ts, ${mode} != '') AS mode, toString(maxIf(ev_ts, ${mode} != '')) AS mode_at, toString(max(ev_ts)) AS last_seen
			${WAF_FROM(table)} WHERE ${where} AND ${ev("shield360.edge.route")} != '' GROUP BY route, app ORDER BY route, app LIMIT 1000`,
		params,
	};
}

/** SHIELD: the Edge report over the same events and filters as the list. */
export function buildEdgeInsightQueries(table: string, window: RuntimeWindow, f: WafFilters): InsightQueries {
	const { sql: where, params } = wafWhere(window, f);
	const from = WAF_FROM(table);
	const client = `if(${ev("shield360.edge.client.network")} != '', ${ev("shield360.edge.client.network")}, ${ev("shield360.edge.client.ip")})`;
	const blocked = `countIf(${WAF_DECISION_SQL} = 'blocked')`;
	const q = (sql: string): Built => ({ sql, params });
	return {
		byCategory: q(`SELECT ${ev("shield360.edge.rule")} AS value, count() AS count ${from} WHERE ${where} GROUP BY value ORDER BY count DESC`),
		rules: q(
			`SELECT rule AS value, count() AS count ${from} ARRAY JOIN splitByChar(',', ${ev("shield360.edge.waf.rules")}) AS rule WHERE ${where} AND rule != '' GROUP BY value ORDER BY count DESC LIMIT ${TOP}`
		),
		routes: q(
			`SELECT ${ev("shield360.edge.route")} AS route, ${ev("shield360.rasp.app")} AS app, count() AS count, ${blocked} AS blocked, countIf(${WAF_DECISION_SQL} = 'monitored') AS monitored ${from} WHERE ${where} GROUP BY route, app ORDER BY count DESC LIMIT ${TOP}`
		),
		clients: q(
			`SELECT ${client} AS network, any(${ev("shield360.edge.client.kind")}) AS kind, count() AS count, ${blocked} AS blocked, length(groupUniqArrayArray(arrayFilter(x -> x != '', splitByChar(',', ${ev("shield360.edge.waf.rules")})))) AS rules, toString(max(ev_ts)) AS last ${from} WHERE ${where} AND network != '' GROUP BY network ORDER BY count DESC LIMIT ${TOP}`
		),
		hosts: q(`SELECT SpanAttributes['server.address'] AS value, count() AS count ${from} WHERE ${where} AND value != '' GROUP BY value ORDER BY count DESC LIMIT ${TOP}`),
		paths: q(`SELECT ${ev("shield360.edge.path")} AS value, count() AS count ${from} WHERE ${where} AND value != '' GROUP BY value ORDER BY count DESC LIMIT ${TOP}`),
		clientKinds: q(`SELECT ${ev("shield360.edge.client.kind")} AS value, count() AS count ${from} WHERE ${where} AND value != '' GROUP BY value ORDER BY count DESC`),
		totals: q(
			`SELECT countIf(${ev("shield360.edge.rule")} = 'waf.matched') AS would_block, uniqExactIf(${client}, ${client} != '') AS clients, uniqExactIf(${ev("shield360.rasp.app")}, ${ev("shield360.rasp.app")} != '') AS apps ${from} WHERE ${where}`
		),
	};
}

export type EdgeActorRow = { address: string; kind: string; events: number; lastSeen: string };

/**
 * SHIELD: who an Edge event came from, most events first: the full address
 * where the instance reports it, else the network. For a caller already
 * allowed to see full addresses (canSeeClientIps).
 */
export function buildEdgeActorsQuery(table: string, window: RuntimeWindow, f: WafFilters): Built {
	const { sql: where, params } = wafWhere(window, f);
	const client = `if(${ev("shield360.edge.client.ip")} != '', ${ev("shield360.edge.client.ip")}, ${ev("shield360.edge.client.network")})`;
	return {
		sql: `SELECT ${client} AS address, any(${ev("shield360.edge.client.kind")}) AS kind, count() AS events, toString(max(ev_ts)) AS last ${WAF_FROM(table)} WHERE ${where} AND address != '' GROUP BY address ORDER BY events DESC LIMIT ${TOP}`,
		params,
	};
}

/**
 * SHIELD: Security command center — every client behind Edge events in the
 * window, newest first: what it did, where, and how Edge answered. Labels and
 * counts only (rules, attack categories, routes, apps); never a request value.
 * The full address is in `ip` only where the instance reports it; the route
 * masks it for callers who may not block.
 */
export function buildEdgeClientsQuery(table: string, window: RuntimeWindow, limit: number): Built {
	const { sql: where, params } = wafWhere(window, {});
	const ip = ev("shield360.edge.client.ip");
	const network = ev("shield360.edge.client.network");
	const client = `if(${ip} != '', ${ip}, ${network})`;
	return {
		sql: `SELECT ${client} AS client, any(${network}) AS network, any(${ev("shield360.edge.client.kind")}) AS kind, count() AS events,
			countIf(${WAF_DECISION_SQL} = 'blocked') AS blocked, countIf(${WAF_DECISION_SQL} = 'monitored') AS monitored,
			groupUniqArray(12)(${ev("shield360.edge.rule")}) AS rules,
			arraySlice(groupUniqArrayArray(arrayFilter(x -> x != '', splitByChar(',', ${ev("shield360.edge.waf.attacks")}))), 1, 8) AS attacks,
			groupUniqArray(5)(${ev("shield360.edge.route")}) AS routes, groupUniqArray(5)(${ev("shield360.rasp.app")}) AS apps,
			toString(min(ev_ts)) AS first, toString(max(ev_ts)) AS last
			${WAF_FROM(table)} WHERE ${where} AND client != '' GROUP BY client ORDER BY max(ev_ts) DESC LIMIT ${Math.max(1, Math.min(200, limit))}`,
		params,
	};
}

/**
 * SHIELD: Security command center drill-down — which Edge events a tactic bar
 * or an attack chip stands for. A tactic: the Edge rules of the categories
 * filed under it, and WAF matches with an attack filed under it (`waf`: the
 * attack names it knows, every name the map knows, and what an unknown name
 * containing "inject", containing "scan", or anything else counts as). An
 * attack: WAF matches naming it.
 */
export type EdgeAttackMatch =
	| { kind: "tactic"; categoryRules: string[]; waf: { known: string[]; all: string[]; inject: boolean; scan: boolean; fallback: boolean } | null }
	| { kind: "attack"; attack: string };

const EDGE_ATTACK_DECISION_SQL = `multiIf(${ev("shield360.edge.decision")} = 'challenged', 'challenged', ${ev("shield360.edge.rule")} = 'waf.blocked' OR ${ev("shield360.edge.decision")} = 'blocked', 'blocked', 'allowed')`;

function edgeAttackWhere(window: RuntimeWindow, match: EdgeAttackMatch): Built | null {
	const params: Record<string, unknown> = { ...windowParams(window), wafRules: EDGE_RULES_OF.waf };
	const base = ["Timestamp >= toDateTime64({start:UInt64}, 9)", "Timestamp <= toDateTime64({end:UInt64}, 9)", `has(Events.Name, '${EDGE_EVENT_NAME}')`, `ev_name = '${EDGE_EVENT_NAME}'`];
	const rule = ev("shield360.edge.rule");
	const attacks = `splitByChar(',', ${ev("shield360.edge.waf.attacks")})`;
	if (match.kind === "attack") {
		params.attack = match.attack;
		return { sql: [...base, `${rule} IN {wafRules:Array(String)}`, `has(${attacks}, {attack:String})`].join(" AND "), params };
	}
	const either: string[] = [];
	if (match.categoryRules.length) {
		params.categoryRules = match.categoryRules;
		either.push(`${rule} IN {categoryRules:Array(String)}`);
	}
	if (match.waf) {
		params.known = match.waf.known;
		params.all = match.waf.all;
		const flag = (b: boolean) => (b ? 1 : 0);
		const filed = `multiIf(has({known:Array(String)}, x), 1, has({all:Array(String)}, x), 0, position(x, 'inject') > 0, ${flag(match.waf.inject)}, position(x, 'scan') > 0, ${flag(match.waf.scan)}, ${flag(match.waf.fallback)})`;
		either.push(`(${rule} IN {wafRules:Array(String)} AND arrayExists(x -> ${filed} = 1, arrayFilter(y -> y != '', arrayMap(z -> lower(trimBoth(z)), ${attacks}))))`);
	}
	if (!either.length) return null;
	return { sql: [...base, `(${either.join(" OR ")})`].join(" AND "), params };
}

/**
 * The clients behind a tactic or attack, newest first, a page at a time
 * (`limit` + 1 rows, so the caller knows whether there is more), and the
 * breakdown of the clients on that page by app, route, Edge rule and
 * decision. Labels and counts only. `byAddress`: the full address is the key
 * where the instance reports it; otherwise the network is. Null when the
 * match names no events.
 */
export function buildEdgeAttackQueries(table: string, window: RuntimeWindow, match: EdgeAttackMatch, opts: { byAddress: boolean; limit: number; offset: number; rows: number }): { groups: Built; rows: (clients: string[]) => Built } | null {
	const where = edgeAttackWhere(window, match);
	if (!where) return null;
	const ip = ev("shield360.edge.client.ip");
	const network = ev("shield360.edge.client.network");
	const key = opts.byAddress ? `if(${ip} != '', ${ip}, ${network})` : `if(${network} != '', ${network}, ${ip})`;
	const from = WAF_FROM(table);
	const limit = Math.max(1, Math.min(200, Math.floor(opts.limit)));
	const offset = Math.max(0, Math.min(10_000, Math.floor(opts.offset)));
	return {
		groups: {
			sql: `SELECT ${key} AS client, any(${network}) AS network, any(${ev("shield360.edge.client.kind")}) AS kind, count() AS events,
				countIf(${EDGE_ATTACK_DECISION_SQL} = 'blocked') AS blocked, countIf(${EDGE_ATTACK_DECISION_SQL} = 'challenged') AS challenged, countIf(${EDGE_ATTACK_DECISION_SQL} = 'allowed') AS allowed,
				groupUniqArray(5)(${ev("shield360.rasp.app")}) AS apps, groupUniqArray(5)(${ev("shield360.edge.route")}) AS routes, groupUniqArray(8)(${ev("shield360.edge.rule")}) AS rules,
				toString(min(ev_ts)) AS first, toString(max(ev_ts)) AS last
				${from} WHERE ${where.sql} AND client != '' GROUP BY client ORDER BY max(ev_ts) DESC, client LIMIT ${limit + 1} OFFSET ${offset}`,
			params: where.params,
		},
		rows: (clients) => ({
			sql: `SELECT ${key} AS client, ${ev("shield360.rasp.app")} AS app, ${ev("shield360.edge.route")} AS route, ${ev("shield360.edge.rule")} AS rule, ${EDGE_ATTACK_DECISION_SQL} AS decision,
				count() AS events, toString(max(ev_ts)) AS last, arraySlice(groupUniqArrayArray(arrayFilter(x -> x != '', splitByChar(',', ${ev("shield360.edge.waf.rules")}))), 1, 5) AS rule_ids
				${from} WHERE ${where.sql} AND has({clients:Array(String)}, client) GROUP BY client, app, route, rule, decision ORDER BY max(ev_ts) DESC LIMIT ${Math.max(1, Math.min(1000, Math.floor(opts.rows)))}`,
			params: { ...where.params, clients: clients.slice(0, 200) },
		}),
	};
}

export const toEdgeActor = (r: Record<string, unknown>): EdgeActorRow => ({
	address: String(r.address ?? ""),
	kind: String(r.kind ?? ""),
	events: Number(r.events ?? 0) || 0,
	lastSeen: String(r.last ?? ""),
});

/**
 * SHIELD: security event page — the Edge events of one request (its trace),
 * newest first, inside the window. The trace id is a bound parameter.
 */
export function buildWafEventQuery(table: string, traceId: string, window: RuntimeWindow, limit = 20): Built {
	const params: Record<string, unknown> = { ...windowParams(window), traceId, rules: EDGE_RULES };
	const where = [
		"Timestamp >= toDateTime64({start:UInt64}, 9)",
		"Timestamp <= toDateTime64({end:UInt64}, 9)",
		"TraceId = {traceId:String}",
		`has(Events.Name, '${EDGE_EVENT_NAME}')`,
		`ev_name = '${EDGE_EVENT_NAME}'`,
		`${ev("shield360.edge.rule")} IN {rules:Array(String)}`,
	].join(" AND ");
	return { sql: `SELECT ${WAF_COLUMNS} ${WAF_FROM(table)} WHERE ${where} ORDER BY ev_ts DESC LIMIT ${Math.max(1, Math.min(100, limit))}`, params };
}

export function buildWafQueries(table: string, window: RuntimeWindow, f: WafFilters, limit: number): Queries {
	const { sql: where, params } = wafWhere(window, f);
	const step = stepFor(window);
	const from = WAF_FROM(table);
	return {
		list: { sql: `SELECT ${WAF_COLUMNS} ${from} WHERE ${where} ORDER BY ev_ts DESC LIMIT ${Math.max(1, Math.min(RUNTIME_MAX_LIMIT, limit))}`, params },
		series: {
			sql: `SELECT toString(toStartOfInterval(ev_ts, toIntervalSecond({step:UInt32}))) AS at, ${WAF_DECISION_SQL} AS key, count() AS count ${from} WHERE ${where} GROUP BY at, key ORDER BY at`,
			params: { ...params, step },
		},
		summary: { sql: `SELECT ${WAF_DECISION_SQL} AS key, count() AS count ${from} WHERE ${where} GROUP BY key ORDER BY count DESC`, params },
		top: {
			sql: `SELECT attack AS value, count() AS count ${from} ARRAY JOIN splitByChar(',', ${ev("shield360.edge.waf.attacks")}) AS attack WHERE ${where} AND attack != '' GROUP BY value ORDER BY count DESC LIMIT 10`,
			params,
		},
	};
}

// --- Tetragon: policy matches in the logs ---------------------------------

const la = (key: string) => `LogAttributes['${key}']`;
/** A field the overlay sets as a log attribute, or the node's resource attribute. */
const either = (key: string) => `if(${la(key)} != '', ${la(key)}, ResourceAttributes['${key}'])`;
const TETRAGON_ACTION_SQL = `if(${la("tetragon.action")} = '', 'Post', ${la("tetragon.action")})`;

function tetragonWhere(window: RuntimeWindow, f: TetragonFilters): Built {
	const params: Record<string, unknown> = { ...windowParams(window), events: [...TETRAGON_POLICY_EVENTS] };
	const parts = [
		"Timestamp >= toDateTime64({start:UInt64}, 9)",
		"Timestamp <= toDateTime64({end:UInt64}, 9)",
		"ResourceAttributes['log.source'] = 'tetragon'",
		`${la("tetragon.event")} IN {events:Array(String)}`,
	];
	if (f.policy) {
		params.policy = f.policy;
		parts.push(`${la("tetragon.policy")} = {policy:String}`);
	}
	if (f.action) {
		params.action = f.action;
		parts.push(`${TETRAGON_ACTION_SQL} = {action:String}`);
	}
	if (f.namespace) {
		params.namespace = f.namespace;
		parts.push(`${either("k8s.namespace.name")} = {namespace:String}`);
	}
	if (f.pod) {
		params.pod = f.pod;
		parts.push(`${either("k8s.pod.name")} = {pod:String}`);
	}
	if (f.binary) {
		params.binary = f.binary;
		parts.push(`positionCaseInsensitive(${la("process.executable.path")}, {binary:String}) > 0`);
	}
	if (f.node) {
		params.node = f.node;
		parts.push(`${either("host.name")} = {node:String}`);
	}
	return { sql: parts.join(" AND "), params };
}

const TETRAGON_COLUMNS = [
	"toString(Timestamp) AS time",
	`${la("tetragon.event")} AS event`,
	`${la("tetragon.policy")} AS policy`,
	`${la("tetragon.function")} AS hook`,
	`${TETRAGON_ACTION_SQL} AS action`,
	`${la("process.executable.path")} AS binary`,
	`${la("process.parent.executable.path")} AS parent_binary`,
	`${la("process.pid")} AS pid`,
	`${la("process.user.id")} AS uid`,
	`${la("file.path")} AS file_path`,
	`${either("k8s.namespace.name")} AS namespace`,
	`${either("k8s.pod.name")} AS pod`,
	`${either("k8s.container.name")} AS container`,
	`${either("container.image.name")} AS image`,
	`${either("k8s.workload.name")} AS workload`,
	`${either("host.name")} AS node`,
].join(", ");

export function buildTetragonQueries(table: string, window: RuntimeWindow, f: TetragonFilters, limit: number): Queries {
	const { sql: where, params } = tetragonWhere(window, f);
	const step = stepFor(window);
	return {
		list: { sql: `SELECT ${TETRAGON_COLUMNS} FROM ${table} WHERE ${where} ORDER BY Timestamp DESC LIMIT ${Math.max(1, Math.min(RUNTIME_MAX_LIMIT, limit))}`, params },
		series: {
			sql: `SELECT toString(toStartOfInterval(Timestamp, toIntervalSecond({step:UInt32}))) AS at, ${TETRAGON_ACTION_SQL} AS key, count() AS count FROM ${table} WHERE ${where} GROUP BY at, key ORDER BY at`,
			params: { ...params, step },
		},
		summary: { sql: `SELECT ${TETRAGON_ACTION_SQL} AS key, count() AS count FROM ${table} WHERE ${where} GROUP BY key ORDER BY count DESC`, params },
		top: { sql: `SELECT ${la("tetragon.policy")} AS value, count() AS count FROM ${table} WHERE ${where} GROUP BY value ORDER BY count DESC LIMIT 10`, params },
	};
}

// --- Rows ------------------------------------------------------------------

const s = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const list = (v: unknown) =>
	s(v)
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);

export function toWafRow(r: Record<string, unknown>): WafEventRow {
	const decision = s(r.decision);
	const status = Number(r.status_code);
	return {
		time: s(r.time),
		traceId: s(r.trace_id),
		spanId: s(r.span_id),
		service: s(r.service),
		decision: (WAF_DECISIONS as readonly string[]).includes(decision) ? (decision as WafDecision) : "monitored",
		route: s(r.route),
		app: s(r.app),
		requestId: s(r.request_id),
		method: s(r.method),
		serverAddress: s(r.server_address),
		statusCode: Number.isFinite(status) ? status : 0,
		ruleIds: list(r.rules),
		attacks: list(r.attacks),
		mode: s(r.mode),
		blockingRule: s(r.blocking_rule) === "0" ? "" : s(r.blocking_rule),
		host: s(r.host),
		namespace: s(r.namespace),
		pod: s(r.pod),
		rule: s(r.edge_rule),
		category: edgeCategoryOf(s(r.edge_rule)),
		path: s(r.path),
		score: num(r.score),
		threshold: num(r.threshold),
		paranoia: num(r.paranoia),
		targets: list(r.targets),
		clientNetwork: s(r.client_network),
		clientIp: s(r.client_ip),
		clientKind: s(r.client_kind),
		allowlisted: s(r.allowlisted) === "true",
		feed: s(r.feed),
		rateLimitRule: s(r.ratelimit_rule),
		decoy: s(r.decoy),
		agentReason: s(r.agent_reason),
		agentSignals: list(r.agent_signals),
		agentAction: s(r.agent_action),
		openapiReason: s(r.openapi_reason),
		openapiParameter: s(r.openapi_parameter),
		openapiOperation: s(r.openapi_operation),
		idsSid: s(r.ids_sid),
		idsSignature: s(r.ids_signature),
		idsCategory: s(r.ids_category),
		idsSeverity: num(r.ids_severity),
		direction: s(r.net_direction),
		insideAddress: s(r.inside_address),
		insidePort: num(r.inside_port),
		outsidePort: num(r.outside_port),
		protocol: s(r.net_protocol),
		peerName: s(r.peer_name),
		dnsName: s(r.dns_name),
		dnsType: s(r.dns_type),
		dnsList: s(r.dns_list),
		dnsVia: s(r.dns_via),
		dnsTransport: s(r.dns_transport),
		netfwRule: s(r.netfw_rule),
	};
}

const num = (v: unknown) => {
	const n = Number(v);
	return Number.isFinite(n) ? n : 0;
};

const counts = (rows: Record<string, unknown>[]): RuntimeCount[] =>
	rows.map((r) => ({ value: s(r.value), count: num(r.count) })).filter((c) => c.value);

/** SHIELD: the Edge report from its reads; categories are folded from Edge rules. */
export function toInsights(r: Record<keyof InsightQueries, Record<string, unknown>[]>): EdgeInsights {
	const byCategory = new Map<string, number>();
	for (const c of counts(r.byCategory)) {
		const cat = edgeCategoryOf(c.value);
		byCategory.set(cat, (byCategory.get(cat) ?? 0) + c.count);
	}
	const totals = r.totals[0] ?? {};
	return {
		byCategory: Array.from(byCategory, ([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count),
		rules: counts(r.rules),
		routes: r.routes.map((x) => ({ route: s(x.route), app: s(x.app), count: num(x.count), blocked: num(x.blocked), monitored: num(x.monitored) })),
		clients: r.clients.map((x) => ({ network: s(x.network), kind: s(x.kind), count: num(x.count), blocked: num(x.blocked), rules: num(x.rules), last: s(x.last) })).filter((c) => c.network),
		hosts: counts(r.hosts),
		paths: counts(r.paths),
		clientKinds: counts(r.clientKinds),
		wouldBlock: num(totals.would_block),
		distinctClients: num(totals.clients),
		distinctApps: num(totals.apps),
	};
}

export function toTetragonRow(r: Record<string, unknown>): TetragonEventRow {
	return {
		time: s(r.time),
		event: s(r.event),
		policy: s(r.policy),
		hook: s(r.hook),
		action: s(r.action) || "Post",
		binary: s(r.binary),
		parentBinary: s(r.parent_binary),
		pid: s(r.pid),
		uid: s(r.uid),
		filePath: s(r.file_path),
		namespace: s(r.namespace),
		pod: s(r.pod),
		container: s(r.container),
		image: s(r.image),
		workload: s(r.workload),
		node: s(r.node),
	};
}

export function toBuckets(rows: Record<string, unknown>[]): RuntimeBucket[] {
	return rows.map((r) => ({ at: s(r.at), key: s(r.key), count: Number(r.count) || 0 }));
}

export function toSummary(byKey: Record<string, unknown>[], top: Record<string, unknown>[]): RuntimeSummary {
	const keys = byKey.map((r) => ({ key: s(r.key), count: Number(r.count) || 0 }));
	return {
		total: keys.reduce((n, k) => n + k.count, 0),
		byKey: keys,
		top: top.map((r) => ({ value: s(r.value), count: Number(r.count) || 0 })).filter((t) => t.value),
	};
}

/** Tetragon actions that stopped the process or the call, rather than only reporting it. */
export const TETRAGON_ENFORCING_ACTIONS = new Set(["Sigkill", "Override", "Signal", "NotifyEnforcer"]);

// --- Links -----------------------------------------------------------------

export const RUNTIME_EVENTS_PATH = "/detections/runtime";

/** Where an event's trace opens, back to the runtime events tab. */
export function runtimeTraceHref(row: Pick<WafEventRow, "traceId" | "spanId">): string | null {
	if (!row.traceId || !row.spanId) return null;
	const params = new URLSearchParams({ traceId: row.traceId, from: RUNTIME_EVENTS_PATH });
	return `/telemetry/traces/${encodeURIComponent(row.spanId)}?${params.toString()}`;
}

/** The windows the runtime events tab offers, and that a link may ask for with ?window=. */
export const RUNTIME_LINK_WINDOWS = { "24h": 86_400_000, "7d": 7 * 86_400_000, "30d": 30 * 86_400_000 } as const;
export type RuntimeLinkWindow = keyof typeof RUNTIME_LINK_WINDOWS;
export const isRuntimeLinkWindow = (value: unknown): value is RuntimeLinkWindow => typeof value === "string" && Object.prototype.hasOwnProperty.call(RUNTIME_LINK_WINDOWS, value);

/**
 * The smallest window that still shows something seen at `since` (an ISO
 * time or ClickHouse's "YYYY-MM-DD HH:MM:SS", UTC), so a link from a finding
 * opens on its events rather than an empty last 24 hours. An hour of slack
 * covers the time between loading the finding and opening the link; anything
 * older than the longest window, or unreadable, gets the longest.
 */
export function windowCovering(since: string | null | undefined, now = Date.now()): RuntimeLinkWindow {
	const at = since ? Date.parse(since.includes("T") ? since : `${since.replace(" ", "T")}Z`) : NaN;
	if (Number.isNaN(at)) return "30d";
	const age = now - at + 3_600_000;
	return (Object.keys(RUNTIME_LINK_WINDOWS) as RuntimeLinkWindow[]).find((w) => RUNTIME_LINK_WINDOWS[w] >= age) ?? "30d";
}

/** The runtime events tab on one source, optionally focused by filters. */
export function runtimeEventsHref(source: RuntimeEventSource, filters: Record<string, string> = {}): string {
	const params = new URLSearchParams({ source, ...Object.fromEntries(Object.entries(filters).filter(([, v]) => v)) });
	return `${RUNTIME_EVENTS_PATH}?${params.toString()}`;
}

/** How far either side of an event its Tetragon logs are shown. */
const LOGS_AROUND_MS = 15 * 60_000;

/** A Tetragon event in Logs: Source Tetragon, searched for its pod, the quarter hour either side. */
export function tetragonLogsHref(row: Pick<TetragonEventRow, "pod" | "time">): string {
	const params = new URLSearchParams({ sources: "tetragon" });
	const at = new Date(row.time.includes("T") ? row.time : `${row.time.replace(" ", "T")}Z`);
	if (!Number.isNaN(at.getTime())) {
		params.set("tr", "CUSTOM");
		params.set("ts", new Date(at.getTime() - LOGS_AROUND_MS).toISOString());
		params.set("te", new Date(at.getTime() + LOGS_AROUND_MS).toISOString());
	}
	if (row.pod) params.set("q", row.pod);
	return `${LOGS_PATH}?${params.toString()}`;
}
