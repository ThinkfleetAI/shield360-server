import { suspiciousClient } from "@/lib/security/crawlers/catalog";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { EDGE_RULES_OF } from "@/lib/security/runtime-events/shared";
import type { ActorRaw, StoryRaw } from "@/lib/security/live/read";
import {
	addCounts,
	foldNodes,
	peakOf,
	routeKey,
	sinkClassOf,
	SLV_ACTOR_WINDOW_MS,
	SLV_LIMITS,
	SLV_STORY_WINDOW_MS,
	SLV_WINDOW_MS,
	storyBuckets,
	threatOf,
	ZERO_COUNTS,
	type LiveAccess,
	type LiveCounts,
	type LiveEdge,
	type LiveNode,
	type LiveNodeKind,
	type LivePartState,
	type LiveStory,
	type LiveThreat,
	type StreamEvent,
	type StreamLayer,
	type StreamRaw,
	type StreamView,
} from "@/lib/security/live/shared";

// SHIELD: live security views — the answers of the stream, story and actor
// routes for one viewer, built from the cached raw reads (read.ts). Pure:
// what a viewer may see is decided here, per request, after the cache.
// Full client addresses only for viewers who may block them; agents only for
// viewers who may read agents.

type Row = Record<string, unknown>;
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

function isoOf(value: unknown): string | null {
	const text = str(value);
	if (!text || text.startsWith("1970")) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}${/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"}`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const TRAPS: readonly string[] = EDGE_RULES_OF.decoy;
const isWaf = (rule: string) => rule.startsWith("waf.") && rule !== "waf.failed";

/** An Edge request's threat from its findings and whether Edge answered it. */
export function edgeRequestThreat(findings: string[], answered: boolean, kind = ""): LiveThreat {
	// SHIELD: crawler handling — a verified crawler is clean, a spoofed one suspicious.
	if (!findings.length) return suspiciousClient(kind) ? "suspicious" : "clean";
	if (answered) return "blocked";
	return findings.some(isWaf) ? "attack" : "suspicious";
}

// ------------------------------------------------------------------ stream

export function composeStream(raw: StreamRaw, access: LiveAccess, since: Date | null, cachedSeconds: number): StreamView {
	const events: StreamEvent[] = [];
	for (const r of raw.edge ?? []) {
		const at = isoOf(r.time);
		if (!at) continue;
		const network = str(r.network);
		const ip = str(r.ip);
		const findings = strs(r.findings);
		events.push({
			id: `edge:${str(r.trace_id)}:${at}`,
			at,
			layer: "edge",
			threat: edgeRequestThreat(findings, str(r.answered) === "true", str(r.kind)),
			actor: access.clientIps && ip ? ip : network || (ip ? maskTarget("client_ip", ip) : ""),
			actorKey: network,
			app: str(r.app),
			route: str(r.route),
			what: Array.from(new Set(findings)),
			count: 1,
			traceId: str(r.trace_id) || undefined,
		});
	}
	for (const r of raw.rasp ?? []) {
		const at = isoOf(r.occurred);
		if (!at) continue;
		events.push({
			id: `rasp:${str(r.event_id)}`,
			at,
			layer: "rasp",
			threat: str(r.decision) === "blocked" ? "blocked" : "attack",
			actor: "",
			actorKey: "",
			app: str(r.app),
			route: str(r.route),
			what: [str(r.attack)].filter(Boolean),
			count: Math.max(1, n(r.count)),
			traceId: str(r.trace_id) || undefined,
		});
	}
	if (access.agents) {
		for (const r of raw.agents ?? []) {
			const at = isoOf(r.createdAt);
			if (!at) continue;
			const status = str(r.status);
			events.push({
				id: `agents:${str(r.id)}`,
				at,
				layer: "agents",
				threat: status === "denied" ? "blocked" : "suspicious",
				actor: str(r.agentName) || str(r.agentId),
				actorKey: `agent:${str(r.agentId)}`,
				app: "",
				route: str(r.tool),
				what: [status, ...strs(r.reasonCodes).slice(0, 3)],
				count: 1,
			});
		}
	}
	for (const r of raw.rules ?? []) {
		const at = isoOf(r.createdAt);
		if (!at) continue;
		const outcome = str(r.outcome);
		const kind = str(r.targetKind);
		const target = str(r.target);
		const shown = access.clientIps || kind !== "client_ip" ? target : maskTarget("client_ip", target);
		events.push({
			id: `rules:${str(r.id)}`,
			at,
			layer: "rules",
			threat: outcome === "blocked" || outcome === "challenged" ? "blocked" : outcome === "pending_approval" || outcome === "alerted" ? "suspicious" : "clean",
			actor: kind === "agent_key" ? maskTarget("agent_key", target) : shown,
			actorKey: kind === "client_ip" ? maskTarget("client_ip", target) : "",
			app: "",
			route: str(r.ruleName),
			what: [outcome],
			count: 1,
		});
	}
	const floor = since ? since.getTime() : 0;
	const sorted = events
		.filter((e) => Date.parse(e.at) > floor)
		.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id))
		.slice(0, SLV_LIMITS.stream);
	const state = (rows: unknown[] | null, allowed = true): LivePartState => (!allowed ? "denied" : rows === null ? "failed" : "ok");
	return {
		generatedAt: raw.at,
		events: sorted,
		parts: { edge: state(raw.edge), rasp: state(raw.rasp), agents: state(raw.agents, access.agents), rules: state(raw.rules) } as Record<StreamLayer, LivePartState>,
		cachedSeconds,
		windowSeconds: SLV_WINDOW_MS / 1000,
	};
}

// ------------------------------------------------------------------ story

export function composeStory(raw: StoryRaw, cachedSeconds: number): LiveStory {
	const buckets = storyBuckets(raw.rows, Date.parse(raw.at), SLV_STORY_WINDOW_MS);
	const totals = buckets.reduce(
		(s, b) => ({ requests: s.requests + b.requests, blocked: s.blocked + b.blocked, attacks: s.attacks + b.attacks, findings: s.findings + b.findings, calls: s.calls + b.calls, denied: s.denied + b.denied }),
		{ requests: 0, blocked: 0, attacks: 0, findings: 0, calls: 0, denied: 0 }
	);
	const state = (v: boolean | null): LivePartState | null => (v === null ? null : v ? "ok" : "failed");
	return { windowSeconds: SLV_STORY_WINDOW_MS / 1000, buckets, totals, parts: { edge: state(raw.parts.edge), rasp: state(raw.parts.rasp), agents: state(raw.parts.agents) }, peak: peakOf(buckets), cachedSeconds };
}

// ------------------------------------------------------------------ actor

export type ActorTimelineItem = {
	id: string;
	at: string;
	layer: StreamLayer | "traps";
	threat: LiveThreat;
	/** What happened, as labels (rules, attack types, a tool, an outcome). */
	what: string[];
	app: string;
	route: string;
	detail: string;
	traceId?: string;
};

export type ActorNext = { id: "block" | "contain" | "case" | "rasp_block" | "watch" | "nothing" | "already_blocked" | "already_contained"; app?: string };

export type ActorView = {
	kind: "network" | "ip" | "agent";
	/** As this viewer may see it. */
	actor: string;
	/** Who the actor is: client kind and country, or an agent's name. */
	identity: { kind: string; country: string; name: string };
	windowSeconds: number;
	generatedAt: string;
	/** Nothing at all was found for the actor in the window. */
	found: boolean;
	summary: { requests: number; blocked: number; through: number; traps: number; findings: number; findingsBlocked: number; calls: number; denied: number; apps: string[]; routes: number };
	timeline: ActorTimelineItem[];
	graph: { nodes: LiveNode[]; edges: LiveEdge[] };
	rules: { id: string; at: string; outcome: string; ruleName: string; target: string; decidedBy: string; expiresAt: string | null }[];
	next: ActorNext[];
	/** What the side actions act on. */
	act: { blockTarget: string | null; agentId: string | null; contained: boolean; blockedUntil: string | null };
	parts: { edge: LivePartState; rasp: LivePartState; rules: LivePartState; agent: LivePartState };
	can: { act: boolean; cases: boolean; contain: boolean };
	cachedSeconds: number;
};

const g = () => ({ nodes: new Map<string, LiveNode>(), edges: new Map<string, LiveEdge>() });
function put(b: ReturnType<typeof g>, kind: LiveNodeKind, key: string, label: string, c: LiveCounts, detail?: string) {
	const id = `${kind}:${key}`;
	const node = b.nodes.get(id) ?? { id, kind, key, label, detail, counts: { ...ZERO_COUNTS }, threat: "clean" as LiveThreat };
	addCounts(node.counts, c);
	node.threat = threatOf(node.counts);
	b.nodes.set(id, node);
	return id;
}
function wire(b: ReturnType<typeof g>, from: string, to: string, c: LiveCounts) {
	const id = `${from}>${to}`;
	const e = b.edges.get(id) ?? { id, from, to, counts: { ...ZERO_COUNTS }, threat: "clean" as LiveThreat, perSecond: 0, errorRate: 0, blockRate: 0 };
	addCounts(e.counts, c);
	e.threat = threatOf(e.counts);
	b.edges.set(id, e);
}

export function composeActor(raw: ActorRaw, access: LiveAccess, cachedSeconds: number): ActorView {
	const seconds = SLV_ACTOR_WINDOW_MS / 1000;
	const can = { act: access.act, cases: access.cases, contain: access.contain };
	const timeline: ActorTimelineItem[] = [];
	const b = g();
	const summary: ActorView["summary"] = { requests: 0, blocked: 0, through: 0, traps: 0, findings: 0, findingsBlocked: 0, calls: 0, denied: 0, apps: [], routes: 0 };
	const apps = new Set<string>();
	const routes = new Set<string>();
	const next: ActorNext[] = [];

	if (raw.kind === "agent") {
		const agent = raw.agent;
		const name = agent?.name ?? raw.value;
		const root = put(b, "agent", raw.value, name, ZERO_COUNTS);
		for (const c of agent?.calls ?? []) {
			const at = isoOf(c.createdAt);
			if (!at) continue;
			const status = str(c.status);
			const counts: LiveCounts = { ...ZERO_COUNTS, requests: 1, blocked: status === "denied" ? 1 : 0, errors: status === "failed" ? 1 : 0, flagged: status === "awaiting_approval" ? 1 : 0 };
			summary.calls += 1;
			if (status === "denied") summary.denied += 1;
			addCounts(b.nodes.get(root)!.counts, counts);
			const gw = put(b, "gateway", "gateway", "gateway", counts);
			wire(b, root, gw, counts);
			const tool = put(b, "tool", str(c.tool), str(c.tool), counts);
			wire(b, gw, tool, counts);
			timeline.push({
				id: `agents:${str(c.id)}`,
				at,
				layer: "agents",
				threat: status === "denied" ? "blocked" : status === "awaiting_approval" || status === "failed" ? "suspicious" : "clean",
				what: [status, ...strs(c.reasonCodes).slice(0, 3)],
				app: "",
				route: str(c.tool),
				detail: [str(c.action), str(c.resourceKind)].filter(Boolean).join(" · "),
			});
		}
		b.nodes.get(root)!.threat = threatOf(b.nodes.get(root)!.counts);
		const contained = !!agent?.killed;
		if (contained) next.push({ id: "already_contained" });
		else if (summary.denied >= 3) next.push({ id: "contain" });
		if (summary.denied > 0 || summary.calls > 0) next.push({ id: "case" });
		if (!next.length) next.push({ id: "nothing" });
		const folded = foldNodes(Array.from(b.nodes.values()), Array.from(b.edges.values()));
		return {
			kind: "agent",
			actor: name,
			identity: { kind: "agent", country: "", name },
			windowSeconds: seconds,
			generatedAt: raw.at,
			found: !!agent && summary.calls > 0,
			summary,
			timeline: timeline.sort((x, y) => y.at.localeCompare(x.at)).slice(0, SLV_LIMITS.actorTimeline),
			graph: { nodes: folded.nodes, edges: folded.edges.map((e) => ({ ...e, perSecond: e.counts.requests / seconds })) },
			rules: [],
			next: access.agents ? next : [],
			act: { blockTarget: null, agentId: agent ? raw.value : null, contained, blockedUntil: null },
			parts: { edge: "ok", rasp: "ok", rules: "ok", agent: !access.agents ? "denied" : agent === null ? "failed" : "ok" },
			can,
			cachedSeconds,
		};
	}

	// A client: its requests through Edge, what RASP found in the same traces, and what response rules did.
	const first = raw.edge?.[0];
	const network = raw.kind === "network" ? raw.value : str(first?.network) || maskTarget("client_ip", raw.value);
	const shown = raw.kind === "ip" && !access.clientIps ? maskTarget("client_ip", raw.value) : raw.value;
	const root = put(b, "client", shown, shown, ZERO_COUNTS, str(first?.country) || undefined);
	for (const r of raw.edge ?? []) {
		const at = isoOf(r.time);
		if (!at) continue;
		const findings = strs(r.findings);
		const answered = str(r.answered) === "true";
		const threat = edgeRequestThreat(findings, answered);
		const traps = findings.some((f) => TRAPS.includes(f)) ? 1 : 0;
		const counts: LiveCounts = {
			...ZERO_COUNTS,
			requests: 1,
			errors: n(r.status) >= 500 ? 1 : 0,
			blocked: threat === "blocked" ? 1 : 0,
			attacks: threat === "attack" ? 1 : 0,
			flagged: findings.length ? 1 : 0,
			traps,
		};
		summary.requests += 1;
		summary.blocked += counts.blocked;
		summary.through += counts.attacks;
		summary.traps += traps;
		const app = str(r.app);
		const route = str(r.route);
		if (app) apps.add(app);
		if (route) routes.add(routeKey(app, route));
		addCounts(b.nodes.get(root)!.counts, counts);
		const edge = put(b, "edge", str(r.instance), str(r.instance), counts);
		wire(b, root, edge, counts);
		const appId = put(b, "app", app, app, counts);
		wire(b, edge, appId, counts);
		if (route) {
			const routeId = put(b, "route", routeKey(app, route), route, counts, app || undefined);
			wire(b, appId, routeId, counts);
		}
		if (findings.length || n(r.status) >= 400) {
			timeline.push({
				id: `edge:${str(r.trace_id)}:${at}`,
				at,
				layer: traps ? "traps" : "edge",
				threat,
				what: Array.from(new Set([...findings, ...strs(r.attacks).flatMap((a) => a.split(",")).filter(Boolean)])).slice(0, 6),
				app,
				route,
				detail: `${str(r.method)} ${n(r.status) || ""}`.trim(),
				traceId: str(r.trace_id) || undefined,
			});
		}
	}
	b.nodes.get(root)!.threat = threatOf(b.nodes.get(root)!.counts);
	for (const r of raw.rasp ?? []) {
		const at = isoOf(r.occurred);
		if (!at) continue;
		const blocked = str(r.decision) === "blocked";
		const count = Math.max(1, n(r.count));
		const counts: LiveCounts = { ...ZERO_COUNTS, findings: count, blocked: blocked ? count : 0, attacks: blocked ? 0 : count };
		summary.findings += count;
		if (blocked) summary.findingsBlocked += count;
		const app = str(r.app);
		const route = str(r.route);
		const from = route ? put(b, "route", routeKey(app, route), route, counts, app || undefined) : put(b, "app", app, app, counts);
		const sink = put(b, "sink", sinkClassOf(str(r.attack)), sinkClassOf(str(r.attack)), counts);
		wire(b, from, sink, counts);
		timeline.push({ id: `rasp:${str(r.event_id)}`, at, layer: "rasp", threat: blocked ? "blocked" : "attack", what: [str(r.attack)], app, route, detail: str(r.rule), traceId: str(r.trace_id) || undefined });
	}
	const rules = (raw.rules ?? []).map((r) => ({
		id: str(r.id),
		at: str(r.createdAt),
		outcome: str(r.outcome),
		ruleName: str(r.ruleName),
		target: access.clientIps ? str(r.target) : maskTarget("client_ip", str(r.target)),
		decidedBy: str(r.decidedBy),
		expiresAt: (r.expiresAt as string | null) ?? null,
	}));
	for (const r of rules) timeline.push({ id: `rules:${r.id}`, at: r.at, layer: "rules", threat: r.outcome === "blocked" || r.outcome === "challenged" ? "blocked" : "suspicious", what: [r.outcome], app: "", route: r.ruleName, detail: r.decidedBy });

	const now = Date.parse(raw.at);
	const active = rules.find((r) => (r.outcome === "blocked" || r.outcome === "challenged") && r.expiresAt && Date.parse(r.expiresAt) > now) ?? null;
	summary.apps = Array.from(apps).sort();
	summary.routes = routes.size;
	if (active) next.push({ id: "already_blocked" });
	else if (summary.through > 0 || summary.traps > 0 || summary.findings - summary.findingsBlocked > 0) next.push({ id: "block" });
	const raspThrough = (raw.rasp ?? []).find((r) => str(r.decision) !== "blocked");
	if (raspThrough) next.push({ id: "rasp_block", app: str(raspThrough.app) });
	if (summary.through > 0 || summary.findings > 0 || summary.traps > 0) next.push({ id: "case" });
	if (!next.length) next.push(summary.blocked > 0 ? { id: "watch" } : { id: "nothing" });

	const folded = foldNodes(Array.from(b.nodes.values()), Array.from(b.edges.values()));
	return {
		kind: raw.kind,
		actor: shown,
		identity: { kind: str(first?.kind), country: str(first?.country), name: "" },
		windowSeconds: seconds,
		generatedAt: raw.at,
		found: summary.requests > 0 || rules.length > 0,
		summary,
		timeline: timeline.sort((x, y) => y.at.localeCompare(x.at)).slice(0, SLV_LIMITS.actorTimeline),
		graph: { nodes: folded.nodes, edges: folded.edges.map((e) => ({ ...e, perSecond: (e.counts.requests || e.counts.findings) / seconds })) },
		rules,
		next,
		// A viewer who may not see addresses acts on the network only.
		act: { blockTarget: network && network.includes("/") ? network : null, agentId: null, contained: false, blockedUntil: active?.expiresAt ?? null },
		parts: { edge: raw.edge === null ? "failed" : "ok", rasp: raw.rasp === null ? "failed" : "ok", rules: raw.rules === null ? "failed" : "ok", agent: "ok" },
		can,
		cachedSeconds,
	};
}

/** Validates the actor route's input: `kind` and `value`, each shaped as that kind is. */
export function parseActorParams(params: URLSearchParams): { ok: true; kind: "network" | "ip" | "agent"; value: string } | { ok: false; field: string } {
	const kind = params.get("kind") ?? "network";
	if (kind !== "network" && kind !== "ip" && kind !== "agent") return { ok: false, field: "kind" };
	const value = params.get("value")?.trim() ?? "";
	if (!value || value.length > 64) return { ok: false, field: "value" };
	if (kind === "agent" && !/^[A-Za-z0-9_-]{1,64}$/.test(value)) return { ok: false, field: "value" };
	if (kind === "ip" && !/^[0-9A-Fa-f:.]{2,45}$/.test(value)) return { ok: false, field: "value" };
	if (kind === "network" && !/^[0-9A-Fa-f:.]{2,45}\/\d{1,3}$/.test(value)) return { ok: false, field: "value" };
	return { ok: true, kind, value };
}
