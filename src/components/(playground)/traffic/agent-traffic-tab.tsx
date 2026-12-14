"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import { Loader2, Play, RefreshCw } from "lucide-react";
import getMessage from "@/constants/messages";
import { getData } from "@/utils/api";
import type { AgentTraffic, TrafficReplay, TrafficTarget } from "@/lib/platform/traffic/agent-traffic";
import { hubLayout } from "@/lib/platform/traffic/layout";
import type { TrafficTargetKind } from "@/lib/platform/traffic/targets";
import TrafficCanvas, { type TrafficCanvasEdge, type TrafficCanvasNode } from "./traffic-canvas";
import TrafficTimeline, { type TimeSelection } from "./traffic-timeline";
import { TrafficLegend } from "./traffic-kinds";
import { formatCost, formatCount, formatDateTime } from "./traffic-format";
import ReplayControls from "./replay-controls";
import { useReplay, type ReplayEvent } from "./use-replay";

const TrafficEdgePanel = dynamic(() => import("./traffic-edge-panel"), { ssr: false, loading: () => null });

const PRESETS = { "15m": 15 * 60_000, "1h": 3_600_000, "6h": 6 * 3_600_000, "24h": 24 * 3_600_000, "7d": 7 * 24 * 3_600_000 } as const;
type Preset = keyof typeof PRESETS;

const HUB_ID = "self";

interface AgentTrafficTabProps {
	agentKey: string;
	agentName: string;
}

async function fetchTraffic(agentKey: string, start: number, end: number): Promise<AgentTraffic> {
	const qs = new URLSearchParams({ start: new Date(start).toISOString(), end: new Date(end).toISOString() });
	const body = (await getData({ url: `/api/agents/${agentKey}/traffic?${qs}`, method: "GET" })) as {
		data?: { traffic?: AgentTraffic };
		err?: string;
	};
	if (body?.err) throw new Error(body.err);
	if (!body?.data?.traffic) throw new Error(getMessage().TRAFFIC_ERROR_LOAD_FAILED);
	return body.data.traffic;
}

/** SHIELD: drill-down (drill3) — with `href` (an anchor), the figure jumps to what it counts on this page. */
function Stat({ label, value, tone, href }: { label: string; value: string; tone?: string; href?: string }) {
	const body = (
		<>
			<div className="text-[11px] text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`text-sm font-semibold tabular-nums ${tone ?? "text-stone-900 dark:text-stone-100"}`}>{value}</div>
		</>
	);
	if (!href) return <div className="min-w-24 rounded-md border border-stone-200 px-3 py-1.5 dark:border-stone-800">{body}</div>;
	return (
		<a href={href} className="min-w-24 rounded-md border border-stone-200 px-3 py-1.5 dark:border-stone-800">
			{body}
		</a>
	);
}

/**
 * An agent's traffic reassembled: the agent at the hub and everything it
 * reached around it, over a window the viewer picks and can narrow by
 * dragging across the timeline. Clicking a spoke follows that conversation
 * down to its spans.
 */
export default function AgentTrafficTab({ agentKey, agentName }: AgentTrafficTabProps) {
	const m = getMessage();
	const [preset, setPreset] = useState<Preset>("1h");
	const [base, setBase] = useState(() => {
		const end = Date.now();
		return { start: end - PRESETS["1h"], end };
	});
	const [selection, setSelection] = useState<TimeSelection | null>(null);
	const [baseTraffic, setBaseTraffic] = useState<AgentTraffic | null>(null);
	const [focusTraffic, setFocusTraffic] = useState<AgentTraffic | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [hidden, setHidden] = useState<Set<TrafficTargetKind>>(new Set());
	const [selectedId, setSelectedId] = useState<string | null>(null);
	const [replayData, setReplayData] = useState<TrafficReplay | null>(null);
	const [replayLoading, setReplayLoading] = useState(false);
	const replayOn = replayData !== null;

	const choosePreset = useCallback((next: Preset) => {
		const end = Date.now();
		setPreset(next);
		setSelection(null);
		setSelectedId(null);
		setReplayData(null);
		setBase({ start: end - PRESETS[next], end });
	}, []);

	useEffect(() => {
		let cancelled = false;
		setLoading(true);
		setError(null);
		fetchTraffic(agentKey, base.start, base.end)
			.then((traffic) => !cancelled && setBaseTraffic(traffic))
			.catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
			.finally(() => !cancelled && setLoading(false));
		return () => {
			cancelled = true;
		};
	}, [agentKey, base]);

	useEffect(() => {
		if (!selection) {
			setFocusTraffic(null);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setError(null);
		fetchTraffic(agentKey, selection.start, selection.end)
			.then((traffic) => !cancelled && setFocusTraffic(traffic))
			.catch((e) => !cancelled && setError(e instanceof Error ? e.message : String(e)))
			.finally(() => !cancelled && setLoading(false));
		return () => {
			cancelled = true;
		};
	}, [agentKey, selection]);

	const traffic = selection ? focusTraffic : baseTraffic;
	const range = selection ?? base;

	const startReplay = useCallback(async () => {
		setReplayLoading(true);
		setError(null);
		try {
			const qs = new URLSearchParams({ start: new Date(range.start).toISOString(), end: new Date(range.end).toISOString() });
			const body = (await getData({ url: `/api/agents/${agentKey}/traffic/replay?${qs}`, method: "GET" })) as {
				data?: TrafficReplay;
				err?: string;
			};
			if (body?.err) throw new Error(body.err);
			setSelectedId(null);
			setReplayData(body?.data ?? { window: { start: "", end: "" }, events: [], truncated: false });
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		} finally {
			setReplayLoading(false);
		}
	}, [agentKey, range.start, range.end]);

	// Each call becomes an event on the spoke it travelled; a call to a target
	// folded into "other" travels the "other" spoke. A spoke whose calls fell
	// outside a truncated replay still appears, at its last call.
	const replayEvents = useMemo<ReplayEvent[]>(() => {
		if (!replayData || !traffic) return [];
		const ids = new Set(traffic.targets.map((t) => t.id));
		const edgeFor = (kind: string, target: string) => {
			const id = `${kind}:${target}`;
			if (ids.has(id)) return `edge:${id}`;
			const other = `${kind}:__other__`;
			return ids.has(other) ? `edge:${other}` : null;
		};
		const events: ReplayEvent[] = [];
		const seen = new Set<string>();
		for (const e of replayData.events) {
			const edge = edgeFor(e.kind, e.target);
			if (!edge) continue;
			seen.add(edge);
			events.push({ t: e.t, edge, error: e.error });
		}
		for (const t of traffic.targets) {
			const edge = `edge:${t.id}`;
			if (!seen.has(edge)) events.push({ t: Math.min(range.end, Math.max(range.start, t.lastSeenMs)), edge, error: false });
		}
		return events;
	}, [replayData, traffic, range.start, range.end]);
	const replay = useReplay(replayEvents, range);

	const visibleTargets = useMemo(
		() => (traffic?.targets ?? []).filter((t) => !hidden.has(t.kind)),
		[traffic, hidden]
	);
	const counts = useMemo(() => {
		const c: Partial<Record<TrafficTargetKind, number>> = {};
		for (const t of traffic?.targets ?? []) c[t.kind] = (c[t.kind] ?? 0) + (t.folded ?? 1);
		return c;
	}, [traffic]);

	const positions = useMemo(
		() =>
			hubLayout(
				HUB_ID,
				visibleTargets.map((t) => ({ id: t.id, kind: t.kind, sortKey: t.folded ? "￿" : t.target.toLowerCase() }))
			),
		[visibleTargets]
	);

	const { nodes, edges } = useMemo(() => {
		const label = (t: TrafficTarget) => (t.folded ? m.TRAFFIC_OTHER_LABEL(t.folded) : t.target);
		const describe = (t: TrafficTarget) =>
			[
				`${m.TRAFFIC_KIND_SINGULAR[t.kind]}: ${label(t)}`,
				t.provider ? m.TRAFFIC_VIA(t.provider) : "",
				m.TRAFFIC_CALLS(t.calls),
				t.errors ? m.TRAFFIC_ERRORS(t.errors) : "",
				t.cost ? formatCost(t.cost) : "",
			]
				.filter(Boolean)
				.join(" · ");
		const hubCalls = traffic?.totals.spans ?? 0;
		const nodes: TrafficCanvasNode[] = [
			{
				id: HUB_ID,
				kind: "self",
				label: agentName,
				title: `${agentName} · ${m.TRAFFIC_CALLS(hubCalls)}`,
				calls: Math.max(hubCalls, ...visibleTargets.map((t) => t.calls)),
				errors: traffic?.totals.errors ?? 0,
			},
			...visibleTargets.map((t) => ({ id: t.id, kind: t.kind, label: label(t), title: describe(t), calls: t.calls, errors: t.errors })),
		];
		const edges: TrafficCanvasEdge[] = visibleTargets.map((t) => ({
			id: `edge:${t.id}`,
			from: HUB_ID,
			to: t.id,
			kind: t.kind,
			calls: t.calls,
			errors: t.errors,
			title: `${agentName} → ${describe(t)}`,
		}));
		if (!replayOn) return { nodes, edges };
		// In a replay the map grows: a spoke appears with its first call and
		// thickens with each one after.
		const played = edges
			.filter((e) => replay.counts.has(e.id))
			.map((e) => ({ ...e, calls: replay.counts.get(e.id)!.calls, errors: replay.counts.get(e.id)!.errors }));
		const reached = new Set(played.map((e) => e.to));
		const hub = { ...nodes[0], calls: Math.max(1, replay.played), errors: played.reduce((s, e) => s + e.errors, 0) };
		const playedNodes = nodes.slice(1).filter((n) => reached.has(n.id)).map((n) => {
			const c = replay.counts.get(`edge:${n.id}`)!;
			return { ...n, calls: c.calls, errors: c.errors };
		});
		return { nodes: [hub, ...playedNodes], edges: played };
	}, [visibleTargets, traffic, agentName, m, replayOn, replay.counts, replay.played]);

	const selectedTarget = useMemo(() => {
		if (!selectedId) return null;
		const id = selectedId.startsWith("edge:") ? selectedId.slice(5) : selectedId;
		return traffic?.targets.find((t) => t.id === id) ?? null;
	}, [selectedId, traffic]);

	const toggleKind = (kind: TrafficTargetKind) =>
		setHidden((prev) => {
			const next = new Set(prev);
			if (next.has(kind)) next.delete(kind);
			else next.add(kind);
			return next;
		});

	const totals = traffic?.totals;

	return (
		<div className="space-y-3">
			<div className="flex flex-wrap items-center justify-between gap-2">
				<div className="flex flex-wrap items-center gap-1.5">
					{(Object.keys(PRESETS) as Preset[]).map((p) => (
						<button
							key={p}
							type="button"
							aria-pressed={preset === p && !selection}
							onClick={() => choosePreset(p)}
							className={`rounded-md border px-2.5 py-1 text-xs font-medium transition focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 ${
								preset === p
									? "border-stone-900 bg-stone-900 text-white dark:border-stone-100 dark:bg-stone-100 dark:text-stone-900"
									: "border-stone-200 bg-white text-stone-600 hover:bg-stone-50 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
							}`}
						>
							{m.TRAFFIC_PRESET_LABELS[p]}
						</button>
					))}
					<button
						type="button"
						onClick={startReplay}
						disabled={replayLoading || !traffic || traffic.targets.length === 0}
						title={m.LIVE_TRAFFIC_REPLAY_HINT}
						className="inline-flex items-center gap-1.5 rounded-md border border-emerald-300 bg-emerald-50 px-2.5 py-1 text-xs font-medium text-emerald-800 transition hover:bg-emerald-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 disabled:cursor-not-allowed disabled:opacity-50 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200 dark:hover:bg-emerald-900/40"
					>
						{replayLoading ? <Loader2 className="size-3.5 animate-spin" /> : <Play className="size-3.5" />}
						{replayLoading ? m.TRAFFIC_REPLAY_LOADING : m.TRAFFIC_REPLAY}
					</button>
					<button
						type="button"
						onClick={() => choosePreset(preset)}
						aria-label={m.TRAFFIC_REFRESH}
						title={m.TRAFFIC_REFRESH}
						className="inline-flex size-7 items-center justify-center rounded-md border border-stone-200 bg-white text-stone-600 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:bg-stone-900 dark:text-stone-300 dark:hover:bg-stone-800"
					>
						<RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />
					</button>
				</div>
				<div className="flex flex-wrap gap-2">
					<Stat href="#agent-traffic-map" label={m.TRAFFIC_TOTAL_SPANS} value={formatCount(totals?.spans ?? 0)} />
					<Stat href="#agent-traffic-map" label={m.TRAFFIC_TOTAL_TRACES} value={formatCount(totals?.traces ?? 0)} />
					<Stat
						href="#agent-traffic-map"
						label={m.TRAFFIC_TOTAL_ERRORS}
						value={formatCount(totals?.errors ?? 0)}
						tone={totals?.errors ? "text-red-600 dark:text-red-400" : undefined}
					/>
					<Stat href="#agent-traffic-map" label={m.TRAFFIC_TOTAL_COST} value={formatCost(totals?.cost ?? 0)} />
				</div>
			</div>

			{baseTraffic ? (
				<TrafficTimeline
					buckets={baseTraffic.timeline}
					bucketSeconds={baseTraffic.bucketSeconds}
					selection={selection}
					onSelect={(next) => {
						setSelectedId(null);
						setReplayData(null);
						setSelection(next);
					}}
					playhead={replayOn ? replay.playhead : undefined}
				/>
			) : null}

			{replayOn ? (
				replayData.events.length === 0 && replayEvents.length === 0 ? (
					<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRAFFIC_REPLAY_EMPTY}</p>
				) : (
					<ReplayControls
						replay={replay}
						range={range}
						total={replayEvents.length}
						truncated={replayData.truncated}
						onClose={() => setReplayData(null)}
					/>
				)
			) : null}

			<div className="flex flex-wrap items-center justify-between gap-2">
				<TrafficLegend counts={counts} hidden={hidden} onToggle={toggleKind} />
				{selection ? (
					<div className="flex items-center gap-2 text-xs text-stone-600 dark:text-stone-300">
						<span>{m.TRAFFIC_SELECTION(formatDateTime(selection.start), formatDateTime(selection.end))}</span>
						<button
							type="button"
							onClick={() => {
								setReplayData(null);
								setSelection(null);
							}}
							className="rounded-md border border-stone-200 px-2 py-0.5 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:hover:bg-stone-800"
						>
							{m.TRAFFIC_CLEAR_SELECTION}
						</button>
					</div>
				) : null}
			</div>

			{error ? (
				<div className="rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/40 dark:text-red-300">
					{error}
				</div>
			) : !traffic && loading ? (
				<div className="flex min-h-[520px] items-center justify-center gap-2 rounded-lg border border-stone-200 text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
					<Loader2 className="size-4 animate-spin" />
					{m.TRAFFIC_LOADING}
				</div>
			) : traffic && traffic.targets.length === 0 ? (
				<div className="flex min-h-[240px] items-center justify-center rounded-lg border border-dashed border-stone-200 p-6 text-center text-sm text-stone-500 dark:border-stone-800 dark:text-stone-400">
					{m.TRAFFIC_EMPTY}
				</div>
			) : traffic ? (
				<>
					<div id="agent-traffic-map" />
					<TrafficCanvas
						nodes={nodes}
						edges={edges}
						positions={positions}
						selectedId={selectedId}
						// SHIELD: clicking the highlighted node or connection again clears it.
						onSelectNode={(id) => setSelectedId((current) => (id === HUB_ID || current === id ? null : id))}
						onSelectEdge={(id) => setSelectedId((current) => (current === id ? null : id))}
						onClearSelection={() => setSelectedId(null)}
						pulses={replayOn ? replay.pulses : undefined}
						onOpenNode={(id) => id !== HUB_ID && setSelectedId(id)}
						layoutKey={`agent.${agentKey}`}
					/>
					<p className="text-xs text-stone-500 dark:text-stone-400">{m.TRAFFIC_MAP_HINT}</p>
					{traffic.truncated ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.TRAFFIC_TRUNCATED}</p> : null}
				</>
			) : null}

			<TrafficEdgePanel
				agentKey={agentKey}
				agentName={agentName}
				target={selectedTarget}
				range={range}
				onClose={() => setSelectedId(null)}
			/>
		</div>
	);
}
