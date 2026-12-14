// SHIELD: live security views — the live connection map, the attack stream
// and the actor investigation share these shapes, limits and pure functions.
//
// Pure and client-safe: no reads here (read.ts does them). The map is built
// from one cached, per-environment aggregate of the last five minutes; what a
// viewer may see (agents, actions, full client addresses) and the filters a
// viewer chose are applied afterwards, per request, so N viewers of one
// environment cost one set of reads.
//
// Threat colors are a colorblind-safe set (Okabe-Ito) and are never the only
// signal: each threat also has an icon and a line pattern (threat-style.ts).
import { crawlerState, suspiciousClient, type CrawlerBadgeData } from "@/lib/security/crawlers/catalog";

import { isNodeSide, isViewerIn, onSide, oursOf, type NodeSide, type OursContext, type OursMark } from "@/lib/security/networks/shared";

export const SLV_API = "/api/security/live";

/** How far back the map and the stream read: the last five minutes, no more. */
export const SLV_WINDOW_MS = 5 * 60_000;
/** How far back a node's story reads. */
export const SLV_STORY_WINDOW_MS = 15 * 60_000;
/** How far back the actor investigation reads raw events. Longer needs a rollup. */
export const SLV_ACTOR_WINDOW_MS = 60 * 60_000;

/** Server cache (command-center cache): fresh for ttl, served stale while one refresh runs. */
export const SLV_CACHE_MS = { map: 8_000, stream: 5_000, story: 15_000, actor: 15_000, stale: 30_000, traceApps: 300_000 } as const;
/** How often the pages ask. Never faster than the cache can answer. */
export const SLV_POLL_MS = { map: 8_000, stream: 5_000, actor: 30_000 } as const;
export const SLV_MAX_BACKOFF_MS = 120_000;
/** Hard bound on every ClickHouse read of the feature. */
export const SLV_MAX_EXECUTION_TIME = 10;

/** Rows each read may return, and how many nodes a map may draw. */
export const SLV_LIMITS = {
	edgeGroups: 400,
	raspGroups: 300,
	agentGroups: 200,
	streamEdge: 100,
	streamRasp: 100,
	streamAgents: 50,
	streamRules: 50,
	stream: 200,
	storyBuckets: 60,
	actorEdge: 200,
	actorRasp: 100,
	actorRules: 20,
	actorAgent: 200,
	actorTimeline: 300,
	nodes: 60,
	detailPerFacet: 8,
	detailRows: 200,
	detailRecent: 15,
	detailRasp: 50,
	detailAgents: 200,
	detailAppSpans: 50,
	detailNetfw: 100,
	// SHIELD: network flows — sampled IDS and DNS records by inside address, outside name or address, and protocol.
	detailFlows: 100,
	traceAppsTraces: 200,
	traceAppsSpans: 200,
} as const;

/** The most nodes one kind may draw; the rest fold into one "others" node of that kind. */
export const SLV_NODE_CAPS: Record<LiveNodeKind, number> = { client: 10, agent: 6, edge: 5, gateway: 1, app: 8, tool: 8, route: 10, sink: 6, outbound: 6 };

export const SLV_OTHER = "__other__";
/** SHIELD: expand others — the most nodes an expanded kind draws (its "others" node was clicked). */
export const SLV_EXPANDED_CAP = 40;

// ------------------------------------------------------------------ shapes

export const LIVE_THREATS = ["clean", "suspicious", "blocked", "attack"] as const;
export type LiveThreat = (typeof LIVE_THREATS)[number];
/** Worst first, for "which color wins". */
const THREAT_RANK: Record<LiveThreat, number> = { clean: 0, suspicious: 1, blocked: 2, attack: 3 };
export const worstThreat = (a: LiveThreat, b: LiveThreat): LiveThreat => (THREAT_RANK[a] >= THREAT_RANK[b] ? a : b);

export const LIVE_NODE_KINDS = ["client", "agent", "edge", "gateway", "app", "tool", "route", "sink", "outbound"] as const;
export type LiveNodeKind = (typeof LIVE_NODE_KINDS)[number];
/** The column each kind sits in, left (who) to right (what they reach). */
export const LIVE_COLUMN: Record<LiveNodeKind, number> = { client: 0, agent: 0, edge: 1, gateway: 1, app: 2, tool: 2, route: 3, sink: 4, outbound: 4 };
export const LIVE_COLUMNS = 5;

export const CLIENT_GROUPINGS = ["network", "country", "kind"] as const;
export type ClientGrouping = (typeof CLIENT_GROUPINGS)[number];
export const isClientGrouping = (v: unknown): v is ClientGrouping => typeof v === "string" && (CLIENT_GROUPINGS as readonly string[]).includes(v);

/** What RASP reported an attack reaching, by attack type. */
export const SINK_CLASSES = ["database", "shell", "file", "network", "code", "other"] as const;
export type SinkClass = (typeof SINK_CLASSES)[number];
export function sinkClassOf(attack: string): SinkClass {
	switch (attack) {
		case "sql_injection":
		case "nosql_injection":
			return "database";
		case "command_injection":
		case "shell_spawn":
			return "shell";
		case "path_traversal":
		case "file_write":
			return "file";
		case "ssrf":
		case "outbound":
			return "network";
		case "deserialization":
		case "code_injection":
		case "xxe":
		case "xss":
			return "code";
		default:
			return "other";
	}
}

export type LiveCounts = {
	/** Requests through Edge, or agent tool calls. */
	requests: number;
	/** 5xx answers, or failed tool calls. */
	errors: number;
	/** Requests Edge answered itself, RASP blocks, or denied tool calls. */
	blocked: number;
	/** Attacks that got through: WAF matches Edge let pass, RASP monitor-mode findings. */
	attacks: number;
	/** Anything flagged short of an attack (rate limits, reputation, bots, calls awaiting approval). */
	flagged: number;
	/** Hits on decoys and traps. */
	traps: number;
	/** RASP findings (blocked or not). */
	findings: number;
};

export const ZERO_COUNTS: LiveCounts = Object.freeze({ requests: 0, errors: 0, blocked: 0, attacks: 0, flagged: 0, traps: 0, findings: 0 });

export function addCounts(into: LiveCounts, add: LiveCounts): LiveCounts {
	into.requests += add.requests;
	into.errors += add.errors;
	into.blocked += add.blocked;
	into.attacks += add.attacks;
	into.flagged += add.flagged;
	into.traps += add.traps;
	into.findings += add.findings;
	return into;
}


/** The threat of a set of counts: an attack that got through, else blocked, else anything flagged, else clean. */
export function threatOf(c: LiveCounts, suspiciousKind = false): LiveThreat {
	if (c.attacks > 0) return "attack";
	if (c.blocked > 0) return "blocked";
	if (c.flagged > 0 || c.traps > 0 || suspiciousKind) return "suspicious";
	return "clean";
}

export type LiveNode = {
	/** `${kind}:${key}` */
	id: string;
	kind: LiveNodeKind;
	key: string;
	/** What to show; a client kind or sink class is shown through its label map (the UI's). */
	label: string;
	/** A second line: the app of a route, the country of a network. */
	detail?: string;
	counts: LiveCounts;
	threat: LiveThreat;
	/** An "others" node: how many it stands for. */
	members?: number;
	/** An app node named after its Edge route: no app was configured or known for the route. */
	unidentified?: boolean;
	/** What the side panel can act on. */
	act?: { blockTarget?: string; agentId?: string; contained?: boolean; blockedUntil?: string | null };
	/** SHIELD: our networks — a client network that is the organization's own (a named network, or Shield360's infrastructure). */
	ours?: OursMark;
	/** SHIELD: our networks — the viewer's own address is in this client network. */
	you?: boolean;
	/** SHIELD: crawler handling — the crawler a client node is (verified, spoofed or only claimed). */
	crawler?: CrawlerBadgeData;
};

export type LiveEdge = {
	/** `${from}>${to}` */
	id: string;
	from: string;
	to: string;
	counts: LiveCounts;
	threat: LiveThreat;
	/** Requests (or findings, for RASP sinks) per second over the window. */
	perSecond: number;
	errorRate: number;
	blockRate: number;
};

export type LivePartState = "ok" | "failed" | "denied" | "not_installed";

export type LiveMapRaw = {
	at: string;
	windowMs: number;
	edge: EdgeAggRow[] | null;
	rasp: RaspAggRow[] | null;
	agents: AgentAggRow[] | null;
	active: ActiveBlock[] | null;
	killed: string[] | null;
	setup: { edge: boolean; rasp: boolean; gateway: boolean } | null;
	/** The Edge routes each app is served on, as the rules engine last saved them; null when unread. */
	appRoutes?: Record<string, string[]> | null;
	/** Each unresolved route's app as the app's own server spans in Edge's traces name it; null when unread. */
	traceApps?: Record<string, string> | null;
};

export type EdgeAggRow = {
	network: string;
	country: string;
	kind: string;
	/** SHIELD: crawler handling — the crawler the client claimed (Edge's identity) and Edge's verification ("verified", "fake", "unknown"). */
	crawler?: string;
	crawlerResult?: string;
	instance: string;
	app: string;
	route: string;
	counts: LiveCounts;
};
export type RaspAggRow = { app: string; route: string; attack: string; dest: string; blocked: number; monitored: number };
export type AgentAggRow = {
	agentId: string;
	agentName: string;
	tool: string;
	calls: number;
	denied: number;
	failed: number;
	waiting: number;
	/** SHIELD: agents to apps — the app the calls came from, as the caller stated it (X-Shield360-App); "" when not stated. */
	app?: string;
};
export type ActiveBlock = { id: string; target: string; outcome: string; expiresAt: string | null };

/** SHIELD: crawler handling — the Crawlers facet: verified, spoofed, or one crawler by name. */
export type LiveMapFilters = {
	group: ClientGrouping;
	app: string | null;
	actor: string | null;
	threatsOnly: boolean;
	crawler?: string | null;
	/** SHIELD: our networks — Ours / Others / All (absent: all). */
	side?: NodeSide;
	/** SHIELD: expand others — kinds whose "others" node was opened: they draw up to SLV_EXPANDED_CAP nodes. */
	expand?: LiveNodeKind[];
};

const CRAWLER_FILTER = /^(verified|spoofed|any|(signed:)?[a-z0-9.-]{1,80})$/;

/** Whether an Edge row passes the Crawlers facet. */
export function crawlerFilterMatches(filter: string | null | undefined, row: Pick<EdgeAggRow, "crawler" | "crawlerResult" | "kind">): boolean {
	if (!filter) return true;
	if (!row.crawler && row.kind !== "crawler" && row.kind !== "fake_crawler") return false;
	const state = crawlerState(row.crawlerResult, row.kind);
	if (filter === "any") return true;
	if (filter === "verified") return state === "verified";
	if (filter === "spoofed") return state === "spoofed";
	return row.crawler === filter;
}

export type LiveAccess = {
	/** Agents, their tools and the gateway (agent_authorization.read). */
	agents: boolean;
	/** Contain an agent: the kill switch (agent_authorization.manage). */
	contain: boolean;
	/** Block or challenge a client network (collector.manage). */
	act: boolean;
	/** Open a case or an attack story (cases.manage). */
	cases: boolean;
	/** Full client addresses (canSeeClientIps). */
	clientIps: boolean;
};

export const NO_LIVE_ACCESS: LiveAccess = Object.freeze({ agents: false, contain: false, act: false, cases: false, clientIps: false });

export type LiveCallout = { id: string; tone: LiveThreat; nodeId: string; kind: "rasp_blocked" | "rasp_through" | "edge_blocked" | "edge_through" | "traps" | "agent_denied"; count: number; subject: string; target: string; attack?: string };

export type LiveMapView = {
	generatedAt: string;
	windowSeconds: number;
	nodes: LiveNode[];
	edges: LiveEdge[];
	/** Kinds where nodes were folded into "others". */
	folded: LiveNodeKind[];
	totals: LiveCounts & { clients: number; apps: number };
	callouts: LiveCallout[];
	parts: { edge: LivePartState; rasp: LivePartState; agents: LivePartState };
	/** Apps seen in the window, for the app filter. */
	apps: string[];
	filters: LiveMapFilters;
	can: { act: boolean; cases: boolean; contain: boolean };
	cachedSeconds: number;
};

// ------------------------------------------------------------------ parsing

const TEXT = /^[^\u0000-\u001f'"\\]{1,200}$/;
/** A filter value from the query string, or null when absent or unfit. */
export function textParam(value: string | null | undefined): string | null {
	const v = value?.trim();
	return v && TEXT.test(v) ? v : null;
}

export type ParsedFilters = { ok: true; filters: LiveMapFilters } | { ok: false; field: string };

export function parseMapFilters(params: URLSearchParams): ParsedFilters {
	const group = params.get("group") ?? "network";
	if (!isClientGrouping(group)) return { ok: false, field: "group" };
	const rawApp = params.get("app");
	const app = textParam(rawApp);
	if (rawApp && !app) return { ok: false, field: "app" };
	const rawActor = params.get("actor");
	const actor = textParam(rawActor);
	if (rawActor && !actor) return { ok: false, field: "actor" };
	const threats = params.get("threats");
	if (threats !== null && threats !== "0" && threats !== "1") return { ok: false, field: "threats" };
	const rawCrawler = params.get("crawler");
	if (rawCrawler && !CRAWLER_FILTER.test(rawCrawler)) return { ok: false, field: "crawler" };
	const side = params.get("side") ?? "all";
	if (!isNodeSide(side)) return { ok: false, field: "side" };
	const rawExpand = params.get("expand");
	const expandList = rawExpand ? rawExpand.split(",") : [];
	if (expandList.length > LIVE_NODE_KINDS.length || expandList.some((k) => !(LIVE_NODE_KINDS as readonly string[]).includes(k))) return { ok: false, field: "expand" };
	const expand = Array.from(new Set(expandList)) as LiveNodeKind[];
	return { ok: true, filters: { group, app, actor, threatsOnly: threats === "1", ...(rawCrawler ? { crawler: rawCrawler } : {}), ...(side !== "all" ? { side } : {}), ...(expand.length ? { expand } : {}) } };
}

// ------------------------------------------------------------------ compose (pure)

export const nodeId = (kind: LiveNodeKind, key: string) => `${kind}:${key}`;
/** A route's key: its app and its name, so two apps' "/login" stay two nodes. */
export const routeKey = (app: string, route: string) => `${app}\u0001${route}`;
/** An agent filter value: `agent:<id>`. */
export const agentActor = (agentId: string) => `agent:${agentId}`;

/** Each Edge route's app, from the rules engine's app -> routes record. A route two apps claim is left out. */
export function routeAppsOf(appRoutes: Record<string, string[]> | null | undefined): Map<string, string> {
	const out = new Map<string, string>();
	const shared = new Set<string>();
	for (const [app, routes] of Object.entries(appRoutes ?? {})) {
		if (!app || !Array.isArray(routes)) continue;
		for (const r of routes) {
			if (typeof r !== "string" || !r) continue;
			if (out.has(r) && out.get(r) !== app) shared.add(r);
			else out.set(r, app);
		}
	}
	for (const r of Array.from(shared)) out.delete(r);
	return out;
}

/**
 * The app an Edge request reached. Edge names the app on its span: the
 * route's configured app, or the route's own name when none was configured.
 *   1. a configured app (one that is not just the route's name);
 *   2. else the app the console knows the route serves (rules engine);
 *   3. else the app whose own server spans share Edge's traces on the route;
 *   4. else the route's name, marked "app not identified".
 */
export function resolveEdgeApp(row: Pick<EdgeAggRow, "app" | "route">, routeApps: Map<string, string>, traceApps?: Record<string, string> | null): { app: string; unidentified: boolean } {
	if (row.app && row.app !== row.route) return { app: row.app, unidentified: false };
	const known = row.route ? routeApps.get(row.route) : undefined;
	if (known) return { app: known, unidentified: false };
	const seen = row.route && traceApps && Object.prototype.hasOwnProperty.call(traceApps, row.route) ? traceApps[row.route] : undefined;
	if (seen) return { app: seen, unidentified: false };
	const name = row.app || row.route;
	return { app: name, unidentified: !!name };
}

const clientKeyOf = (row: EdgeAggRow, group: ClientGrouping) => (group === "network" ? row.network : group === "country" ? row.country : row.kind) || "unknown";

type Builder = {
	nodes: Map<string, LiveNode & { suspiciousKind: boolean }>;
	edges: Map<string, LiveEdge>;
	suspiciousLinks: Set<string>;
};

function touch(b: Builder, kind: LiveNodeKind, key: string, label: string, counts: LiveCounts, extra: Partial<LiveNode> = {}, suspiciousKind = false): string {
	const id = nodeId(kind, key);
	const node = b.nodes.get(id) ?? { id, kind, key, label, counts: { ...ZERO_COUNTS }, threat: "clean" as LiveThreat, suspiciousKind: false, ...extra };
	addCounts(node.counts, counts);
	node.suspiciousKind = node.suspiciousKind || suspiciousKind;
	b.nodes.set(id, node);
	return id;
}

/** A link; `suspicious` carries a suspicious client type along the whole path the request took. */
function link(b: Builder, from: string, to: string, counts: LiveCounts, suspicious = false) {
	const id = `${from}>${to}`;
	const edge = b.edges.get(id) ?? { id, from, to, counts: { ...ZERO_COUNTS }, threat: "clean" as LiveThreat, perSecond: 0, errorRate: 0, blockRate: 0 };
	addCounts(edge.counts, counts);
	b.edges.set(id, edge);
	if (suspicious) b.suspiciousLinks.add(id);
}

const weight = (c: LiveCounts) => c.requests + c.findings + (c.attacks + c.blocked + c.traps) * 5;

/** Folds each kind's smallest nodes into one "others" node, so a map never draws more than its caps. */
export function foldNodes(nodes: LiveNode[], edges: LiveEdge[], caps: Record<LiveNodeKind, number> = SLV_NODE_CAPS, maxNodes: number = SLV_LIMITS.nodes) {
	const keep = new Map<string, string>();
	const folded: LiveNodeKind[] = [];
	const out: LiveNode[] = [];
	for (const kind of LIVE_NODE_KINDS) {
		// SHIELD: live map replay — a node the read already folded into "others" (key SLV_OTHER) always joins this kind's "others".
		const all = nodes.filter((n) => n.kind === kind);
		const pre = all.filter((n) => n.key === SLV_OTHER);
		// SHIELD: our networks — ours and the viewer's own network are never folded into "others".
		const pinned = all.filter((n) => n.key !== SLV_OTHER && (n.ours || n.you));
		const of = all.filter((n) => n.key !== SLV_OTHER && !n.ours && !n.you).sort((a, b) => weight(b.counts) - weight(a.counts) || a.id.localeCompare(b.id));
		const cap = Math.max(1, caps[kind]);
		const over = of.length > cap;
		const shown = [...pinned, ...(over ? of.slice(0, cap - 1) : of)];
		for (const n of shown) {
			keep.set(n.id, n.id);
			out.push(n);
		}
		if (over || pre.length) {
			if (over) folded.push(kind);
			const rest = [...(over ? of.slice(cap - 1) : []), ...pre];
			const id = nodeId(kind, SLV_OTHER);
			// How many it stands for is unknown once the read folded some: members is left out then.
			const other: LiveNode = { id, kind, key: SLV_OTHER, label: SLV_OTHER, counts: { ...ZERO_COUNTS }, threat: "clean", ...(pre.length ? {} : { members: rest.length }) };
			for (const n of rest) {
				addCounts(other.counts, n.counts);
				other.threat = worstThreat(other.threat, n.threat);
				keep.set(n.id, id);
			}
			out.push(other);
		}
	}
	// A final, global cap: never more than maxNodes, smallest first out.
	const pin = (n: LiveNode) => (n.ours || n.you ? 1 : 0);
	const capped = out.length > maxNodes ? [...out].sort((a, b) => pin(b) - pin(a) || weight(b.counts) - weight(a.counts)).slice(0, maxNodes) : out;
	const present = new Set(capped.map((n) => n.id));
	const merged = new Map<string, LiveEdge>();
	for (const e of edges) {
		const from = keep.get(e.from);
		const to = keep.get(e.to);
		if (!from || !to || from === to || !present.has(from) || !present.has(to)) continue;
		const id = `${from}>${to}`;
		const into = merged.get(id) ?? { ...e, id, from, to, counts: { ...ZERO_COUNTS }, threat: "clean" as LiveThreat };
		addCounts(into.counts, e.counts);
		into.threat = worstThreat(into.threat, e.threat);
		merged.set(id, into);
	}
	// `keep`: where each node went (itself, or its kind's "others"), for replay frames to follow the window's folding.
	return { nodes: out.filter((n) => present.has(n.id)), edges: Array.from(merged.values()), folded, keep: new Map(Array.from(keep.entries()).filter(([, to]) => present.has(to))) };
}

export type ComposeMapInput = { raw: LiveMapRaw; filters: LiveMapFilters; access: LiveAccess; cachedSeconds: number; ours?: OursContext | null };

/**
 * SHIELD: live map replay — the nodes and links one raw aggregate draws for
 * one viewer, before "only threats" and folding: the map (composeLiveMap) and
 * each replay frame (replay.ts) build from the same rules. Pure.
 */
export function buildLiveGraph(raw: LiveMapRaw, filters: LiveMapFilters, access: LiveAccess, ours?: OursContext | null): { nodes: LiveNode[]; edges: LiveEdge[]; apps: Set<string> } {
	const b: Builder = { nodes: new Map(), edges: new Map(), suspiciousLinks: new Set() };
	// SHIELD: our networks — Ours / Others narrows Edge traffic by client network; RASP and agent rows name no client, so they leave.
	const side = filters.side ?? "all";
	const actorAgent = filters.actor?.startsWith("agent:") ? filters.actor.slice("agent:".length) : null;
	const actorClient = filters.actor && !actorAgent ? filters.actor : null;
	const activeOf = (target: string) => (raw.active ?? []).find((a) => a.target === target) ?? null;
	const apps = new Set<string>();
	const routeApps = routeAppsOf(raw.appRoutes);

	// Edge: client group -> Edge instance -> app -> route. A suspicious client
	// type colors every hop of its requests, so "only threats" keeps the path
	// past Edge, not just the first link.
	if (!actorAgent) {
		for (const edgeRow of raw.edge ?? []) {
			const resolved = resolveEdgeApp(edgeRow, routeApps, raw.traceApps);
			const row = { ...edgeRow, app: resolved.app };
			if (row.app) apps.add(row.app);
			if (filters.app && row.app !== filters.app) continue;
			if (side !== "all" && !onSide(row.network, side, ours)) continue;
			if (!crawlerFilterMatches(filters.crawler, row)) continue;
			// SHIELD: crawler handling — a verified crawler is clean; a spoofed one (or an unverified bot) suspicious.
			const sus = suspiciousClient(row.kind, row.crawlerResult);
			const clientKey = clientKeyOf(row, filters.group);
			if (actorClient && clientKey !== actorClient && row.network !== actorClient) continue;
			const c = row.counts;
			const active = filters.group === "network" ? activeOf(row.network) : null;
			const client = touch(
				b,
				"client",
				clientKey,
				clientKey,
				c,
				{
					detail: filters.group === "network" ? row.country || undefined : undefined,
					// Only a network can be blocked from here; a country or a kind is a list of many.
					act: filters.group === "network" && row.network ? { blockTarget: row.network, blockedUntil: active ? (active.expiresAt ?? null) : undefined } : undefined,
				},
				sus
			);
			if (row.crawler || row.kind === "crawler" || row.kind === "fake_crawler") {
				const node = b.nodes.get(client)!;
				const badge: CrawlerBadgeData = { name: row.crawler ?? "", state: crawlerState(row.crawlerResult, row.kind) };
				// A spoofed claim wins: it is the signal to see.
				if (!node.crawler || (badge.state === "spoofed" && node.crawler.state !== "spoofed")) node.crawler = badge;
			}
			const edge = touch(b, "edge", row.instance || "", row.instance || "", c, {}, sus);
			link(b, client, edge, c, sus);
			const app = touch(b, "app", row.app || "", row.app || "", c, {}, sus);
			const appNode = b.nodes.get(app)!;
			// Identified by any request: identified.
			appNode.unidentified = appNode.unidentified === undefined ? resolved.unidentified : appNode.unidentified && resolved.unidentified;
			link(b, edge, app, c, sus);
			if (row.route) {
				const route = touch(b, "route", routeKey(row.app, row.route), row.route, c, { detail: row.app || undefined }, sus);
				link(b, app, route, c, sus);
			}
		}
	}

	// RASP: app -> route -> what the attack reached (a sink class, or an outbound destination).
	if (!filters.actor && side === "all") {
		for (const row of raw.rasp ?? []) {
			if (row.app) apps.add(row.app);
			if (filters.app && row.app !== filters.app) continue;
			const c: LiveCounts = { ...ZERO_COUNTS, blocked: row.blocked, attacks: row.monitored, findings: row.blocked + row.monitored };
			const app = touch(b, "app", row.app || "", row.app || "", c);
			let from = app;
			if (row.route) {
				from = touch(b, "route", routeKey(row.app, row.route), row.route, c, { detail: row.app || undefined });
				link(b, app, from, c);
			}
			const cls = sinkClassOf(row.attack);
			const to = cls === "network" && row.dest ? touch(b, "outbound", row.dest, row.dest, c) : touch(b, "sink", cls, cls, c);
			link(b, from, to, c);
		}
	}

	// Agents: (the app the calls came from ->) agent -> the gateway -> tool. Only for viewers who may see
	// agents; under an app filter, only the agents whose calls came from that app.
	if (access.agents && !actorClient && side === "all") {
		const killed = new Set(raw.killed ?? []);
		for (const row of raw.agents ?? []) {
			if (actorAgent && row.agentId !== actorAgent) continue;
			if (row.app) apps.add(row.app);
			if (filters.app && row.app !== filters.app) continue;
			const c: LiveCounts = { ...ZERO_COUNTS, requests: row.calls, blocked: row.denied, errors: row.failed, flagged: row.waiting };
			const agent = touch(b, "agent", row.agentId, row.agentName || row.agentId, c, { act: { agentId: row.agentId, contained: killed.has(row.agentId) } });
			if (row.app) link(b, touch(b, "app", row.app, row.app, c), agent, c);
			const gateway = touch(b, "gateway", "gateway", "gateway", c);
			link(b, agent, gateway, c);
			const tool = touch(b, "tool", row.tool || "", row.tool || "", c);
			link(b, gateway, tool, c);
		}
	}

	const nodes: LiveNode[] = Array.from(b.nodes.values()).map(({ suspiciousKind, unidentified, ...n }) => ({ ...n, ...(unidentified ? { unidentified: true } : {}), threat: threatOf(n.counts, suspiciousKind) }));
	// SHIELD: our networks — a client network the organization named, Shield360's own, or the viewer's (networks only: a country or a client type is many).
	if (ours && filters.group === "network") {
		for (const n of nodes) {
			if (n.kind !== "client" || !n.key || n.key === SLV_OTHER) continue;
			const mark = oursOf(n.key, ours);
			if (mark) n.ours = mark;
			if (isViewerIn(n.key, ours)) n.you = true;
		}
	}
	const edges: LiveEdge[] = Array.from(b.edges.values()).map((e) => ({ ...e, threat: threatOf(e.counts, b.suspiciousLinks.has(e.id)) }));
	return { nodes, edges, apps };
}

/** The map for one viewer, from the cached raw aggregate. Pure. */
export function composeLiveMap({ raw, filters, access, cachedSeconds, ours }: ComposeMapInput): LiveMapView {
	const seconds = Math.max(1, Math.round(raw.windowMs / 1000));
	const graph = buildLiveGraph(raw, filters, access, ours);
	let nodes = graph.nodes;
	let edges = graph.edges;
	const apps = graph.apps;

	// "Only threats": every link that carried threat traffic. A suspicious client
	// type and every flag ride along each hop of the request (above), so the
	// path past Edge (app, route, what it reached) stays.
	if (filters.threatsOnly) {
		edges = edges.filter((e) => e.threat !== "clean");
		const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
		nodes = nodes.filter((n) => linked.has(n.id) || n.threat !== "clean");
	}

	// SHIELD: expand others — an expanded kind draws up to SLV_EXPANDED_CAP nodes, and the global cap grows with it.
	const expand = filters.expand ?? [];
	const caps = { ...SLV_NODE_CAPS };
	for (const k of expand) caps[k] = Math.max(caps[k], SLV_EXPANDED_CAP);
	const folded = foldNodes(nodes, edges, caps, SLV_LIMITS.nodes + expand.length * SLV_EXPANDED_CAP);
	const finalEdges = folded.edges.map((e) => {
		const base = e.counts.requests || e.counts.findings;
		return {
			...e,
			perSecond: base / seconds,
			errorRate: e.counts.requests ? e.counts.errors / e.counts.requests : 0,
			blockRate: base ? e.counts.blocked / base : 0,
		};
	});

	// Counted before folding, over what the viewer sees: every client group and
	// every named app on the map (an app nobody could name is not an app).
	const totals = { ...ZERO_COUNTS, clients: 0, apps: 0 };
	for (const n of nodes) {
		if (n.kind === "client" || n.kind === "agent") addCounts(totals, n.counts);
		if (n.kind === "client") totals.clients += 1;
		if (n.kind === "app" && n.key) totals.apps += 1;
	}
	// RASP findings reach no client node: add them from the sinks.
	for (const n of nodes) if (n.kind === "sink" || n.kind === "outbound") totals.findings += n.counts.findings;

	const part = (rows: unknown[] | null, installed: boolean | undefined, allowed = true): LivePartState =>
		!allowed ? "denied" : rows === null ? "failed" : rows.length === 0 && installed === false ? "not_installed" : "ok";

	return {
		generatedAt: raw.at,
		windowSeconds: seconds,
		nodes: folded.nodes,
		edges: finalEdges,
		folded: folded.folded,
		totals,
		callouts: calloutsOf(raw, filters, access),
		parts: { edge: part(raw.edge, raw.setup?.edge), rasp: part(raw.rasp, raw.setup?.rasp), agents: part(raw.agents, raw.setup?.gateway, access.agents) },
		apps: Array.from(apps).sort(),
		filters,
		can: { act: access.act, cases: access.cases, contain: access.contain },
		cachedSeconds,
	};
}

/**
 * The plain sentences above the map: the biggest things happening now, each
 * pointing at the node it is about. At most four, the worst first.
 */
export function calloutsOf(raw: LiveMapRaw, filters: LiveMapFilters, access: LiveAccess): LiveCallout[] {
	const out: LiveCallout[] = [];
	if (!filters.actor) {
		const rasp = new Map<string, { app: string; attack: string; blocked: number; monitored: number }>();
		for (const r of raw.rasp ?? []) {
			if (filters.app && r.app !== filters.app) continue;
			const key = `${r.app}\u0001${r.attack}`;
			const g = rasp.get(key) ?? { app: r.app, attack: r.attack, blocked: 0, monitored: 0 };
			g.blocked += r.blocked;
			g.monitored += r.monitored;
			rasp.set(key, g);
		}
		for (const g of Array.from(rasp.values())) {
			if (g.monitored > 0) out.push({ id: `rasp_through:${g.app}:${g.attack}`, tone: "attack", nodeId: nodeId("app", g.app), kind: "rasp_through", count: g.monitored, subject: g.app, target: g.app, attack: g.attack });
			if (g.blocked > 0) out.push({ id: `rasp_blocked:${g.app}:${g.attack}`, tone: "blocked", nodeId: nodeId("app", g.app), kind: "rasp_blocked", count: g.blocked, subject: g.app, target: g.app, attack: g.attack });
		}
	}
	if (!filters.actor?.startsWith("agent:")) {
		const byClient = new Map<string, { through: number; blocked: number; traps: number; app: string }>();
		for (const r of raw.edge ?? []) {
			if (filters.app && r.app !== filters.app) continue;
			const key = clientKeyOf(r, filters.group);
			if (filters.actor && key !== filters.actor && r.network !== filters.actor) continue;
			const g = byClient.get(key) ?? { through: 0, blocked: 0, traps: 0, app: r.app };
			g.through += r.counts.attacks;
			g.blocked += r.counts.blocked;
			g.traps += r.counts.traps;
			byClient.set(key, g);
		}
		for (const [key, g] of Array.from(byClient.entries())) {
			const id = nodeId("client", key);
			if (g.through > 0) out.push({ id: `edge_through:${key}`, tone: "attack", nodeId: id, kind: "edge_through", count: g.through, subject: key, target: g.app });
			if (g.blocked > 0) out.push({ id: `edge_blocked:${key}`, tone: "blocked", nodeId: id, kind: "edge_blocked", count: g.blocked, subject: key, target: g.app });
			if (g.traps > 0) out.push({ id: `traps:${key}`, tone: "suspicious", nodeId: id, kind: "traps", count: g.traps, subject: key, target: g.app });
		}
	}
	if (access.agents && !filters.app) {
		const byAgent = new Map<string, { name: string; denied: number }>();
		for (const r of raw.agents ?? []) {
			if (filters.actor && filters.actor !== agentActor(r.agentId)) continue;
			const g = byAgent.get(r.agentId) ?? { name: r.agentName || r.agentId, denied: 0 };
			g.denied += r.denied;
			byAgent.set(r.agentId, g);
		}
		for (const [id, g] of Array.from(byAgent.entries())) if (g.denied > 0) out.push({ id: `agent_denied:${id}`, tone: "blocked", nodeId: nodeId("agent", id), kind: "agent_denied", count: g.denied, subject: g.name, target: "" });
	}
	const rank = (c: LiveCallout) => THREAT_RANK[c.tone] * 1e9 + c.count;
	return out.sort((a, b) => rank(b) - rank(a)).slice(0, 4);
}

// ------------------------------------------------------------------ layout (pure)

/**
 * A stable order for one column: nodes still on screen keep their place,
 * new ones go after them (alphabetically), and "others" stays last. A live
 * map that re-sorted by traffic every few seconds would jump.
 */
export function stableOrder(previous: readonly string[], ids: readonly string[]): string[] {
	const present = new Set(ids);
	const kept = previous.filter((id) => present.has(id));
	const seen = new Set(kept);
	const added = ids.filter((id) => !seen.has(id)).sort((a, b) => a.localeCompare(b));
	const all = [...kept, ...added];
	const isOther = (id: string) => id.endsWith(`:${SLV_OTHER}`);
	return [...all.filter((id) => !isOther(id)), ...all.filter(isOther)];
}

export type LaidOut = { id: string; x: number; y: number; column: number };

/** Where each node goes: columns left to right, rows in a stable order, each column centered. */
export function layoutLive(nodes: readonly LiveNode[], previous: Readonly<Record<number, readonly string[]>>, size: { width: number; rowHeight: number; nodeWidth: number; pad: number }) {
	const columns: Record<number, string[]> = {};
	for (let c = 0; c < LIVE_COLUMNS; c++) {
		// Within a column, kinds stay together: clients above agents, Edge above the gateway, apps above tools.
		const ids = nodes.filter((n) => LIVE_COLUMN[n.kind] === c).map((n) => n.id);
		const order = stableOrder(previous[c] ?? [], ids);
		const kinds = LIVE_NODE_KINDS.filter((k) => LIVE_COLUMN[k] === c);
		columns[c] = kinds.flatMap((k) => order.filter((id) => id.startsWith(`${k}:`)));
	}
	const rows = Math.max(1, ...Object.values(columns).map((ids) => ids.length));
	const height = size.pad * 2 + rows * size.rowHeight;
	const gap = (size.width - size.pad * 2 - size.nodeWidth) / Math.max(1, LIVE_COLUMNS - 1);
	const positions = new Map<string, LaidOut>();
	for (let c = 0; c < LIVE_COLUMNS; c++) {
		const ids = columns[c];
		const offset = (rows - ids.length) * (size.rowHeight / 2);
		ids.forEach((id, i) => positions.set(id, { id, column: c, x: size.pad + c * gap, y: size.pad + offset + i * size.rowHeight }));
	}
	return { positions, columns, height };
}

// ------------------------------------------------------------------ story (one node or edge, the last 15 minutes)

/** What a node or an edge narrows each source to. Every value is bound as a parameter, never spliced. */
export type StoryFilter = {
	edge: Partial<Record<"network" | "country" | "kind" | "instance" | "app" | "route", string>> | null;
	rasp: Partial<Record<"app" | "route" | "attackClass" | "dest", string>> | null;
	agents: Partial<Record<"agentId" | "tool", string>> | null;
};

const EDGE_KEYS = ["network", "country", "kind", "instance", "app", "route"] as const;

/** A node's (or two nodes', for an edge) narrowing. Null for an "others" node: it has no single value. */
export function storyFilterOf(ids: string[], group: ClientGrouping): StoryFilter | null {
	const f: StoryFilter = { edge: {}, rasp: {}, agents: {} };
	let edgeOk = true;
	let raspOk = true;
	let agentsOk = true;
	for (const id of ids) {
		const at = id.indexOf(":");
		const kind = id.slice(0, at) as LiveNodeKind;
		const key = id.slice(at + 1);
		if (key === SLV_OTHER || !(LIVE_NODE_KINDS as readonly string[]).includes(kind)) return null;
		switch (kind) {
			case "client":
				f.edge![group] = key;
				raspOk = false;
				agentsOk = false;
				break;
			case "edge":
				f.edge!.instance = key;
				raspOk = false;
				agentsOk = false;
				break;
			case "app":
				f.edge!.app = key;
				f.rasp!.app = key;
				agentsOk = false;
				break;
			case "route": {
				const [app, route] = key.split("\u0001");
				f.edge!.app = app ?? "";
				f.edge!.route = route ?? "";
				f.rasp!.app = app ?? "";
				f.rasp!.route = route ?? "";
				agentsOk = false;
				break;
			}
			case "sink":
				f.rasp!.attackClass = key;
				edgeOk = false;
				agentsOk = false;
				break;
			case "outbound":
				f.rasp!.dest = key;
				edgeOk = false;
				agentsOk = false;
				break;
			case "agent":
				f.agents!.agentId = key;
				edgeOk = false;
				raspOk = false;
				break;
			case "tool":
				f.agents!.tool = key;
				edgeOk = false;
				raspOk = false;
				break;
			case "gateway":
				edgeOk = false;
				raspOk = false;
				break;
		}
	}
	return { edge: edgeOk ? f.edge : null, rasp: raspOk ? f.rasp : null, agents: agentsOk ? f.agents : null };
}

/** The story filter from the query string (`node`, optionally `to`, and `group`), or why not. */
export function parseStoryParams(params: URLSearchParams): { ok: true; ids: string[]; filter: StoryFilter } | { ok: false; field: string } {
	const group = params.get("group") ?? "network";
	if (!isClientGrouping(group)) return { ok: false, field: "group" };
	const ids: string[] = [];
	for (const name of ["node", "to"] as const) {
		const raw = params.get(name);
		if (raw === null) {
			if (name === "node") return { ok: false, field: "node" };
			continue;
		}
		if (raw.length > 420 || /[\u0000\u0002-\u001f'"\\]/.test(raw) || !/^[a-z]+:/.test(raw)) return { ok: false, field: name };
		ids.push(raw);
	}
	const filter = storyFilterOf(ids, group);
	if (!filter) return { ok: false, field: "node" };
	for (const key of EDGE_KEYS) if (filter.edge && filter.edge[key] !== undefined && filter.edge[key]!.length > 200) return { ok: false, field: "node" };
	return { ok: true, ids, filter };
}

export type StoryBucket = { at: string; requests: number; blocked: number; attacks: number; findings: number; calls: number; denied: number };

export type LiveStory = {
	windowSeconds: number;
	buckets: StoryBucket[];
	totals: Omit<StoryBucket, "at">;
	parts: { edge: LivePartState | null; rasp: LivePartState | null; agents: LivePartState | null };
	/** The busiest minute and how it compares to the rest. */
	peak: { at: string; value: number; ratio: number } | null;
	cachedSeconds: number;
};

/** Minute buckets over the window, zero-filled, sources added together. */
export function storyBuckets(rows: { at: string | null; key: keyof Omit<StoryBucket, "at">; value: number }[], end: number, windowMs = SLV_STORY_WINDOW_MS): StoryBucket[] {
	const step = 60_000;
	const last = Math.floor(end / step) * step;
	const first = last - Math.round(windowMs / step - 1) * step;
	const buckets = new Map<number, StoryBucket>();
	for (let t = first; t <= last; t += step) buckets.set(t, { at: new Date(t).toISOString(), requests: 0, blocked: 0, attacks: 0, findings: 0, calls: 0, denied: 0 });
	for (const r of rows) {
		if (!r.at) continue;
		const t = Math.floor(Date.parse(r.at) / step) * step;
		const b = buckets.get(t);
		if (b) b[r.key] += r.value;
	}
	return Array.from(buckets.values());
}

/** The busiest minute against the average of the others ("4× usual"). Null when nothing happened. */
export function peakOf(buckets: StoryBucket[]): LiveStory["peak"] {
	const values = buckets.map((b) => b.requests + b.findings + b.calls);
	const max = Math.max(0, ...values);
	if (max <= 0) return null;
	const i = values.indexOf(max);
	const rest = values.filter((_, j) => j !== i);
	const avg = rest.length ? rest.reduce((a, b) => a + b, 0) / rest.length : 0;
	return { at: buckets[i].at, value: max, ratio: avg > 0 ? max / avg : 0 };
}

// ------------------------------------------------------------------ attack stream

export const STREAM_LAYERS = ["edge", "rasp", "agents", "rules"] as const;
export type StreamLayer = (typeof STREAM_LAYERS)[number];

export type StreamEvent = {
	/** Stable, so a row already on screen is never added twice. */
	id: string;
	at: string;
	layer: StreamLayer;
	threat: LiveThreat;
	/** A client network (or address, for those who may block), an agent's name, or a rule's target. */
	actor: string;
	/** What the filter and the actor view take: a network, `agent:<id>`, or "". */
	actorKey: string;
	app: string;
	route: string;
	/** What happened, as labels: Edge rules, a RASP attack type, a tool and why it was denied, a rule's outcome. */
	what: string[];
	count: number;
	traceId?: string;
};

export type StreamRaw = { at: string; edge: Record<string, unknown>[] | null; rasp: Record<string, unknown>[] | null; agents: Record<string, unknown>[] | null; rules: Record<string, unknown>[] | null };

export type StreamView = { generatedAt: string; events: StreamEvent[]; parts: Record<StreamLayer, LivePartState>; cachedSeconds: number; windowSeconds: number };

export function parseSince(value: string | null, now: number): Date | null | "invalid" {
	if (value === null || value === "") return null;
	if (value.length > 40) return "invalid";
	const t = Date.parse(value);
	if (Number.isNaN(t)) return "invalid";
	return new Date(Math.max(t, now - SLV_WINDOW_MS));
}
