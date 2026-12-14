import { maskTarget } from "@/lib/platform/response-rules/judge";
import { suspiciousClient } from "@/lib/security/crawlers/catalog";
import { edgeCategoryOf, EDGE_RULES_OF } from "@/lib/security/runtime-events/shared";
import { composeFlows, type DetailFlows } from "@/lib/security/live/flows";
import { SLV_OTHER, SLV_STORY_WINDOW_MS, sinkClassOf, type LiveAccess, type LiveNodeKind, type LivePartState, type LiveThreat, type SinkClass, type StoryFilter } from "@/lib/security/live/shared";

// SHIELD: live connection map — a node's (or a link's) detail panel: what
// kind of traffic it is, why it was flagged, what was captured and what
// happened next in the app. Pure: built per viewer from one cached raw read
// (read.ts: readDetail). Full client addresses only for viewers who may see
// them (the same rule as the attack stream); everyone else gets the masked
// form. Paths are the first segment Edge records, never the query string.

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const num = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

export const DETAIL_NODE_KINDS = ["client", "edge", "app", "route", "sink", "outbound", "agent", "tool", "gateway"] as const;

/** What the detail read narrows to, and which parts it reads. */
export type DetailRaw = {
	at: string;
	/** Facet rows (edgeDetailQuery); undefined: not this node's part; null: the read failed. */
	edgeFacets?: Row[] | null;
	edgeRecent?: Row[] | null;
	rasp?: Row[] | null;
	agents?: Row[] | null;
	/** App or route nodes: the app's saved runtime protection settings (null: none saved). */
	protection?: { enabled: boolean; mode: string; killSwitch: boolean } | null;
	/** Whether RASP was narrowed to the client's own traces (no RASP filter of its own). */
	raspByTrace?: boolean;
	/** The app's own server spans in the traces of the newest Edge requests (appSpansQuery). */
	appSpans?: Row[] | null;
	/** An Edge instance's sampled network-firewall flows (netfwDetailQuery). */
	netfw?: Row[] | null;
	/** SHIELD: network flows — an Edge instance's sampled IDS and DNS records (edgeFlowsDetailQuery). */
	flows?: Row[] | null;
};

export type DetailFacet = { value: string; requests: number; blocked: number; attacks: number; errors: number; p95Ms: number | null };
export type DetailRequest = {
	at: string;
	traceId: string;
	spanId: string;
	method: string;
	/** The first path segment Edge records ("/wp-admin"); never the query string. */
	path: string;
	status: number;
	decision: "blocked" | "challenged" | "flagged" | "allowed";
	threat: LiveThreat;
	rules: string[];
	attacks: string[];
	wafRules: string[];
	route: string;
	app: string;
	/** A full address only for viewers who may see one; else the network or the masked address. */
	client: string;
	kind: string;
	country: string;
	/** Edge's request id: the id the app's log lines carry (shield360.edge.request_id). */
	requestId: string;
	/** The User-Agent, at most 256 characters as Edge records it. */
	userAgent: string;
	/** Request and response body sizes in bytes; null when Edge did not record them (older Edge). */
	reqBytes: number | null;
	respBytes: number | null;
	/** The app's own server span for this request (same trace), when it reports one. */
	appSpan: { service: string; route: string; status: number; ms: number } | null;
};
export type DetailAgentCall = { id: string; at: string; agentId: string; agent: string; tool: string; status: string; reasons: string[] };
export type DetailAppService = { service: string; requests: number; errors: number; p95Ms: number | null; routes: string[] };
export type DetailFlowGroup = { value: string; flows: number; denied: number };
export type DetailReason = { kind: "waf" | "decoy" | "ratelimit" | "reputation" | "bots" | "access" | "client_kind" | "other"; key: string; count: number };
export type DetailRaspRow = { attack: string; sinkClass: SinkClass; route: string; app: string; dest: string; blocked: number; monitored: number };

export type LiveDetail = {
	windowSeconds: number;
	edge: {
		state: LivePartState;
		totals: { requests: number; blocked: number; attacks: number; errors: number; challenged: number; flagged: number };
		routes: (DetailFacet & { route: string; app: string })[];
		paths: DetailFacet[];
		methods: DetailFacet[];
		statuses: DetailFacet[];
		networks: DetailFacet[];
		countries: DetailFacet[];
		owners: DetailFacet[];
		kinds: DetailFacet[];
		bots: DetailFacet[];
		instances: DetailFacet[];
		rules: (DetailFacet & { category: string })[];
		wafAttacks: DetailFacet[];
		wafRules: DetailFacet[];
		modes: { route: string; mode: string }[];
		/** User agents, top 8 (Edge records at most 256 characters of each). */
		userAgents: DetailFacet[];
		/** Body sizes over the window; null when Edge recorded none (older Edge). */
		sizes: { requestBytes: number; responseBytes: number; requestP95: number; responseP95: number } | null;
		recent: DetailRequest[];
	} | null;
	/** The app's own server spans for the newest Edge requests (same traces): which app answered, how. */
	app: { state: LivePartState; traced: number; of: number; services: DetailAppService[] } | null;
	/** An Edge instance's sampled network-firewall flows: the top denied sources and ports. */
	firewall: { state: LivePartState; flows: number; denied: number; sources: DetailFlowGroup[]; ports: DetailFlowGroup[] } | null;
	/** SHIELD: network flows — which inside address talked to which outside name or address (sampled IDS and DNS records). */
	flows?: DetailFlows | null;
	rasp: { state: LivePartState; byTrace: boolean; total: number; blocked: number; monitored: number; rows: DetailRaspRow[]; byClass: { sinkClass: SinkClass; blocked: number; monitored: number }[] } | null;
	agents: {
		state: LivePartState;
		calls: number;
		denied: number;
		waiting: number;
		failed: number;
		tools: { value: string; calls: number; denied: number }[];
		/** SHIELD: drill-down — `id` is the agent's id, for its actor view. */
		agents: { value: string; calls: number; denied: number; id?: string }[];
		reasons: { value: string; count: number }[];
		/** SHIELD: drill-down — the newest calls themselves (never their arguments), so a tool or reason opens the calls it counts. */
		recent?: DetailAgentCall[];
	} | null;
	protection: { state: "saved" | "none"; enabled: boolean; mode: string; killSwitch: boolean } | null;
	/** Why it was flagged, worst first: Edge rule groups, WAF attack types and the client type. */
	reasons: DetailReason[];
	/** Plain notes on what is missing: each names what would fill it. */
	notes: ("edge_upgrade" | "no_edge" | "no_sdk" | "no_app_spans" | "agents_denied")[];
	cachedSeconds: number;
};

// SHIELD: crawler handling — a verified crawler is clean, a spoofed one suspicious (lib/security/crawlers/catalog.ts).
const isSuspiciousKind = (kind: string) => suspiciousClient(kind);
const CHALLENGES = new Set(["challenge.issued", "challenge.required", "access.challenge"]);

/** An Edge request's decision: Edge answered it (blocked or challenged), flagged it and passed it on, or passed it clean. */
export function requestDecision(findings: string[], answered: boolean): DetailRequest["decision"] {
	if (!findings.length) return "allowed";
	if (answered) return findings.some((f) => CHALLENGES.has(f)) ? "challenged" : "blocked";
	return "flagged";
}

const isWaf = (rule: string) => rule.startsWith("waf.") && rule !== "waf.failed";
function threatOfRequest(findings: string[], answered: boolean, kind: string): LiveThreat {
	if (!findings.length) return isSuspiciousKind(kind) ? "suspicious" : "clean";
	if (answered) return "blocked";
	return findings.some(isWaf) ? "attack" : "suspicious";
}

function isoOf(value: unknown): string | null {
	const text = str(value);
	if (!text || text.startsWith("1970")) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}${/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"}`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const reasonKindOf = (rule: string): DetailReason["kind"] => {
	const cat = edgeCategoryOf(rule);
	if (!EDGE_RULES_OF[cat]?.includes(rule) && !rule.startsWith("waf.")) return "other";
	return cat === "waf" || cat === "decoy" || cat === "ratelimit" || cat === "reputation" || cat === "bots" || cat === "access" ? cat : "other";
};

const toFacet = (r: Row): DetailFacet => {
	const p95 = Number(r.p95_ms);
	return { value: str(r.value), requests: num(r.requests), blocked: num(r.blocked), attacks: num(r.attacks), errors: num(r.errors), p95Ms: Number.isFinite(p95) && p95 > 0 ? p95 : null };
};

const state = (v: unknown[] | null | undefined): LivePartState => (v === null ? "failed" : "ok");

/** A recorded body size, or null when the request predates Edge recording sizes (no user agent or request id either). */
const sizeOf = (v: unknown, ua: unknown, rid: unknown): number | null => {
	if (str(v) === "" || (num(v) === 0 && !str(ua) && !str(rid))) return null;
	return num(v);
};

const p95 = (values: number[]): number | null => {
	const xs = values.filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
	return xs.length ? xs[Math.min(xs.length - 1, Math.ceil(xs.length * 0.95) - 1)] : null;
};

/** A node's (or link's) detail for one viewer. Pure. */
export function composeDetail(raw: DetailRaw, access: LiveAccess, cachedSeconds: number, windowSeconds: number = SLV_STORY_WINDOW_MS / 1000): LiveDetail {
	const notes: LiveDetail["notes"] = [];
	const reasons = new Map<string, DetailReason>();
	const addReason = (kind: DetailReason["kind"], key: string, count: number) => {
		if (!key || count <= 0) return;
		const id = `${kind}:${key}`;
		const r = reasons.get(id) ?? { kind, key, count: 0 };
		r.count += count;
		reasons.set(id, r);
	};

	// The app's own server span per trace (the newest when a trace has several).
	const appByTrace = new Map<string, Row>();
	for (const r of raw.appSpans ?? []) if (str(r.trace_id) && !appByTrace.has(str(r.trace_id))) appByTrace.set(str(r.trace_id), r);

	let edge: LiveDetail["edge"] = null;
	if (raw.edgeFacets !== undefined || raw.edgeRecent !== undefined) {
		const of = (facet: string) => (raw.edgeFacets ?? []).filter((r) => str(r.facet) === facet).map(toFacet);
		const allRow = (raw.edgeFacets ?? []).find((r) => str(r.facet) === "all");
		const all = allRow ? toFacet(allRow) : undefined;
		const rules = of("rule").map((f) => ({ ...f, category: edgeCategoryOf(f.value) }));
		const wafAttacks = of("attack");
		const kinds = of("kind");
		const recent: DetailRequest[] = [];
		for (const r of raw.edgeRecent ?? []) {
			const at = isoOf(r.time);
			if (!at) continue;
			const findings = strs(r.findings);
			const answered = str(r.answered) === "true";
			const ip = str(r.ip);
			const network = str(r.network);
			const span = appByTrace.get(str(r.trace_id));
			recent.push({
				at,
				traceId: str(r.trace_id),
				spanId: str(r.span_id),
				method: str(r.method),
				path: str(r.path),
				status: num(r.status),
				decision: requestDecision(findings, answered),
				threat: threatOfRequest(findings, answered, str(r.kind)),
				rules: Array.from(new Set(findings)),
				attacks: strs(r.attacks),
				wafRules: strs(r.waf_rules),
				route: str(r.route),
				app: str(r.app),
				client: access.clientIps && ip ? ip : network || (ip ? maskTarget("client_ip", ip) : ""),
				kind: str(r.kind),
				country: str(r.country),
				requestId: str(r.request_id),
				userAgent: str(r.user_agent).slice(0, 256),
				reqBytes: sizeOf(r.req_bytes, r.user_agent, r.request_id),
				respBytes: sizeOf(r.resp_bytes, r.user_agent, r.request_id),
				appSpan: span ? { service: str(span.service), route: str(span.route), status: num(span.status), ms: num(span.ms) } : null,
			});
		}
		const challenged = rules.filter((f) => CHALLENGES.has(f.value)).reduce((a, f) => a + f.requests, 0);
		edge = {
			state: raw.edgeFacets === null || raw.edgeRecent === null ? "failed" : "ok",
			totals: { requests: all?.requests ?? 0, blocked: all?.blocked ?? 0, attacks: all?.attacks ?? 0, errors: all?.errors ?? 0, challenged, flagged: allRow ? num(allRow.flagged) : 0 },
			routes: of("route").map((f) => {
				const [route, app] = f.value.split("\u0001");
				return { ...f, route: route ?? "", app: app ?? "" };
			}),
			paths: of("path"),
			methods: of("method"),
			statuses: of("status"),
			// Networks are what the map itself shows every viewer; never a full address.
			networks: of("network"),
			countries: of("country"),
			owners: of("asorg"),
			kinds,
			bots: of("bot"),
			instances: of("instance"),
			rules,
			wafAttacks,
			wafRules: of("wafrule"),
			modes: of("mode")
				.map((f) => {
					const [route, mode] = f.value.split("\u0001");
					return { route: route ?? "", mode: mode ?? "" };
				})
				.filter((x) => x.mode),
			userAgents: of("ua").map((f) => ({ ...f, value: f.value.slice(0, 256) })),
			sizes:
				allRow && num(allRow.sized) > 0
					? { requestBytes: num(allRow.req_bytes), responseBytes: num(allRow.resp_bytes), requestP95: num(allRow.req_p95), responseP95: num(allRow.resp_p95) }
					: null,
			recent,
		};
		for (const f of rules) addReason(reasonKindOf(f.value), f.value, f.requests);
		for (const f of wafAttacks) addReason("waf", `attack:${f.value}`, f.requests);
		for (const f of kinds) if (isSuspiciousKind(f.value)) addReason("client_kind", f.value, f.requests);
		// An Edge older than request correlation records neither user agents nor sizes.
		if (edge.totals.requests > 0 && !edge.sizes && !edge.userAgents.length) notes.push("edge_upgrade");
		if (edge.state === "ok" && edge.totals.requests === 0 && !recent.length) notes.push("no_edge");
	}

	let app: LiveDetail["app"] = null;
	if (raw.appSpans !== undefined) {
		const services = new Map<string, { service: string; requests: number; errors: number; ms: number[]; routes: Set<string> }>();
		for (const r of Array.from(appByTrace.values())) {
			const service = str(r.service);
			if (!service) continue;
			const g = services.get(service) ?? { service, requests: 0, errors: 0, ms: [], routes: new Set<string>() };
			g.requests += 1;
			if (num(r.status) >= 500) g.errors += 1;
			g.ms.push(num(r.ms));
			if (str(r.route)) g.routes.add(str(r.route));
			services.set(service, g);
		}
		const traced = (raw.edgeRecent ?? []).filter((r) => appByTrace.has(str(r.trace_id))).length;
		app = {
			state: state(raw.appSpans),
			traced,
			of: (raw.edgeRecent ?? []).length,
			services: Array.from(services.values())
				.sort((a, b) => b.requests - a.requests)
				.slice(0, 8)
				.map((g) => ({ service: g.service, requests: g.requests, errors: g.errors, p95Ms: p95(g.ms), routes: Array.from(g.routes).slice(0, 5) })),
		};
		if (app.state === "ok" && app.of > 0 && app.traced === 0) notes.push("no_app_spans");
	}

	let firewall: LiveDetail["firewall"] = null;
	if (raw.netfw !== undefined) {
		const sources = new Map<string, DetailFlowGroup>();
		const ports = new Map<string, DetailFlowGroup>();
		let flows = 0;
		let denied = 0;
		for (const r of raw.netfw ?? []) {
			const count = num(r.flows);
			const isDenied = str(r.decision) === "blocked";
			flows += count;
			if (isDenied) denied += count;
			const ip = str(r.ip);
			// Full addresses only for viewers who may see them; else the network (the map's own label).
			const source = access.clientIps && ip ? ip : str(r.network) || (ip ? maskTarget("client_ip", ip) : "");
			const port = str(r.port) ? `${str(r.protocol) || "?"}/${str(r.port)}` : "";
			for (const [map, key] of [
				[sources, source],
				[ports, port],
			] as const) {
				if (!key) continue;
				const g = map.get(key) ?? { value: key, flows: 0, denied: 0 };
				g.flows += count;
				if (isDenied) g.denied += count;
				map.set(key, g);
			}
		}
		const top = (m: Map<string, DetailFlowGroup>) =>
			Array.from(m.values())
				.sort((a, b) => b.denied - a.denied || b.flows - a.flows || a.value.localeCompare(b.value))
				.slice(0, 8);
		firewall = { state: state(raw.netfw), flows, denied, sources: top(sources), ports: top(ports) };
	}

	const flows = raw.flows !== undefined ? composeFlows(raw.flows, access) : null;

	let rasp: LiveDetail["rasp"] = null;
	if (raw.rasp !== undefined) {
		const rows: DetailRaspRow[] = [];
		const merged = new Map<string, DetailRaspRow>();
		for (const r of raw.rasp ?? []) {
			const attack = str(r.attack);
			const key = [attack, str(r.route), str(r.app), str(r.dest)].join("\u0001");
			const row = merged.get(key) ?? { attack, sinkClass: sinkClassOf(attack), route: str(r.route), app: str(r.app), dest: str(r.dest), blocked: 0, monitored: 0 };
			if (str(r.decision) === "blocked") row.blocked += num(r.count);
			else row.monitored += num(r.count);
			merged.set(key, row);
		}
		rows.push(...Array.from(merged.values()).sort((a, b) => b.blocked + b.monitored - (a.blocked + a.monitored)));
		const byClass = new Map<SinkClass, { sinkClass: SinkClass; blocked: number; monitored: number }>();
		for (const r of rows) {
			const c = byClass.get(r.sinkClass) ?? { sinkClass: r.sinkClass, blocked: 0, monitored: 0 };
			c.blocked += r.blocked;
			c.monitored += r.monitored;
			byClass.set(r.sinkClass, c);
		}
		const blocked = rows.reduce((a, r) => a + r.blocked, 0);
		const monitored = rows.reduce((a, r) => a + r.monitored, 0);
		rasp = { state: state(raw.rasp), byTrace: !!raw.raspByTrace, total: blocked + monitored, blocked, monitored, rows: rows.slice(0, 20), byClass: Array.from(byClass.values()) };
	}

	let protection: LiveDetail["protection"] = null;
	if (raw.protection !== undefined) {
		protection = raw.protection ? { state: "saved", ...raw.protection } : { state: "none", enabled: false, mode: "", killSwitch: false };
		// No settings saved and no findings: the app is not running the SDK (or not reporting).
		if (!raw.protection && (!rasp || rasp.total === 0)) notes.push("no_sdk");
	}

	let agents: LiveDetail["agents"] = null;
	if (raw.agents !== undefined) {
		if (!access.agents) notes.push("agents_denied");
		else {
			const tools = new Map<string, { value: string; calls: number; denied: number }>();
			const names = new Map<string, { value: string; calls: number; denied: number; id?: string }>();
			const recent: DetailAgentCall[] = [];
			const why = new Map<string, number>();
			let calls = 0;
			let denied = 0;
			let waiting = 0;
			let failed = 0;
			for (const r of raw.agents ?? []) {
				const status = str(r.status);
				const isDenied = status === "denied";
				calls += 1;
				if (isDenied) denied += 1;
				if (status === "awaiting_approval") waiting += 1;
				if (status === "failed") failed += 1;
				for (const [map, key] of [
					[tools, str(r.tool)],
					[names, str(r.agentName) || str(r.agentId)],
				] as const) {
					if (!key) continue;
					const g = map.get(key) ?? { value: key, calls: 0, denied: 0 };
					g.calls += 1;
					if (isDenied) g.denied += 1;
					map.set(key, g);
				}
				for (const code of strs(r.reasonCodes)) why.set(code, (why.get(code) ?? 0) + 1);
				const named = names.get(str(r.agentName) || str(r.agentId));
				if (named && str(r.agentId)) named.id = str(r.agentId);
				if (recent.length < 20) recent.push({ id: str(r.id), at: r.createdAt instanceof Date ? r.createdAt.toISOString() : (isoOf(r.createdAt) ?? ""), agentId: str(r.agentId), agent: str(r.agentName) || str(r.agentId), tool: str(r.tool), status, reasons: strs(r.reasonCodes) });
			}
			const top = <T extends { calls: number }>(m: Map<string, T>) => Array.from(m.values()).sort((a, b) => b.calls - a.calls).slice(0, 8);
			agents = {
				state: state(raw.agents),
				calls,
				denied,
				waiting,
				failed,
				tools: top(tools),
				agents: top(names),
				reasons: Array.from(why.entries())
					.map(([value, count]) => ({ value, count }))
					.sort((a, b) => b.count - a.count)
					.slice(0, 8),
				recent,
			};
		}
	}

	const order: Record<DetailReason["kind"], number> = { waf: 0, decoy: 1, reputation: 2, ratelimit: 3, access: 4, bots: 5, client_kind: 6, other: 7 };
	return {
		windowSeconds,
		edge,
		app,
		firewall,
		flows,
		rasp,
		agents,
		protection,
		reasons: Array.from(reasons.values())
			.sort((a, b) => order[a.kind] - order[b.kind] || b.count - a.count)
			.slice(0, 12),
		notes,
		cachedSeconds,
	};
}

/** The node kind of a map node id, or null for an "others" node or a malformed id. */
export function detailKindOf(id: string): LiveNodeKind | null {
	const at = id.indexOf(":");
	const kind = id.slice(0, at);
	const key = id.slice(at + 1);
	if (at < 1 || key === SLV_OTHER || !(DETAIL_NODE_KINDS as readonly string[]).includes(kind)) return null;
	return kind as LiveNodeKind;
}

/** Whether a story filter reaches only agents (needs the agent read permission). */
export const agentsOnly = (f: StoryFilter) => !!f.agents && !f.edge && !f.rasp;
