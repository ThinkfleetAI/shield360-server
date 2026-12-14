// SHIELD: live map replay — watch the live connection map over a past window,
// frame by frame (Security → Live, and the AI Defense command center).
//
// Pure and client-safe: no reads here (read.ts readReplay does them). The
// server reads one compact, time-bucketed series for the whole window (per
// node and link: client group, Edge instance, app, route; RASP sinks; agent
// tools) and this file turns it into frames for one viewer:
//
//   - the window's nodes and links are built and folded ONCE, over the whole
//     window (buildLiveGraph + foldNodes), so every frame draws on the same
//     layout and nothing jumps; a frame only says which of them were active
//     and how much, and each frame's threat is its own;
//   - what a viewer may see (agents, full client addresses) and the filters a
//     viewer chose apply exactly as on the live map (the same builder);
//   - events (blocks, honeypot hits, attacks that got through, RASP findings,
//     denied agent calls, containment actions and rule changes) carry the
//     frame they fall in, so a marker jumps to its moment.
//
// Bucket sizes scale with the window (10 s for 15 minutes, 1 minute for an
// hour, 5 minutes up to a day, an hour beyond); a window too long for the size
// asked is coarsened and the view says so. Windows over an hour read only the
// flagged Edge requests per frame (plus hourly Edge traffic from the span
// rollups), never every raw request (read.ts holds the budget).

import { maskTarget } from "@/lib/platform/response-rules/mask";
import type { OursContext } from "@/lib/security/networks/shared";
import { WAF_EVENTS_PATH } from "@/lib/security/waf-rasp-links";
import {
	addCounts,
	buildLiveGraph,
	foldNodes,
	LIVE_THREATS,
	nodeId,
	parseMapFilters,
	SLV_API,
	SLV_OTHER,
	worstThreat,
	ZERO_COUNTS,
	type AgentAggRow,
	type EdgeAggRow,
	type LiveAccess,
	type LiveCounts,
	type LiveEdge,
	type LiveMapFilters,
	type LiveMapRaw,
	type LiveMapView,
	type LiveNode,
	type LiveNodeKind,
	type LivePartState,
	type LiveThreat,
	type ClientGrouping,
	type RaspAggRow,
	type StoryBucket,
} from "@/lib/security/live/shared";

export const REPLAY_API = `${SLV_API}/replay`;
const SLV_OTHER_KEY = SLV_OTHER;

/** The windows offered as one click; a custom from–to may be anything up to REPLAY_MAX_WINDOW_MS. */
export const REPLAY_PRESETS = { "15m": 15 * 60_000, "1h": 3_600_000, "6h": 6 * 3_600_000, "24h": 86_400_000 } as const;
export type ReplayPreset = keyof typeof REPLAY_PRESETS;
export const REPLAY_PRESET_KEYS = Object.keys(REPLAY_PRESETS) as ReplayPreset[];

export const REPLAY_MIN_WINDOW_MS = 60_000;
export const REPLAY_MAX_WINDOW_MS = 7 * 86_400_000;
/** How far back a replay may start: raw spans are kept 730 hours. */
export const REPLAY_MAX_AGE_MS = 30 * 86_400_000;
/** Windows up to this read every Edge request per frame; longer ones read flagged requests only. */
export const REPLAY_RAW_MAX_MS = 3_600_000;
/** How far past now a window may end (a preset ends on the next bucket boundary). */
export const REPLAY_FUTURE_SLACK_MS = 3_600_000;
/** The bucket sizes a replay uses, finest first. */
export const REPLAY_BUCKETS_MS = [10_000, 30_000, 60_000, 300_000, 900_000, 3_600_000] as const;
/** The most frames one replay has; a finer bucket is coarsened to stay under it. */
export const REPLAY_MAX_FRAMES = 360;
export const REPLAY_SPEEDS = [1, 2, 5, 10] as const;
export type ReplaySpeed = (typeof REPLAY_SPEEDS)[number];
/** At 1×, one frame a second. */
export const REPLAY_FRAME_MS = 1_000;
/** A frame's detail panel reads at most one bucket, and a bucket is at most an hour. */
export const REPLAY_DETAIL_MAX_MS = 3_600_000;

/** Rows each replay read may return. */
export const REPLAY_LIMITS = {
	/** Client groups kept by name over the window; the rest fold into "others" in the read itself. */
	edgeTop: 60,
	edgePerBucket: 80,
	edgeRows: 20_000,
	raspPerBucket: 40,
	raspRows: 6_000,
	agentCalls: 5_000,
	trafficHours: 200,
	responses: 200,
	kills: 50,
	ruleChanges: 50,
	/** Events listed and marked on the timeline. */
	events: 300,
	/** Derived events (blocks, traps, …) per frame. */
	eventsPerFrame: 6,
} as const;

/** Server cache: a window that ended a while ago no longer changes. */
export const REPLAY_CACHE_MS = { recent: 30_000, settled: 300_000, stale: 60_000, detail: 60_000 } as const;

export type ReplayTier = "raw" | "flagged";
export const replayTierOf = (windowMs: number): ReplayTier => (windowMs <= REPLAY_RAW_MAX_MS ? "raw" : "flagged");

/** The bucket a window gets when none is asked for. */
export function defaultBucketMs(windowMs: number): number {
	if (windowMs <= 15 * 60_000) return 10_000;
	if (windowMs <= 3_600_000) return 60_000;
	if (windowMs <= 86_400_000) return 300_000;
	return 3_600_000;
}

export type ReplayCoarsened = { requestedMs: number; frames: number } | null;

/**
 * The bucket for a window: the one asked for (or the default), coarsened up
 * the ladder until the window has at most REPLAY_MAX_FRAMES frames. Pure.
 */
export function chooseBucket(windowMs: number, requestedMs?: number | null): { bucketMs: number; frames: number; coarsened: ReplayCoarsened } {
	const want = requestedMs && (REPLAY_BUCKETS_MS as readonly number[]).includes(requestedMs) ? requestedMs : defaultBucketMs(windowMs);
	const frames = (b: number) => Math.max(1, Math.ceil(windowMs / b));
	const bucketMs = REPLAY_BUCKETS_MS.find((b) => b >= want && frames(b) <= REPLAY_MAX_FRAMES) ?? REPLAY_BUCKETS_MS[REPLAY_BUCKETS_MS.length - 1];
	return { bucketMs, frames: frames(bucketMs), coarsened: bucketMs !== want ? { requestedMs: want, frames: frames(want) } : null };
}

/** A preset window ending now: the end rounded up to its bucket, so viewers in the same bucket share one read. */
export function presetWindow(preset: ReplayPreset, now: number): { from: number; to: number } {
	const windowMs = REPLAY_PRESETS[preset];
	const step = defaultBucketMs(windowMs);
	const to = Math.ceil(now / step) * step;
	return { from: to - windowMs, to };
}

export type ReplayWindow = { from: number; to: number };

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z$/;

/** `from,to` (ISO, UTC) as a window, or why not. Pure. */
export function parseReplayWindow(value: string | null | undefined, now: number): ReplayWindow | "invalid" | null {
	if (value === null || value === undefined || value === "") return null;
	if (value.length > 64) return "invalid";
	const [a, b, ...rest] = value.split(",");
	if (rest.length || !a || !b || !ISO.test(a) || !ISO.test(b)) return "invalid";
	const from = Date.parse(a);
	const to = Date.parse(b);
	if (Number.isNaN(from) || Number.isNaN(to)) return "invalid";
	const windowMs = to - from;
	if (windowMs < REPLAY_MIN_WINDOW_MS || windowMs > REPLAY_MAX_WINDOW_MS) return "invalid";
	if (to > now + REPLAY_FUTURE_SLACK_MS || from < now - REPLAY_MAX_AGE_MS) return "invalid";
	return { from, to };
}

export const replayParam = (w: ReplayWindow) => `${new Date(w.from).toISOString()},${new Date(w.to).toISOString()}`;

export type ParsedReplayRequest =
	| { ok: true; window: ReplayWindow; bucketMs: number; frames: number; coarsened: ReplayCoarsened; tier: ReplayTier; filters: LiveMapFilters }
	| { ok: false; field: string };

/** GET /api/security/live/replay?replay=from,to[&bucket=<seconds>] plus the map's filters. Pure. */
export function parseReplayRequest(params: URLSearchParams, now: number): ParsedReplayRequest {
	const window = parseReplayWindow(params.get("replay"), now);
	if (window === null || window === "invalid") return { ok: false, field: "replay" };
	const rawBucket = params.get("bucket");
	let requested: number | null = null;
	if (rawBucket !== null && rawBucket !== "") {
		if (!/^\d{1,5}$/.test(rawBucket) || !(REPLAY_BUCKETS_MS as readonly number[]).includes(Number(rawBucket) * 1000)) return { ok: false, field: "bucket" };
		requested = Number(rawBucket) * 1000;
	}
	const filters = parseMapFilters(params);
	if (!filters.ok) return filters;
	const windowMs = window.to - window.from;
	const b = chooseBucket(windowMs, requested);
	return { ok: true, window, bucketMs: b.bucketMs, frames: b.frames, coarsened: b.coarsened, tier: replayTierOf(windowMs), filters: filters.filters };
}

/** A frame's detail range (`from`, `until`, ISO; `to` names a link's second node): at most an hour, within what raw spans keep. Pure. */
export function parseDetailRange(a: string | null, b: string | null, now: number): ReplayWindow | "invalid" | null {
	if (a === null && b === null) return null;
	if (!a || !b || a.length > 32 || b.length > 32 || !ISO.test(a) || !ISO.test(b)) return "invalid";
	const from = Date.parse(a);
	const to = Date.parse(b);
	if (Number.isNaN(from) || Number.isNaN(to) || to <= from || to - from > REPLAY_DETAIL_MAX_MS) return "invalid";
	if (to > now + REPLAY_FUTURE_SLACK_MS || from < now - REPLAY_MAX_AGE_MS) return "invalid";
	return { from, to };
}

// ------------------------------------------------------------------ the raw series (read.ts fills it)

/** `b`: the bucket index from the window's start. */
export type ReplayEdgeRow = EdgeAggRow & { b: number };
export type ReplayRaspRow = RaspAggRow & { b: number };
export type ReplayAgentRow = AgentAggRow & { b: number };
/** Edge requests per hour from the span rollups (windows over an hour). */
export type ReplayTrafficRow = { at: number; requests: number; errors: number };
/** Something that happened at one moment: a response rule acting, an agent contained, a rule set saved. */
export type ReplayEventRaw = { id: string; at: string; kind: "response" | "containment" | "rule_change"; subject: string; targetKind?: string; detail: string; agentId?: string };

export type ReplayRaw = {
	at: string;
	from: number;
	to: number;
	bucketMs: number;
	tier: ReplayTier;
	edge: ReplayEdgeRow[] | null;
	rasp: ReplayRaspRow[] | null;
	agents: ReplayAgentRow[] | null;
	/** Undefined in the raw tier (every request is in `edge`). */
	traffic?: ReplayTrafficRow[] | null;
	events: ReplayEventRaw[] | null;
	setup: LiveMapRaw["setup"];
	appRoutes?: Record<string, string[]> | null;
	/** A read hit its row limit: the replay may miss the smallest groups. */
	truncated: { edge: boolean; rasp: boolean; agents: boolean };
};

// ------------------------------------------------------------------ the view

/** One node or link in one frame: [index into the window's list, ...counts, threat index]. */
export type ReplayItem = [index: number, requests: number, errors: number, blocked: number, attacks: number, flagged: number, traps: number, findings: number, threat: number];

export type ReplayFrame = {
	n: ReplayItem[];
	e: ReplayItem[];
	/** Requests, RASP findings and agent calls: the sparkline. */
	activity: number;
	blocked: number;
	attacks: number;
	traps: number;
	findings: number;
	denied: number;
	/** Windows over an hour: Edge requests in this frame, from the hourly rollups (the hour's rate). */
	traffic?: number;
};

export const REPLAY_EVENT_KINDS = ["attack", "block", "trap", "rasp", "denied", "containment", "response", "rule_change"] as const;
export type ReplayEventKind = (typeof REPLAY_EVENT_KINDS)[number];

export type ReplayEvent = {
	id: string;
	at: string;
	frame: number;
	kind: ReplayEventKind;
	count: number;
	/** A node id on the map (its title comes from the node), or a plain subject. */
	nodeId?: string;
	subject: string;
	detail: string;
	threat: LiveThreat;
};

export type ReplayView = {
	generatedAt: string;
	from: string;
	to: string;
	bucketMs: number;
	frameCount: number;
	tier: ReplayTier;
	coarsened: ReplayCoarsened;
	/** The window's nodes and links, totals over the whole window; the layout is computed over these. */
	nodes: LiveNode[];
	edges: LiveEdge[];
	folded: LiveNodeKind[];
	frames: ReplayFrame[];
	events: ReplayEvent[];
	parts: { edge: LivePartState; rasp: LivePartState; agents: LivePartState; traffic: LivePartState | null; events: LivePartState };
	truncated: ReplayRaw["truncated"];
	apps: string[];
	filters: LiveMapFilters;
	can: { act: boolean; cases: boolean; contain: boolean };
	cachedSeconds: number;
};

const THREAT_INDEX: Record<LiveThreat, number> = { clean: 0, suspicious: 1, blocked: 2, attack: 3 };
const countsOf = (c: LiveCounts): [number, number, number, number, number, number, number] => [c.requests, c.errors, c.blocked, c.attacks, c.flagged, c.traps, c.findings];
const itemCounts = (i: ReplayItem): LiveCounts => ({ requests: i[1], errors: i[2], blocked: i[3], attacks: i[4], flagged: i[5], traps: i[6], findings: i[7] });

const strip = <T extends { b: number }>(rows: T[] | null): Omit<T, "b">[] | null => (rows ? rows.map(({ b: _b, ...r }) => r) : null);

function mapRawOf(raw: ReplayRaw, edge: ReplayEdgeRow[] | null, rasp: ReplayRaspRow[] | null, agents: ReplayAgentRow[] | null, windowMs: number): LiveMapRaw {
	return { at: raw.at, windowMs, edge: strip(edge), rasp: strip(rasp), agents: strip(agents), active: [], killed: [], setup: raw.setup, appRoutes: raw.appRoutes ?? null };
}

const isAgentKind = (k: LiveNodeKind) => k === "agent" || k === "tool" || k === "gateway";

export type ComposeReplayInput = { raw: ReplayRaw; filters: LiveMapFilters; access: LiveAccess; cachedSeconds: number; ours?: OursContext | null };

/** The replay for one viewer, from the cached raw series. Pure. */
export function composeReplay({ raw, filters, access, cachedSeconds, ours }: ComposeReplayInput): ReplayView {
	const windowMs = Math.max(1, raw.to - raw.from);
	const frameCount = Math.max(1, Math.ceil(windowMs / raw.bucketMs));
	const seconds = windowMs / 1000;

	// The whole window, built and folded once: every frame draws on these.
	// SHIELD: our networks — the same "ours" and "you" marks as the live map.
	const whole = buildLiveGraph(mapRawOf(raw, raw.edge, raw.rasp, raw.agents, windowMs), filters, access, ours);
	let nodes = whole.nodes;
	let edges = whole.edges;
	if (filters.threatsOnly) {
		edges = edges.filter((e) => e.threat !== "clean");
		const linked = new Set(edges.flatMap((e) => [e.from, e.to]));
		nodes = nodes.filter((n) => linked.has(n.id) || n.threat !== "clean");
	}
	const folded = foldNodes(nodes, edges);
	const windowEdges = folded.edges.map((e) => {
		const base = e.counts.requests || e.counts.findings;
		return { ...e, perSecond: base / seconds, errorRate: e.counts.requests ? e.counts.errors / e.counts.requests : 0, blockRate: base ? e.counts.blocked / base : 0 };
	});
	const nodeIndex = new Map(folded.nodes.map((n, i) => [n.id, i]));
	const edgeIndex = new Map(windowEdges.map((e, i) => [e.id, i]));

	// Rows by frame.
	const byFrame = <T extends { b: number }>(rows: T[] | null) => {
		const out: T[][] = Array.from({ length: frameCount }, () => []);
		for (const r of rows ?? []) if (Number.isInteger(r.b) && r.b >= 0 && r.b < frameCount) out[r.b].push(r);
		return out;
	};
	const edgeBy = byFrame(raw.edge);
	const raspBy = byFrame(raw.rasp);
	const agentBy = byFrame(raw.agents);

	const frames: ReplayFrame[] = [];
	const derived: ReplayEvent[] = [];
	const frameStart = (i: number) => raw.from + i * raw.bucketMs;
	for (let i = 0; i < frameCount; i++) {
		const g = buildLiveGraph(mapRawOf(raw, edgeBy[i], raspBy[i], agentBy[i], raw.bucketMs), filters, access, ours);
		const nAcc = new Map<number, { c: LiveCounts; t: LiveThreat }>();
		for (const n of g.nodes) {
			const to = folded.keep.get(n.id);
			const idx = to === undefined ? undefined : nodeIndex.get(to);
			if (idx === undefined) continue;
			const acc = nAcc.get(idx) ?? { c: { ...ZERO_COUNTS }, t: "clean" as LiveThreat };
			addCounts(acc.c, n.counts);
			acc.t = worstThreat(acc.t, n.threat);
			nAcc.set(idx, acc);
		}
		const eAcc = new Map<number, { c: LiveCounts; t: LiveThreat }>();
		for (const e of g.edges) {
			const from = folded.keep.get(e.from);
			const to = folded.keep.get(e.to);
			if (!from || !to || from === to) continue;
			const idx = edgeIndex.get(`${from}>${to}`);
			if (idx === undefined) continue;
			const acc = eAcc.get(idx) ?? { c: { ...ZERO_COUNTS }, t: "clean" as LiveThreat };
			addCounts(acc.c, e.counts);
			acc.t = worstThreat(acc.t, e.threat);
			eAcc.set(idx, acc);
		}
		const item = (idx: number, a: { c: LiveCounts; t: LiveThreat }): ReplayItem => [idx, ...countsOf(a.c), THREAT_INDEX[a.t]];
		const frame: ReplayFrame = {
			n: Array.from(nAcc.entries()).sort((a, b) => a[0] - b[0]).map(([idx, a]) => item(idx, a)),
			e: Array.from(eAcc.entries()).sort((a, b) => a[0] - b[0]).map(([idx, a]) => item(idx, a)),
			activity: 0,
			blocked: 0,
			attacks: 0,
			traps: 0,
			findings: 0,
			denied: 0,
		};
		// The frame's totals, over what the viewer may see (before "only threats", like the live map's totals).
		const at = new Date(frameStart(i)).toISOString();
		const notable: ReplayEvent[] = [];
		const shownId = (id: string) => folded.keep.get(id);
		for (const n of g.nodes) {
			const c = n.counts;
			if (n.kind === "client") {
				frame.activity += c.requests;
				frame.blocked += c.blocked;
				frame.attacks += c.attacks;
				frame.traps += c.traps;
				if (c.attacks) notable.push({ id: `attack:${i}:${n.id}`, at, frame: i, kind: "attack", count: c.attacks, nodeId: shownId(n.id), subject: n.label, detail: "", threat: "attack" });
				if (c.blocked) notable.push({ id: `block:${i}:${n.id}`, at, frame: i, kind: "block", count: c.blocked, nodeId: shownId(n.id), subject: n.label, detail: "", threat: "blocked" });
				if (c.traps) notable.push({ id: `trap:${i}:${n.id}`, at, frame: i, kind: "trap", count: c.traps, nodeId: shownId(n.id), subject: n.label, detail: "", threat: "suspicious" });
			} else if (n.kind === "agent") {
				frame.activity += c.requests;
				frame.blocked += c.blocked;
				frame.denied += c.blocked;
				if (c.blocked) notable.push({ id: `denied:${i}:${n.id}`, at, frame: i, kind: "denied", count: c.blocked, nodeId: shownId(n.id), subject: n.label, detail: "", threat: "blocked" });
			} else if (n.kind === "sink" || n.kind === "outbound") {
				frame.activity += c.findings;
				frame.findings += c.findings;
				frame.blocked += c.blocked;
				frame.attacks += c.attacks;
				if (c.findings) notable.push({ id: `rasp:${i}:${n.id}`, at, frame: i, kind: "rasp", count: c.findings, nodeId: shownId(n.id), subject: n.label, detail: "", threat: c.attacks ? "attack" : "blocked" });
			}
		}
		const rank = (e: ReplayEvent) => THREAT_INDEX[e.threat] * 1e9 + e.count;
		derived.push(...notable.sort((a, b) => rank(b) - rank(a)).slice(0, REPLAY_LIMITS.eventsPerFrame));
		frames.push(frame);
	}

	// Windows over an hour: Edge requests per frame from the hourly rollups, at the hour's rate.
	if (raw.traffic) {
		const hourly = new Map(raw.traffic.map((t) => [t.at, t.requests]));
		for (let i = 0; i < frameCount; i++) {
			const start = frameStart(i);
			const end = Math.min(raw.to, start + raw.bucketMs);
			let sum = 0;
			for (let h = Math.floor(start / 3_600_000) * 3_600_000; h < end; h += 3_600_000) {
				const overlap = Math.min(end, h + 3_600_000) - Math.max(start, h);
				if (overlap > 0) sum += ((hourly.get(h) ?? 0) * overlap) / 3_600_000;
			}
			frames[i].traffic = Math.round(sum);
			frames[i].activity = Math.max(frames[i].activity, frames[i].traffic!);
		}
	}

	// Things that happened at one moment, as this viewer may see them.
	const frameOf = (iso: string) => Math.min(frameCount - 1, Math.max(0, Math.floor((Date.parse(iso) - raw.from) / raw.bucketMs)));
	const discrete: ReplayEvent[] = [];
	for (const ev of raw.events ?? []) {
		if (Number.isNaN(Date.parse(ev.at))) continue;
		if (ev.kind === "containment" && !access.agents) continue;
		if (ev.kind === "response" && ev.targetKind === "agent_key" && !access.agents) continue;
		const subject = ev.kind === "response" && ev.targetKind && !access.clientIps ? maskTarget(ev.targetKind as Parameters<typeof maskTarget>[0], ev.subject) : ev.subject;
		const node = ev.kind === "containment" && ev.agentId ? folded.keep.get(nodeId("agent", ev.agentId)) : undefined;
		discrete.push({ id: `${ev.kind}:${ev.id}`, at: ev.at, frame: frameOf(ev.at), kind: ev.kind, count: 1, ...(node ? { nodeId: node } : {}), subject, detail: ev.detail, threat: ev.kind === "rule_change" ? "clean" : "blocked" });
	}
	// Discrete events always stay; derived ones fill what is left, the largest first.
	const room = Math.max(0, REPLAY_LIMITS.events - discrete.length);
	const derivedKept = derived.length > room ? [...derived].sort((a, b) => b.count - a.count).slice(0, room) : derived;
	const events = [...discrete.slice(0, REPLAY_LIMITS.events), ...derivedKept].sort((a, b) => a.frame - b.frame || Date.parse(a.at) - Date.parse(b.at) || a.id.localeCompare(b.id));

	const part = (rows: unknown[] | null, installed: boolean | undefined, allowed = true): LivePartState =>
		!allowed ? "denied" : rows === null ? "failed" : rows.length === 0 && installed === false ? "not_installed" : "ok";

	return {
		generatedAt: raw.at,
		from: new Date(raw.from).toISOString(),
		to: new Date(raw.to).toISOString(),
		bucketMs: raw.bucketMs,
		frameCount,
		tier: raw.tier,
		coarsened: null,
		nodes: folded.nodes,
		edges: windowEdges,
		folded: folded.folded,
		frames,
		events,
		parts: {
			edge: part(raw.edge, raw.setup?.edge),
			rasp: part(raw.rasp, raw.setup?.rasp),
			agents: part(raw.agents, raw.setup?.gateway, access.agents),
			traffic: raw.traffic === undefined ? null : raw.traffic === null ? "failed" : "ok",
			events: raw.events === null ? "failed" : "ok",
		},
		truncated: raw.truncated,
		apps: Array.from(whole.apps).sort(),
		filters,
		can: { act: access.act, cases: access.cases, contain: access.contain },
		cachedSeconds,
	};
}

// ------------------------------------------------------------------ frames (client side)

export const frameCountOf = (v: Pick<ReplayView, "frameCount">) => Math.max(1, v.frameCount);
export const clampFrame = (v: Pick<ReplayView, "frameCount">, i: number) => Math.min(frameCountOf(v) - 1, Math.max(0, Math.round(Number.isFinite(i) ? i : 0)));

/** The exact time range one frame covers (the last frame ends at the window's end). */
export function frameRange(v: Pick<ReplayView, "from" | "to" | "bucketMs" | "frameCount">, i: number): ReplayWindow {
	const from = Date.parse(v.from) + clampFrame(v, i) * v.bucketMs;
	return { from, to: Math.min(Date.parse(v.to), from + v.bucketMs) };
}

/** The frame under a point of the scrub bar (0 at its left edge, 1 at its right). */
export function frameAtFraction(v: Pick<ReplayView, "frameCount">, fraction: number): number {
	const f = Math.min(1, Math.max(0, Number.isFinite(fraction) ? fraction : 0));
	return clampFrame(v, Math.floor(f * frameCountOf(v)));
}

/** The next frame playback shows, or null at the end (playback stops there). */
export function nextFrame(v: Pick<ReplayView, "frameCount">, i: number, step = 1): number | null {
	const next = i + step;
	return next >= frameCountOf(v) ? null : clampFrame(v, next);
}

/** The frame a moment falls in. */
export function frameAt(v: Pick<ReplayView, "from" | "bucketMs" | "frameCount">, at: number): number {
	return clampFrame(v, Math.floor((at - Date.parse(v.from)) / v.bucketMs));
}

/**
 * One frame as a live map view: the window's nodes and links that were active
 * in it, with that frame's counts and threat, rates over the bucket. Positions
 * come from the window's nodes (the graph's `layoutNodes`), so they never move.
 */
export function frameView(v: ReplayView, i: number): LiveMapView {
	const f = v.frames[clampFrame(v, i)] ?? { n: [], e: [], activity: 0, blocked: 0, attacks: 0, traps: 0, findings: 0, denied: 0 };
	const seconds = Math.max(1, (frameRange(v, i).to - frameRange(v, i).from) / 1000);
	const nodes: LiveNode[] = [];
	for (const it of f.n) {
		const base = v.nodes[it[0]];
		if (base) nodes.push({ ...base, counts: itemCounts(it), threat: LIVE_THREATS[it[8]] ?? "clean" });
	}
	const present = new Set(nodes.map((n) => n.id));
	const edges: LiveEdge[] = [];
	for (const it of f.e) {
		const base = v.edges[it[0]];
		if (!base || !present.has(base.from) || !present.has(base.to)) continue;
		const counts = itemCounts(it);
		const rate = counts.requests || counts.findings;
		edges.push({ ...base, counts, threat: LIVE_THREATS[it[8]] ?? "clean", perSecond: rate / seconds, errorRate: counts.requests ? counts.errors / counts.requests : 0, blockRate: rate ? counts.blocked / rate : 0 });
	}
	const totals = { ...ZERO_COUNTS, clients: 0, apps: 0 };
	for (const n of nodes) {
		if (n.kind === "client" || n.kind === "agent") addCounts(totals, n.counts);
		if (n.kind === "client") totals.clients += 1;
		if (n.kind === "app" && n.key) totals.apps += 1;
		if (n.kind === "sink" || n.kind === "outbound") totals.findings += n.counts.findings;
	}
	return {
		generatedAt: new Date(frameRange(v, i).from).toISOString(),
		windowSeconds: seconds,
		nodes,
		edges,
		folded: v.folded,
		totals,
		callouts: [],
		parts: { edge: v.parts.edge, rasp: v.parts.rasp, agents: v.parts.agents },
		apps: v.apps,
		filters: v.filters,
		can: v.can,
		cachedSeconds: v.cachedSeconds,
	};
}

/** How busy a node is in one frame against its busiest frame, 0..1: what the graph grows and shrinks by. */
export function nodeScale(v: ReplayView, frame: LiveMapView): Map<string, number> {
	const weight = (c: LiveCounts) => c.requests + c.findings + (c.attacks + c.blocked + c.traps) * 5;
	const max = new Map<number, number>();
	for (const f of v.frames) for (const it of f.n) max.set(it[0], Math.max(max.get(it[0]) ?? 0, weight(itemCounts(it))));
	const index = new Map(v.nodes.map((n, i) => [n.id, i]));
	const out = new Map<string, number>();
	for (const n of frame.nodes) {
		const top = max.get(index.get(n.id) ?? -1) ?? 0;
		out.set(n.id, top > 0 ? Math.min(1, weight(n.counts) / top) : 0);
	}
	return out;
}

/** One node's (or link's) series over the window, for the side panel's bars (no read). */
export function seriesOf(v: ReplayView, selection: { type: "node" | "edge"; id: string }): StoryBucket[] {
	const list = selection.type === "node" ? v.nodes : v.edges;
	const idx = list.findIndex((x) => x.id === selection.id);
	const agent = selection.type === "node" && idx >= 0 && isAgentKind(v.nodes[idx].kind);
	return v.frames.map((f, i) => {
		const it = (selection.type === "node" ? f.n : f.e).find((x) => x[0] === idx);
		const c = it ? itemCounts(it) : ZERO_COUNTS;
		const at = new Date(frameRange(v, i).from).toISOString();
		return agent
			? { at, requests: 0, blocked: 0, attacks: 0, findings: 0, calls: c.requests, denied: c.blocked }
			: { at, requests: c.requests, blocked: c.blocked, attacks: c.attacks, findings: c.findings, calls: 0, denied: 0 };
	});
}

// ------------------------------------------------------------------ the shareable link

export type ReplayLink = { window: ReplayWindow; frame: number };

/** `?replay=from,to&t=<frame>` from a page's query, or null when absent or unfit. */
export function parseReplayLink(params: URLSearchParams, now: number): ReplayLink | null {
	const window = parseReplayWindow(params.get("replay"), now);
	if (window === null || window === "invalid") return null;
	const t = params.get("t");
	const frame = t !== null && /^\d{1,5}$/.test(t) ? Number(t) : 0;
	return { window, frame };
}

/** A page's query with the replay set (or removed), every other parameter kept. */
export function withReplayLink(search: string, link: ReplayLink | null): string {
	const params = new URLSearchParams(search);
	if (link) {
		params.set("replay", replayParam(link.window));
		params.set("t", String(Math.max(0, Math.round(link.frame))));
	} else {
		params.delete("replay");
		params.delete("t");
	}
	return params.toString();
}

/** The replay read for a window, bucket and the map's filters. */
export function replayUrl(w: ReplayWindow, f: { group: string; app: string | null; actor: string | null; threatsOnly: boolean; crawler?: string | null; side?: string }, bucketMs?: number | null): string {
	const params = new URLSearchParams({ replay: replayParam(w), group: f.group });
	if (bucketMs) params.set("bucket", String(Math.round(bucketMs / 1000)));
	if (f.app) params.set("app", f.app);
	if (f.actor) params.set("actor", f.actor);
	if (f.threatsOnly) params.set("threats", "1");
	if (f.side && f.side !== "all") params.set("side", f.side);
	// SHIELD: crawler handling — the replay keeps the Crawlers facet.
	if (f.crawler) params.set("crawler", f.crawler);
	return `${REPLAY_API}?${params.toString()}`;
}

/**
 * The Edge events of one node (or link) in one frame, in the WAF events list
 * with its exact range (?from=&to=, #1069): the raw requests of that moment.
 * Null when the selection is not Edge traffic (a RASP sink, an agent, a tool)
 * or is an "others" node.
 */
export function frameEventsHref(ids: string[], group: ClientGrouping, range: ReplayWindow): string | null {
	const params = new URLSearchParams({ source: "waf", from: new Date(range.from).toISOString(), to: new Date(range.to).toISOString() });
	let edge = false;
	for (const id of ids) {
		const at = id.indexOf(":");
		const kind = id.slice(0, at);
		const key = id.slice(at + 1);
		if (!key || key.endsWith(SLV_OTHER_KEY)) return null;
		switch (kind) {
			case "client":
				edge = true;
				if (group === "network") params.set("client", key);
				else if (group === "country") params.set("country", key);
				else params.set("kind", key);
				break;
			case "edge":
				edge = true;
				params.set("instance", key);
				break;
			case "app":
				edge = true;
				params.set("app", key);
				break;
			case "route": {
				edge = true;
				const [app, route] = key.split("\u0001");
				if (app) params.set("app", app);
				if (route) params.set("route", route);
				break;
			}
			default:
				return null;
		}
	}
	return edge ? `${WAF_EVENTS_PATH}?${params.toString()}` : null;
}
