"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import Link from "next/link";
import { Loader2, Pause, Play, ShieldAlert, X } from "lucide-react";
import getMessage from "@/constants/messages";
import { getData } from "@/utils/api";
// SHIELD: one Live view — the outbound direction of Security → Live: no page header of its own, the Live page's summary, filters and scope.
import { SURFACE } from "@/components/(playground)/command-center/frame/parts";
import { THREAT_ICON, THREAT_TEXT } from "@/components/(playground)/security/live/threat-style";
import { filterOutbound, outboundCallouts, type OutboundCallout } from "@/lib/security/live/outbound";
import type { OutboundScope } from "@/lib/security/live/directions";
import { cx } from "@/utils/cx";
import {
	LIVE_TARGET_KINDS,
	LIVE_POLL_MS,
	LIVE_WINDOWS,
	type LiveAgentNode,
	type LiveEdge,
	type LiveEvent,
	type LiveFanoutNode,
	type LiveTargetKind,
	type LiveTargetNode,
	type LiveViolation,
	type LiveWindow,
	type OrganisationTraffic,
} from "@/lib/platform/traffic/live-shared";
import { fanoutLayout, ringsLayout } from "@/lib/platform/traffic/layout";
import TrafficCanvas, { type TrafficCanvasEdge, type TrafficCanvasNode } from "./traffic-canvas";
import { KIND_STYLE, TrafficLegend, computerIcon } from "./traffic-kinds";
import { formatCost, formatCount, formatMs, formatTime } from "./traffic-format";
import ReplayControls from "./replay-controls";
import dynamic from "next/dynamic";
import type { LiveNodeOpen } from "./live-node-sheet";
import { SpanDetailSheet } from "./span-rows";
import type { SpanDetailNavigationRow } from "@/components/(playground)/observability/span-detail-sheet";
import { useReplay, type ReplayEvent } from "./use-replay";

// Loaded when first opened, so the page's first paint does not carry it.
const LiveNodeSheet = dynamic(() => import("./live-node-sheet"), { ssr: false, loading: () => null });

const WINDOWS: LiveWindow[] = ["1m", "5m", "15m", "1h", "6h", "24h", "7d"];
const MAX_BACKOFF_MS = 60_000;

const CHIP_ON = "border-stone-300 bg-white text-stone-700 dark:border-stone-700 dark:bg-stone-900 dark:text-stone-200";
const CHIP_OFF = "border-stone-200 text-stone-400 line-through dark:border-stone-800 dark:text-stone-500";
const CHIP = "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500";
const LINK =
	"rounded-md border border-stone-200 px-2 py-1 text-stone-700 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:text-stone-200 dark:hover:bg-stone-900";

type Selected =
	| { type: "origin"; node: LiveAgentNode }
	| { type: "branch"; node: LiveFanoutNode }
	| { type: "target"; node: LiveTargetNode }
	| { type: "edge"; edge: LiveEdge }
	| null;

/** The origin filter an agent or computer answers to: "agent", or its OS. */
function originKey(a: LiveAgentNode) {
	return a.origin === "agent" ? "agent" : `os/${a.os}`;
}

/** SHIELD: drill-down (drill3) — with `href` (an anchor), the figure jumps to what it counts on this page. */
function Stat({ label, value, tone, href }: { label: string; value: string; tone?: string; href?: string }) {
	const body = (
		<>
			<div className="text-[11px] text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`text-sm font-semibold tabular-nums ${tone ?? "text-stone-900 dark:text-stone-100"}`}>{value}</div>
		</>
	);
	if (!href) return <div className="rounded-md border border-stone-200 px-2.5 py-1.5 dark:border-stone-800">{body}</div>;
	return (
		<a href={href} className="rounded-md border border-stone-200 px-2.5 py-1.5 dark:border-stone-800">
			{body}
		</a>
	);
}

function targetLabel(t: LiveTargetNode) {
	return t.folded ? getMessage().TRAFFIC_OTHER_LABEL(t.folded) : t.target;
}

// SHIELD: browser time and network observations are not calls; say what they are.
function edgeMeasure(e: LiveEdge) {
	const m = getMessage();
	if (e.calls > 0 || (!e.seconds && !e.via.length)) return m.TRAFFIC_CALLS(e.calls);
	return e.seconds ? m.LIVE_TRAFFIC_BROWSER_TIME(e.seconds) : m.LIVE_TRAFFIC_SEEN_CONNECTED;
}

function osLabel(os: string) {
	const m = getMessage();
	return m.LIVE_TRAFFIC_OS_LABELS[os] ?? os;
}

function toggle<T>(set: Set<T>, value: T) {
	const next = new Set(set);
	if (next.has(value)) next.delete(value);
	else next.add(value);
	return next;
}

/** SHIELD: one Live view — the plain sentence of one outbound callout. */
export function outboundCalloutText(c: OutboundCallout): string {
	return getMessage().LIVE_VIEW_OUT_CALLOUT[c.kind]({ count: c.count, who: c.subject, target: c.target });
}

/** SHIELD: one Live view — the outbound read for a window and scope. */
export function outboundUrl(liveWindow: LiveWindow, scope: OutboundScope, replay = false): string {
	return `/api/traffic/live?window=${liveWindow}${replay ? "&replay=1" : ""}${scope === "environment" ? "&scope=environment" : ""}`;
}

/**
 * The organisation's agents and computers and everything they are talking
 * to, refreshed every few seconds. Agents and Windows, macOS and Linux
 * machines sit on the inner ring grouped by project; the models, tools,
 * databases, hosts, AI services and other agents they reach sit on the outer
 * ring. Connections with calls since the last refresh carry moving dots, new
 * nodes flash, and the activity feed lists the latest calls. Replay plays the
 * window's calls back in order.
 */
export default function LiveTraffic({ scope = "organization", scopeControl }: { scope?: OutboundScope; scopeControl?: ReactNode } = {}) {
	const m = getMessage();
	// SHIELD: one Live view — the shared filters: only threats, one agent or computer.
	const [threatsOnly, setThreatsOnly] = useState(false);
	const [actor, setActor] = useState<string | null>(null);
	const [liveWindow, setLiveWindow] = useState<LiveWindow>("5m");
	const [live, setLive] = useState(true);
	const [data, setData] = useState<OrganisationTraffic | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [pulses, setPulses] = useState<Set<string>>(new Set());
	const [fresh, setFresh] = useState<Set<string>>(new Set());
	const [freshEvents, setFreshEvents] = useState<Set<string>>(new Set());
	const [hiddenKinds, setHiddenKinds] = useState<Set<LiveTargetKind>>(new Set());
	const [hiddenProjects, setHiddenProjects] = useState<Set<string>>(new Set());
	const [hiddenOrigins, setHiddenOrigins] = useState<Set<string>>(new Set());
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [openNode, setOpenNode] = useState<LiveNodeOpen | null>(null);
	// A violation or call opened from the side lists, with the list it came from to step through.
	const [openSpan, setOpenSpan] = useState<{ spanId: string; rows: SpanDetailNavigationRow[] } | null>(null);
	// How many levels of branches to draw under each target (Bash → git → a command).
	const [fanoutDepth, setFanoutDepth] = useState<0 | 1 | 2>(2);
	const [replayData, setReplayData] = useState<OrganisationTraffic | null>(null);
	const [replayLoading, setReplayLoading] = useState(false);
	const previous = useRef<OrganisationTraffic | null>(null);
	const failures = useRef(0);
	const request = useRef(0);
	const replayOn = replayData !== null;
	const polling = live && !replayOn;

	const load = useCallback(async () => {
		const id = ++request.current;
		try {
			const body = (await getData({ url: outboundUrl(liveWindow, scope), method: "GET" })) as {
				data?: OrganisationTraffic;
				err?: string;
			};
			if (id !== request.current) return;
			if (body?.err) throw new Error(body.err);
			if (!body?.data) throw new Error(m.TRAFFIC_ERROR_LOAD_FAILED);
			const next = body.data;
			const prev = previous.current;
			if (prev && prev.window === next.window) {
				const lastSeen = Math.max(0, ...prev.events.map((e) => e.timestampMs));
				const newEvents = next.events.filter((e) => e.timestampMs > lastSeen);
				setPulses(new Set(newEvents.map((e) => `${e.from}->${e.to}`)));
				setFreshEvents(new Set(newEvents.map((e) => e.id)));
				const known = new Set([...prev.agents.map((a) => a.id), ...prev.targets.map((t) => t.id)]);
				setFresh(new Set([...next.agents.map((a) => a.id), ...next.targets.map((t) => t.id)].filter((nid) => !known.has(nid))));
			} else {
				setPulses(new Set());
				setFresh(new Set());
				setFreshEvents(new Set());
			}
			previous.current = next;
			failures.current = 0;
			setData(next);
			setError(null);
		} catch (e) {
			if (id !== request.current) return;
			failures.current += 1;
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			if (id === request.current) setLoading(false);
		}
	}, [liveWindow, m, scope]);

	// Poll while live and visible; back off after failures so a broken
	// connection does not hammer every project database. A replay holds the
	// page still.
	useEffect(() => {
		if (replayOn) return;
		let timer: ReturnType<typeof setTimeout> | undefined;
		let stopped = false;
		const tick = async () => {
			if (stopped) return;
			if (typeof document === "undefined" || document.visibilityState === "visible") await load();
			if (stopped || !live) return;
			const delay = Math.max(LIVE_POLL_MS[liveWindow], Math.min(MAX_BACKOFF_MS, LIVE_POLL_MS[liveWindow] * 2 ** failures.current));
			timer = setTimeout(tick, delay);
		};
		setLoading(true);
		tick();
		const onVisible = () => {
			if (document.visibilityState === "visible" && live) {
				clearTimeout(timer);
				tick();
			}
		};
		document.addEventListener("visibilitychange", onVisible);
		return () => {
			stopped = true;
			clearTimeout(timer);
			document.removeEventListener("visibilitychange", onVisible);
		};
	}, [load, live, replayOn, liveWindow]);

	const startReplay = useCallback(async () => {
		setReplayLoading(true);
		try {
			const body = (await getData({ url: outboundUrl(liveWindow, scope, true), method: "GET" })) as {
				data?: OrganisationTraffic;
				err?: string;
			};
			if (body?.err) throw new Error(body.err);
			if (!body?.data) throw new Error(m.TRAFFIC_ERROR_LOAD_FAILED);
			setSelectedId(null);
			setReplayData(body.data);
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setReplayLoading(false);
		}
	}, [liveWindow, m, scope]);

	// The graph the page draws: the replay's snapshot while replaying, the live one otherwise.
	// SHIELD: one Live view — after "only threats" and one actor, so the map, feed and counters agree.
	const unfiltered = replayData ?? data;
	const shown = useMemo(() => (unfiltered ? filterOutbound(unfiltered, { threatsOnly, actor }) : null), [unfiltered, threatsOnly, actor]);
	const callouts = useMemo(() => (replayData ? [] : outboundCallouts(shown)), [replayData, shown]);
	const actors = useMemo(() => (unfiltered?.agents ?? []).map((a) => ({ id: a.id, label: a.service })).sort((a, b) => a.label.localeCompare(b.label)), [unfiltered]);

	const replayRange = useMemo(() => {
		const end = shown ? new Date(shown.generatedAt).getTime() : 0;
		return { start: end - LIVE_WINDOWS[shown?.window ?? liveWindow] * 1000, end };
	}, [shown, liveWindow]);

	// Each call replays along its edge. An edge whose calls fell outside a
	// truncated replay, or that only has totals (browser time, API
	// connections), still appears at its last activity.
	const replayEvents = useMemo<ReplayEvent[]>(() => {
		if (!replayData) return [];
		const edgeIds = new Set(replayData.edges.map((e) => e.id));
		const events: ReplayEvent[] = [];
		const seen = new Set<string>();
		for (const e of replayData.events) {
			const edge = `${e.from}->${e.to}`;
			if (!edgeIds.has(edge)) continue;
			seen.add(edge);
			events.push({ t: e.timestampMs, edge, error: e.error });
		}
		for (const e of replayData.edges) {
			if (!seen.has(e.id)) {
				events.push({ t: Math.min(replayRange.end, Math.max(replayRange.start, e.lastSeenMs)), edge: e.id, error: e.errors > 0 });
			}
		}
		return events;
	}, [replayData, replayRange]);
	const replay = useReplay(replayEvents, replayRange);

	const projects = useMemo(() => {
		const seen = new Map<string, string>();
		for (const a of shown?.agents ?? []) seen.set(a.projectId, a.projectName);
		return Array.from(seen.entries()).sort((a, b) => a[1].localeCompare(b[1]));
	}, [shown]);

	const originChips = useMemo(() => {
		const counts = new Map<string, number>();
		for (const a of shown?.agents ?? []) counts.set(originKey(a), (counts.get(originKey(a)) ?? 0) + 1);
		const order = ["agent", "os/darwin", "os/windows", "os/linux", "os/"];
		return Array.from(counts.entries()).sort((a, b) => order.indexOf(a[0]) - order.indexOf(b[0]));
	}, [shown]);

	// What is drawn, after the project, origin and kind filters, and — in a
	// replay — only what has happened up to the playhead.
	const view = useMemo(() => {
		let agents = (shown?.agents ?? []).filter((a) => !hiddenProjects.has(a.projectId) && !hiddenOrigins.has(originKey(a)));
		const agentIds = new Set(agents.map((a) => a.id));
		const allOriginIds = new Set((shown?.agents ?? []).map((a) => a.id));
		// A call to another agent or computer on the map shows only while that one is shown too.
		let edges = (shown?.edges ?? []).filter(
			(e) => agentIds.has(e.from) && !hiddenKinds.has(e.kind) && (!allOriginIds.has(e.to) || agentIds.has(e.to))
		);
		if (replayOn) {
			edges = edges
				.filter((e) => replay.counts.has(e.id))
				.map((e) => {
					const c = replay.counts.get(e.id)!;
					return { ...e, calls: c.calls, errors: c.errors };
				});
			const origins = new Set(edges.flatMap((e) => [e.from, e.to]));
			agents = agents
				.filter((a) => origins.has(a.id))
				.map((a) => {
					const out = edges.filter((e) => e.from === a.id);
					return { ...a, calls: out.reduce((s, e) => s + e.calls, 0), errors: out.reduce((s, e) => s + e.errors, 0) };
				});
		}
		const reached = new Set(edges.map((e) => e.to));
		let targets = (shown?.targets ?? []).filter((t) => reached.has(t.id));
		if (replayOn) {
			targets = targets.map((t) => {
				const inbound = edges.filter((e) => e.to === t.id);
				return { ...t, calls: inbound.reduce((s, e) => s + e.calls, 0), errors: inbound.reduce((s, e) => s + e.errors, 0) };
			});
		}
		return { agents, edges, targets };
	}, [shown, hiddenKinds, hiddenProjects, hiddenOrigins, replayOn, replay.counts]);

	const counts = useMemo(() => {
		const c: Partial<Record<LiveTargetKind, number>> = {};
		for (const t of shown?.targets ?? []) c[t.kind] = (c[t.kind] ?? 0) + (t.folded ?? 1);
		return c;
	}, [shown]);

	// Positions come from the whole snapshot, not the filtered view, so nodes
	// hold their places while filters change and a replay grows.
	const basePositions = useMemo(
		() =>
			ringsLayout(
				(shown?.agents ?? []).map((a) => ({
					id: a.id,
					group: `${a.projectName}\u0000${a.projectId}\u0000${a.origin}`,
					sortKey: `${a.os}\u0000${a.service}\u0000${a.environment}`,
				})),
				(shown?.targets ?? []).map((t) => ({ id: t.id, kind: t.kind === "service" ? "host" : t.kind, sortKey: `${t.kind}\u0000${t.folded ? "￿" : t.target.toLowerCase()}` }))
			),
		[shown]
	);
	const drawnFanout = useMemo(
		() => (fanoutDepth === 0 ? [] : (shown?.fanout ?? []).filter((f) => f.level <= fanoutDepth)),
		[shown, fanoutDepth]
	);
	const positions = useMemo(
		() =>
			drawnFanout.length
				? fanoutLayout(
						basePositions,
						drawnFanout.map((f) => ({ id: f.id, parentId: f.parentId, level: f.level, sortKey: f.label.toLowerCase() }))
					)
				: basePositions,
		[basePositions, drawnFanout]
	);
	const fanoutById = useMemo(() => new Map((shown?.fanout ?? []).map((f) => [f.id, f])), [shown]);

	const agentById = useMemo(() => new Map((shown?.agents ?? []).map((a) => [a.id, a])), [shown]);
	const targetById = useMemo(() => new Map((shown?.targets ?? []).map((t) => [t.id, t])), [shown]);
	const nameOf = useCallback(
		(id: string) => {
			const a = agentById.get(id);
			if (a) return a.service;
			const t = targetById.get(id);
			if (t) return targetLabel(t);
			return fanoutById.get(id)?.label ?? id;
		},
		[agentById, targetById, fanoutById]
	);

	const describeOrigin = useCallback(
		(a: LiveAgentNode) =>
			a.origin === "computer"
				? [a.service, osLabel(a.os), a.userName ? m.LIVE_TRAFFIC_COMPUTER_USER(a.userName) : "", a.projectName].filter(Boolean).join(" · ")
				: `${a.service} · ${m.LIVE_TRAFFIC_PROJECT_ENV(a.projectName, a.environment)}`,
		[m]
	);

	// Violations up to the playhead in a replay; all of the window otherwise.
	const violations = useMemo<LiveViolation[]>(() => {
		const all = shown?.violations ?? [];
		return replayOn ? all.filter((v) => v.timestampMs <= replay.playhead) : all;
	}, [shown, replayOn, replay.playhead]);
	const alertCounts = useMemo(() => {
		const byNode = new Map<string, number>();
		const byEdge = new Map<string, number>();
		for (const v of violations) {
			if (v.from) byNode.set(v.from, (byNode.get(v.from) ?? 0) + 1);
			if (v.from && v.to) byEdge.set(`${v.from}->${v.to}`, (byEdge.get(`${v.from}->${v.to}`) ?? 0) + 1);
		}
		return { byNode, byEdge };
	}, [violations]);

	const { nodes, edges } = useMemo(() => {
		const nodes: TrafficCanvasNode[] = [
			...view.agents.map((a) => ({
				id: a.id,
				kind: a.origin === "computer" ? ("computer" as const) : ("self" as const),
				icon: a.origin === "computer" ? computerIcon(a.os) : undefined,
				label: a.service,
				title: `${describeOrigin(a)} · ${m.TRAFFIC_CALLS(a.calls)}`,
				calls: a.calls,
				errors: a.errors,
				alerts: alertCounts.byNode.get(a.id),
			})),
			...view.targets.map((t) => ({
				id: t.id,
				kind: t.kind,
				label: targetLabel(t),
				title: `${m.TRAFFIC_KIND_SINGULAR[t.kind]}: ${targetLabel(t)} · ${m.TRAFFIC_CALLS(t.calls)}`,
				calls: t.calls,
				errors: t.errors,
			})),
		];
		const edges: TrafficCanvasEdge[] = view.edges.map((e) => ({
			id: e.id,
			from: e.from,
			to: e.to,
			kind: e.kind,
			calls: e.calls,
			errors: e.errors,
			title: `${nameOf(e.from)} → ${nameOf(e.to)} · ${edgeMeasure(e)}${e.via.length ? ` · ${e.via.join(", ")}` : ""}`,
			alerts: alertCounts.byEdge.get(e.id),
		}));
		if (!replayOn) {
			const drawn = new Set(view.targets.map((t) => t.id));
			for (const f of drawnFanout) {
				if (!drawn.has(f.parentId)) continue;
				drawn.add(f.id);
				nodes.push({
					id: f.id,
					kind: f.kind,
					label: f.label,
					title: `${nameOf(f.parentId)} › ${f.label} · ${m.TRAFFIC_CALLS(f.calls)}${f.errors ? ` · ${m.TRAFFIC_ERRORS(f.errors)}` : ""}`,
					calls: f.calls,
					errors: f.errors,
				});
				edges.push({
					id: `${f.parentId}->${f.id}`,
					from: f.parentId,
					to: f.id,
					kind: f.kind,
					calls: f.calls,
					errors: f.errors,
					title: `${nameOf(f.parentId)} › ${f.label}`,
				});
			}
		}
		return { nodes, edges };
	}, [view, nameOf, describeOrigin, m, alertCounts, drawnFanout, replayOn]);

	// Double-click: everything about one node, in a sheet.
	const openDetails = useCallback(
		(id: string) => {
			const a = agentById.get(id);
			if (a) {
				const links = !a.isCurrentProject
					? []
					: a.origin === "computer"
						? a.hostName
							? [{ href: `/visibility/computer?host=${encodeURIComponent(a.hostName)}`, label: m.LIVE_TRAFFIC_OPEN_COMPUTER }]
							: []
						: [
								{ href: `/agents/${a.agentKey}`, label: m.LIVE_TRAFFIC_OPEN_AGENT },
								{ href: `/agents/${a.agentKey}?tab=traffic`, label: m.LIVE_TRAFFIC_OPEN_TRAFFIC },
							];
				setOpenNode({
					violations: (shown?.violations ?? []).filter((v) => v.from === a.id),
					ref:
						a.origin === "computer"
							? { type: "computer", sourceId: a.sourceId, collectorId: a.collectorId, hostName: a.hostName }
							: { type: "agent", sourceId: a.sourceId, environment: a.environment, service: a.service },
					title: a.service,
					subtitle: describeOrigin(a),
					links,
					isCurrentProject: a.isCurrentProject,
					projectName: a.projectName,
				});
				return;
			}
			// A branch opens the target it belongs to.
			let rootId = id;
			while (fanoutById.has(rootId)) rootId = fanoutById.get(rootId)!.parentId;
			const t = targetById.get(rootId);
			// A folded "other" node stands for many targets; there is no one thing to open.
			if (!t || t.folded) return;
			setOpenNode({
				violations: (shown?.violations ?? []).filter((v) => v.to === t.id),
				ref: { type: "target", kind: t.kind, target: t.target },
				title: t.target,
				subtitle: [m.TRAFFIC_KIND_SINGULAR[t.kind], t.provider ? m.TRAFFIC_VIA(t.provider) : ""].filter(Boolean).join(" · "),
			});
		},
		[agentById, targetById, fanoutById, describeOrigin, m, shown]
	);

	// A click on a violation or a call: its span, when the span detail can
	// read it (the project open in the header); otherwise the agent or computer
	// it happened on, whose sheet lists its violations and recent calls.
	const openRow = useCallback(
		(
			row: { spanId: string; isCurrentProject: boolean; from: string },
			list: Array<{ spanId: string; isCurrentProject: boolean }>
		) => {
			if (row.isCurrentProject && row.spanId) {
				const rows = list.filter((r) => r.isCurrentProject && r.spanId).map((r) => ({ spanId: r.spanId }));
				setOpenSpan({ spanId: row.spanId, rows });
				return;
			}
			if (row.from) openDetails(row.from);
		},
		[openDetails]
	);

	const selected: Selected = useMemo(() => {
		if (!selectedId || !shown) return null;
		const agent = agentById.get(selectedId);
		if (agent) return { type: "origin", node: agent };
		const target = targetById.get(selectedId);
		if (target) return { type: "target", node: target };
		const branch = fanoutById.get(selectedId);
		if (branch) return { type: "branch", node: branch };
		const edge = shown.edges.find((e) => e.id === selectedId);
		return edge ? { type: "edge", edge } : null;
	}, [selectedId, shown, agentById, targetById, fanoutById]);

	const feed: LiveEvent[] = useMemo(() => {
		if (!shown) return [];
		if (!replayOn) return shown.events;
		const played: LiveEvent[] = [];
		for (const e of shown.events) {
			if (e.timestampMs <= replay.playhead) played.push(e);
			if (played.length >= 60) break;
		}
		return played;
	}, [shown, replayOn, replay.playhead]);

	const failedSources = shown?.sources.filter((s) => !s.ok).length ?? 0;
	const partialSources = shown?.sources.filter((s) => s.ok && s.partial).length ?? 0;
	const agentCount = view.agents.filter((a) => a.origin === "agent").length;
	const computerCount = view.agents.length - agentCount;
	const totalCalls = view.agents.reduce((s, a) => s + a.calls, 0);
	const totalErrors = view.agents.reduce((s, a) => s + a.errors, 0);
	const totalCost = view.agents.reduce((s, a) => s + a.cost, 0);

	const edgeRow = (e: LiveEdge, other: string) => (
		<li key={e.id}>
			<button
				type="button"
				onClick={() => setSelectedId(e.id)}
				className="flex w-full items-center justify-between gap-2 rounded-md border border-stone-200 px-2.5 py-1.5 text-left text-sm text-stone-700 transition hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:text-stone-200 dark:hover:bg-stone-900"
			>
				<span className="flex min-w-0 items-center gap-1.5">
					<span className={`size-2 shrink-0 rounded-full ${KIND_STYLE[e.kind].swatch}`} />
					<span className="truncate">{nameOf(other)}</span>
				</span>
				<span className={`shrink-0 text-xs tabular-nums ${e.errors ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
					{edgeMeasure(e)}
				</span>
			</button>
		</li>
	);

	const originLabel = (key: string) => (key === "agent" ? m.LIVE_TRAFFIC_ORIGIN_AGENTS : osLabel(key.slice(3)));

	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")} aria-label={m.LIVE_VIEW_OUTBOUND_LABEL}>
			<div className="flex flex-wrap items-center gap-2">
				{scopeControl}
				<button
					type="button"
					aria-pressed={threatsOnly}
					onClick={() => setThreatsOnly((v) => !v)}
					className={`rounded-md border px-2 py-1 text-xs font-medium transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 ${
						threatsOnly
							? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
							: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
					}`}
				>
					{m.SLV_THREATS_ONLY}
				</button>
				<label className="flex items-center gap-1 text-xs text-tertiary">
					<span>{m.LIVE_VIEW_ACTOR_LABEL}</span>
					<select
						value={actor ?? ""}
						onChange={(e) => {
							setActor(e.target.value || null);
							setSelectedId(null);
						}}
						className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
					>
						<option value="">{m.LIVE_VIEW_ALL_ACTORS}</option>
						{actors.map((a) => (
							<option key={a.id} value={a.id}>
								{a.label}
							</option>
						))}
					</select>
				</label>
				<div className="ml-auto flex flex-wrap items-center gap-2">
						<div role="group" aria-label={m.LIVE_TRAFFIC_WINDOW} className="flex items-center gap-1">
							{WINDOWS.map((w) => (
								<button
									key={w}
									type="button"
									aria-pressed={liveWindow === w}
									title={m.LIVE_TRAFFIC_WINDOW_LABELS[w]}
									onClick={() => {
										previous.current = null;
										setReplayData(null);
										setLiveWindow(w);
									}}
									className={`rounded-md border px-2 py-1 text-xs font-medium transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 ${
										liveWindow === w
											? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
											: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
									}`}
								>
									{w}
								</button>
							))}
						</div>
						<button
							type="button"
							onClick={startReplay}
							disabled={replayLoading || !data}
							title={m.LIVE_TRAFFIC_REPLAY_HINT}
							className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 dark:hover:bg-emerald-900/40"
						>
							{replayLoading ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
							{replayLoading ? m.TRAFFIC_REPLAY_LOADING : m.TRAFFIC_REPLAY}
						</button>
						<button
							type="button"
							onClick={() => {
								setReplayData(null);
								setLive((v) => (replayOn ? true : !v));
							}}
							aria-pressed={polling}
							className="inline-flex items-center gap-1.5 rounded-md border border-stone-200 bg-white px-2.5 py-1 text-xs font-medium text-stone-700 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-200 dark:hover:bg-stone-800"
						>
							{polling ? (
								<>
									<span className="relative flex size-2">
										<span className="absolute inline-flex size-full animate-ping rounded-full bg-emerald-400 opacity-75 motion-reduce:hidden" />
										<span className="relative inline-flex size-2 rounded-full bg-emerald-500" />
									</span>
									{m.LIVE_TRAFFIC_LIVE}
									<Pause className="size-3" aria-label={m.LIVE_TRAFFIC_PAUSE} />
								</>
							) : (
								<>
									<span className="size-2 rounded-full bg-stone-400" />
									{m.LIVE_TRAFFIC_PAUSED}
									<Play className="size-3" aria-label={m.LIVE_TRAFFIC_RESUME} />
								</>
							)}
						</button>
				</div>
			</div>
			<p className="text-xs text-tertiary">{m.LIVE_VIEW_OUTBOUND_REPLAY_NOTE}</p>
			{callouts.length ? (
				<ul className="flex flex-col gap-1" aria-label={m.SLV_CALLOUTS_LABEL}>
					{callouts.map((c) => {
						const Icon = THREAT_ICON[c.tone];
						return (
							<li key={c.id}>
								<button
									type="button"
									onClick={() => setSelectedId(c.selectId)}
									className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-sm text-secondary hover:bg-bg-secondary"
								>
									<Icon className={cx("mt-0.5 size-4 shrink-0", THREAT_TEXT[c.tone])} aria-hidden />
									<span>{outboundCalloutText(c)}</span>
								</button>
							</li>
						);
					})}
				</ul>
			) : null}

			<div className="flex min-h-0 flex-1 flex-col gap-3">
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-2">
						<Stat href="#live-feed" label={m.LIVE_TRAFFIC_ORIGIN_AGENTS} value={formatCount(agentCount)} />
						{shown?.includesComputers ? <Stat href="#live-feed" label={m.LIVE_TRAFFIC_COMPUTERS} value={formatCount(computerCount)} /> : null}
						<Stat href="#live-feed" label={m.TRAFFIC_EDGE_CALLS} value={formatCount(totalCalls)} />
						<Stat
							href="#live-feed"
							label={m.TRAFFIC_EDGE_ERRORS}
							value={formatCount(totalErrors)}
							tone={totalErrors ? "text-red-600 dark:text-red-400" : undefined}
						/>
						<Stat href="#live-feed" label={m.TRAFFIC_EDGE_COST} value={formatCost(totalCost)} />
						<Stat
							href="#live-violations"
							label={m.LIVE_TRAFFIC_VIOLATIONS}
							value={formatCount(violations.length)}
							tone={violations.length ? "text-red-600 dark:text-red-400" : undefined}
						/>
					</div>
					<div className="text-xs text-stone-500 dark:text-stone-400">
						{shown ? (
							<>
								{m.LIVE_TRAFFIC_SOURCES(shown.sources.length)}
								{failedSources ? (
									<span className="text-amber-700 dark:text-amber-400"> · {m.LIVE_TRAFFIC_SOURCES_FAILED(failedSources)}</span>
								) : null}
								{partialSources ? (
									<span className="text-amber-700 dark:text-amber-400" title={m.LIVE_TRAFFIC_SOURCES_PARTIAL_HINT}> · {m.LIVE_TRAFFIC_SOURCES_PARTIAL(partialSources)}</span>
								) : null}
								{` · ${m.LIVE_TRAFFIC_UPDATED(formatTime(new Date(shown.generatedAt).getTime()))}`}
							</>
						) : null}
						{error && data ? <span className="ml-2 text-amber-700 dark:text-amber-400">{m.LIVE_TRAFFIC_RETRYING}</span> : null}
					</div>
				</div>

				{replayOn ? (
					replayEvents.length === 0 ? (
						<div className="flex items-center justify-between rounded-lg border border-stone-200 p-2.5 text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
							{m.TRAFFIC_REPLAY_EMPTY}
							<button type="button" onClick={() => setReplayData(null)} aria-label={m.TRAFFIC_REPLAY_CLOSE} className="rounded-sm p-0.5 hover:text-stone-800 dark:hover:text-stone-100">
								<X className="size-4" />
							</button>
						</div>
					) : (
						<ReplayControls
							replay={replay}
							range={replayRange}
							total={replayEvents.length}
							truncated={replayData.eventsTruncated}
							onClose={() => setReplayData(null)}
						/>
					)
				) : null}

				<div className="flex flex-wrap items-center gap-3">
					<TrafficLegend<LiveTargetKind>
						kinds={LIVE_TARGET_KINDS}
						counts={counts}
						hidden={hiddenKinds}
						onToggle={(k) => setHiddenKinds((s) => toggle(s, k))}
					/>
					<div role="group" aria-label={m.LIVE_TRAFFIC_FANOUT} className="flex items-center gap-1">
						<span className="text-xs text-stone-500 dark:text-stone-400">{m.LIVE_TRAFFIC_FANOUT}</span>
						{([0, 1, 2] as const).map((d) => (
							<button
								key={d}
								type="button"
								aria-pressed={fanoutDepth === d}
								onClick={() => setFanoutDepth(d)}
								className={`rounded-full border px-2 py-0.5 text-xs transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 ${
									fanoutDepth === d
										? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
										: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
								}`}
							>
								{m.LIVE_TRAFFIC_FANOUT_OPTIONS[String(d)]}
							</button>
						))}
					</div>
					{originChips.length > 1 ? (
						<div role="group" aria-label={m.LIVE_TRAFFIC_ORIGINS} className="flex flex-wrap items-center gap-1.5">
							{originChips.map(([key, count]) => {
								const off = hiddenOrigins.has(key);
								const Icon = key === "agent" ? null : computerIcon(key.slice(3));
								return (
									<button
										key={key}
										type="button"
										aria-pressed={!off}
										onClick={() => setHiddenOrigins((s) => toggle(s, key))}
										className={`${CHIP} ${off ? CHIP_OFF : CHIP_ON}`}
									>
										{Icon ? <Icon className="size-3" aria-hidden /> : null}
										{originLabel(key)}
										<span className="tabular-nums text-stone-500 dark:text-stone-400">{count}</span>
									</button>
								);
							})}
						</div>
					) : null}
					{projects.length > 1 ? (
						<div role="group" aria-label={m.LIVE_TRAFFIC_PROJECTS} className="flex flex-wrap items-center gap-1.5">
							{projects.map(([id, name]) => {
								const off = hiddenProjects.has(id);
								return (
									<button
										key={id}
										type="button"
										aria-pressed={!off}
										onClick={() => setHiddenProjects((s) => toggle(s, id))}
										className={`${CHIP} ${off ? CHIP_OFF : CHIP_ON}`}
									>
										{name}
									</button>
								);
							})}
						</div>
					) : null}
				</div>
				<p className="text-xs text-stone-500 dark:text-stone-400">
					{m.TRAFFIC_MAP_HINT} · {m.LIVE_TRAFFIC_VIOLATIONS_HINT}
				</p>
				{shown && !shown.includesComputers ? (
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.LIVE_TRAFFIC_NO_COMPUTERS_ACCESS}</p>
				) : null}

				<div className="grid min-h-0 gap-3 lg:grid-cols-[minmax(0,1fr)_20rem]">
					<div className="min-w-0">
						{!shown && loading ? (
							<div className="flex min-h-[560px] items-center justify-center gap-2 rounded-lg border border-stone-200 text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
								<Loader2 className="size-4 animate-spin" />
								{m.LIVE_TRAFFIC_LOADING}
							</div>
						) : !shown && error ? (
							<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
								{error}
							</div>
						) : shown && shown.sources.length === 0 ? (
							<div className="flex min-h-[240px] items-center justify-center rounded-lg border border-dashed border-stone-200 p-6 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
								{m.LIVE_TRAFFIC_NO_SOURCES}
							</div>
						) : shown && (shown.agents.length === 0 || (!replayOn && view.agents.length === 0)) ? (
							<div className="flex min-h-[240px] items-center justify-center rounded-lg border border-dashed border-stone-200 p-6 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
								{threatsOnly ? m.LIVE_VIEW_OUT_EMPTY_NO_THREATS : actor ? m.LIVE_VIEW_OUT_EMPTY_ACTOR : m.LIVE_TRAFFIC_EMPTY}
							</div>
						) : (
							<TrafficCanvas
								nodes={nodes}
								edges={edges}
								positions={positions}
								selectedId={selectedId}
								// SHIELD: clicking the highlighted node or connection again clears it.
								onSelectNode={(id) => setSelectedId((current) => (current === id ? null : id))}
								onSelectEdge={(id) => setSelectedId((current) => (current === id ? null : id))}
								onClearSelection={() => setSelectedId(null)}
								pulses={replayOn ? replay.pulses : polling ? pulses : undefined}
								fresh={polling ? fresh : undefined}
								minHeightPx={560}
								onOpenNode={openDetails}
								layoutKey="live"
							/>
						)}
					</div>

					<aside className="flex min-w-0 flex-col gap-3">
						<section className="rounded-lg border border-stone-200 p-3 dark:border-stone-800">
							{!selected ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.LIVE_TRAFFIC_SELECTION_EMPTY}</p>
							) : (
								<SelectionDetail
									selected={selected}
									nameOf={nameOf}
									edges={shown?.edges ?? []}
									edgeRow={edgeRow}
									onClear={() => setSelectedId(null)}
								/>
							)}
						</section>

						{violations.length ? (
							<section id="live-violations" className="flex min-h-0 flex-col rounded-lg border border-red-200 p-3 dark:border-red-900/70">
								<h3 className="mb-2 flex items-center gap-1.5 text-xs uppercase tracking-wide text-red-600 dark:text-red-400">
									<ShieldAlert className="size-3.5" aria-hidden />
									{m.LIVE_TRAFFIC_VIOLATIONS} · {violations.length.toLocaleString()}
								</h3>
								<ol className="flex max-h-64 flex-col gap-1 overflow-y-auto">
									{violations.slice(0, 50).map((v) => (
										<li key={v.id}>
											<button
												type="button"
												disabled={!v.from && !(v.isCurrentProject && v.spanId)}
												aria-label={m.LIVE_NODE_OPEN_DETAIL(v.category || m.LIVE_TRAFFIC_VIOLATION_SOURCES[v.source])}
												onClick={() => {
													if (v.from) setSelectedId(v.to ? `${v.from}->${v.to}` : v.from);
													openRow(v, violations);
												}}
												className="flex w-full flex-col rounded-md px-2 py-1 text-left text-xs transition hover:bg-red-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-default dark:hover:bg-red-950/30"
											>
												<span className="flex items-center justify-between gap-2">
													<span className="flex min-w-0 items-center gap-1.5 text-stone-800 dark:text-stone-100">
														<span className={`size-1.5 shrink-0 rounded-full ${v.severity === "critical" ? "bg-red-600" : "bg-amber-500"}`} />
														<span className="truncate font-medium">{v.category || m.LIVE_TRAFFIC_VIOLATION_SOURCES[v.source]}</span>
													</span>
													<span className="shrink-0 tabular-nums text-stone-400">{formatTime(v.timestampMs)}</span>
												</span>
												<span className="truncate pl-3 text-stone-500 dark:text-stone-400">
													{m.LIVE_TRAFFIC_VIOLATION_SOURCES[v.source]} · {v.originName || m.LIVE_TRAFFIC_VIOLATION_UNATTRIBUTED}
													{v.to ? ` → ${nameOf(v.to)}` : ""} · {v.projectName}
													{v.action ? ` · ${v.action}` : ""}
												</span>
											</button>
										</li>
									))}
								</ol>
							</section>
						) : null}

						<section id="live-feed" className="flex min-h-0 flex-col rounded-lg border border-stone-200 p-3 dark:border-stone-800">
							<h3 className="mb-2 text-xs uppercase tracking-wide text-stone-400">{m.LIVE_TRAFFIC_FEED_TITLE}</h3>
							{!feed.length ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.LIVE_TRAFFIC_FEED_EMPTY}</p>
							) : (
								<ol className="flex max-h-112 flex-col gap-1 overflow-y-auto" aria-live={polling ? "polite" : "off"}>
									{feed.map((e) => {
										const origin = agentById.get(e.from);
										const Icon = origin?.origin === "computer" ? computerIcon(origin.os) : null;
										return (
											<li key={e.id}>
												<button
													type="button"
													aria-label={m.LIVE_NODE_OPEN_DETAIL(`${e.service} → ${e.target}`)}
													onClick={() => {
														setSelectedId(`${e.from}->${e.to}`);
														openRow(e, feed);
													}}
													className={`flex w-full flex-col rounded-md px-2 py-1 text-left text-xs transition hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:hover:bg-stone-900 ${
														!replayOn && freshEvents.has(e.id) ? "bg-emerald-50 dark:bg-emerald-950/30" : ""
													}`}
												>
													<span className="flex items-center justify-between gap-2">
														<span className="flex min-w-0 items-center gap-1.5 text-stone-700 dark:text-stone-200">
															<span className={`size-1.5 shrink-0 rounded-full ${e.error ? "bg-red-500" : KIND_STYLE[e.kind].swatch}`} />
															{Icon ? <Icon className="size-3 shrink-0 text-stone-400" aria-hidden /> : null}
															<span className="truncate">{`${e.service} → ${e.target}`}</span>
														</span>
														<span className="shrink-0 tabular-nums text-stone-400">{formatTime(e.timestampMs)}</span>
													</span>
													<span className="truncate pl-3 text-stone-500 dark:text-stone-400">
														{e.projectName}
														{e.spanName ? ` · ${e.spanName}` : ""}
														{e.error ? <span className="text-red-600 dark:text-red-400"> · {m.TRAFFIC_EDGE_STATUS_ERROR}</span> : null}
													</span>
												</button>
											</li>
										);
									})}
								</ol>
							)}
						</section>
					</aside>
				</div>
			</div>
			<LiveNodeSheet node={openNode} liveWindow={liveWindow} onClose={() => setOpenNode(null)} />
			<SpanDetailSheet
				spanId={openSpan?.spanId ?? null}
				navigationRows={openSpan?.rows}
				onSpanChange={(spanId) => setOpenSpan((cur) => (cur ? { ...cur, spanId } : cur))}
				onClose={() => setOpenSpan(null)}
			/>
		</section>
	);
}

function SelectionDetail({
	selected,
	nameOf,
	edges,
	edgeRow,
	onClear,
}: {
	selected: NonNullable<Selected>;
	nameOf: (id: string) => string;
	edges: LiveEdge[];
	edgeRow: (e: LiveEdge, other: string) => ReactNode;
	onClear: () => void;
}) {
	const m = getMessage();
	const isComputer = selected.type === "origin" && selected.node.origin === "computer";
	const eyebrow =
		selected.type === "origin"
			? isComputer
				? `${m.LIVE_TRAFFIC_COMPUTER} · ${osLabel(selected.node.os)}`
				: m.TRAFFIC_KIND_SINGULAR.agent
			: selected.type === "target"
				? m.TRAFFIC_KIND_SINGULAR[selected.node.kind]
				: selected.type === "branch"
					? m.LIVE_TRAFFIC_BRANCH(m.TRAFFIC_KIND_SINGULAR[selected.node.kind])
					: m.TRAFFIC_KIND_SINGULAR[selected.edge.kind];
	const title =
		selected.type === "origin"
			? selected.node.service
			: selected.type === "target"
				? targetLabel(selected.node)
				: selected.type === "branch"
					? selected.node.label
					: `${nameOf(selected.edge.from)} → ${nameOf(selected.edge.to)}`;
	const n = selected.type === "edge" ? selected.edge : selected.node;
	const cost = "cost" in n ? n.cost : 0;

	return (
		<div className="flex flex-col gap-3">
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<p className="text-[11px] uppercase tracking-wide text-stone-500 dark:text-stone-400">{eyebrow}</p>
					<h2 className="break-all text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
					{selected.type === "origin" ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{isComputer
								? [selected.node.userName ? m.LIVE_TRAFFIC_COMPUTER_USER(selected.node.userName) : "", selected.node.projectName].filter(Boolean).join(" · ")
								: m.LIVE_TRAFFIC_PROJECT_ENV(selected.node.projectName, selected.node.environment)}
						</p>
					) : selected.type === "target" && selected.node.provider ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.TRAFFIC_VIA(selected.node.provider)}</p>
					) : selected.type === "branch" ? (
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.LIVE_TRAFFIC_PART_OF(nameOf(selected.node.parentId))}</p>
					) : null}
				</div>
				<button
					type="button"
					aria-label={m.LIVE_TRAFFIC_CLEAR}
					title={m.LIVE_TRAFFIC_CLEAR}
					onClick={onClear}
					className="rounded-sm p-0.5 text-stone-400 hover:text-stone-700 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:hover:text-stone-200"
				>
					<X className="size-4" />
				</button>
			</div>

			<div className="grid grid-cols-2 gap-2">
				<Stat href="#live-selection-more" label={m.TRAFFIC_EDGE_CALLS} value={formatCount(n.calls)} />
				<Stat href="#live-selection-more" label={m.TRAFFIC_EDGE_ERRORS} value={formatCount(n.errors)} tone={n.errors ? "text-red-600 dark:text-red-400" : undefined} />
				{selected.type === "edge" && selected.edge.p50Ms ? <Stat href="#live-selection-more" label={m.TRAFFIC_EDGE_P50} value={formatMs(selected.edge.p50Ms)} /> : null}
				{cost ? <Stat href="#live-selection-more" label={m.TRAFFIC_EDGE_COST} value={formatCost(cost)} /> : null}
				{selected.type === "edge" && (selected.edge.inputTokens || selected.edge.outputTokens) ? (
					<Stat
						href="#live-selection-more"
						label={m.TRAFFIC_EDGE_TOKENS}
						value={`${formatCount(selected.edge.inputTokens)} / ${formatCount(selected.edge.outputTokens)}`}
					/>
				) : null}
				{selected.type === "edge" && selected.edge.seconds ? (
					<Stat href="#live-selection-more" label={m.LIVE_TRAFFIC_TIME_SPENT} value={`${Math.round(selected.edge.seconds / 60).toLocaleString()}m`} />
				) : null}
			</div>

			<div id="live-selection-more" />
			{selected.type === "edge" && selected.edge.via.length ? (
				<p className="text-xs text-stone-600 dark:text-stone-300">
					<span className="text-stone-400">{m.LIVE_TRAFFIC_VIA}: </span>
					{selected.edge.via.join(", ")}
				</p>
			) : null}

			{selected.type === "origin" ? (
				<>
					{selected.node.isCurrentProject ? (
						<div className="flex flex-wrap gap-2 text-xs">
							{isComputer ? (
								<Link href={`/visibility/computer?host=${encodeURIComponent(selected.node.hostName)}`} className={LINK}>
									{m.LIVE_TRAFFIC_OPEN_COMPUTER}
								</Link>
							) : (
								<>
									<Link href={`/agents/${selected.node.agentKey}`} className={LINK}>
										{m.LIVE_TRAFFIC_OPEN_AGENT}
									</Link>
									<Link href={`/agents/${selected.node.agentKey}?tab=traffic`} className={LINK}>
										{m.LIVE_TRAFFIC_OPEN_TRAFFIC}
									</Link>
								</>
							)}
						</div>
					) : (
						<p className="text-xs text-stone-500 dark:text-stone-400">
							{isComputer ? m.LIVE_TRAFFIC_OTHER_PROJECT_COMPUTER(selected.node.projectName) : m.LIVE_TRAFFIC_OTHER_PROJECT(selected.node.projectName)}
						</p>
					)}
					<div>
						<h3 className="mb-1 text-xs uppercase tracking-wide text-stone-400">{m.LIVE_TRAFFIC_CONNECTIONS}</h3>
						<ul className="flex flex-col gap-1">{edges.filter((e) => e.from === selected.node.id).map((e) => edgeRow(e, e.to))}</ul>
					</div>
				</>
			) : selected.type === "target" ? (
				<div>
					<h3 className="mb-1 text-xs uppercase tracking-wide text-stone-400">{m.LIVE_TRAFFIC_USED_BY}</h3>
					<ul className="flex flex-col gap-1">{edges.filter((e) => e.to === selected.node.id).map((e) => edgeRow(e, e.from))}</ul>
				</div>
			) : null}
		</div>
	);
}
