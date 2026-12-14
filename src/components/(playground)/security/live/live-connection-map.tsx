"use client";

/**
 * SHIELD: live connection map — who is talking to what, right now. The
 * centerpiece of Security → Live: client groups, Edge, apps and routes, what
 * attacks reached, and agents with their tools, updated every 8 seconds.
 *
 * One read (/api/security/live/map), asked again while the tab is visible and
 * the person has not paused it; the server answers every viewer of the
 * environment from one cached aggregate of the last 5 minutes. Filters: only
 * threats, one app, one actor; clients grouped by network, country or client
 * type. Plain sentences above the map say what matters most and open the node
 * they are about. Click (or Enter on) a node or an edge for its side panel.
 *
 * Reusable: `compact` draws a shorter map for other Security screens (the AI
 * Defense command center embeds it with the agents in focus).
 *
 * SHIELD: live map replay — "Replay" watches a past window frame by frame
 * (replay-controls.tsx): one read for the whole window, the layout fixed over
 * it, each frame's counts and threat, markers to jump to. A paused frame's
 * side panel reads that moment only. `?replay=<from>,<to>&t=<frame>` opens a
 * replay at a frame, so "watch this attack" is a link; it stays on this page.
 */

import { CrawlerLegend } from "@/components/(playground)/security/crawlers/crawler-badge";
import { crawlerName } from "@/components/(playground)/security/crawlers/labels";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pause, Play, RefreshCw } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import ActiveFilters from "@/components/charts/active-filters";
import ChartFrame from "@/components/charts/chart-frame";
import { Note, SURFACE } from "@/components/(playground)/command-center/frame/parts";
import { useLivePoll } from "@/components/(playground)/command-center/frame/use-live-poll";
import { ago } from "@/components/(playground)/security/command-center/format";
import getMessage from "@/constants/messages";
import { NODE_SIDES, type NodeSide } from "@/lib/security/networks/shared";
import { settingsHref } from "@/lib/security/rules/view";
import { CLIENT_GROUPINGS, LIVE_NODE_KINDS, SLV_API, SLV_OTHER, type LiveNodeKind, SLV_MAX_BACKOFF_MS, SLV_POLL_MS, type ClientGrouping, type LiveCallout, type LiveMapView } from "@/lib/security/live/shared";
import { EDGE_INSTANCES_PATH, RASP_RULES_PATH } from "@/lib/security/waf-rasp-links";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { cx } from "@/utils/cx";
import {
	clampFrame,
	frameRange,
	frameView,
	nodeScale,
	parseReplayLink,
	presetWindow,
	replayUrl,
	seriesOf,
	withReplayLink,
	type ReplaySpeed,
	type ReplayWindow,
} from "@/lib/security/live/replay";
import ConnectionGraph, { type GraphSelection } from "./connection-graph";
import { fmtMoment, ReplayEvents, ReplayPicker, ReplayTimeline, usePlayback, useReplayData } from "./replay-controls";
import { edgeLabel, fmtCount, fmtRate, nodeLabel, nodeTitle, oursTag } from "./labels";
import LivePanel from "./live-panel";
import { THREAT_ICON, THREAT_TEXT, ThreatLegend } from "./threat-style";
import { useLiveActions } from "./use-live-actions";

export type LiveMapFiltersInput = { group?: ClientGrouping; app?: string | null; actor?: string | null; threatsOnly?: boolean; crawler?: string | null; side?: NodeSide };

/** The map's read, with the filters the person chose. */
export function liveMapUrl(f: { group: ClientGrouping; app: string | null; actor: string | null; threatsOnly: boolean; crawler?: string | null; side?: NodeSide; expand?: LiveNodeKind[] }): string {
	const params = new URLSearchParams({ group: f.group });
	if (f.app) params.set("app", f.app);
	if (f.actor) params.set("actor", f.actor);
	if (f.threatsOnly) params.set("threats", "1");
	if (f.crawler) params.set("crawler", f.crawler);
	if (f.side && f.side !== "all") params.set("side", f.side);
	if (f.expand?.length) params.set("expand", f.expand.join(","));
	return `${SLV_API}/map?${params.toString()}`;
}

/** What the Crawlers facet shows for a value. */
export function crawlerFilterLabel(value: string): string {
	const m = getMessage();
	if (value === "any") return m.CRAWL_FILTER_ANY;
	if (value === "verified") return m.CRAWL_FILTER_VERIFIED;
	if (value === "spoofed") return m.CRAWL_FILTER_SPOOFED;
	return crawlerName(value);
}

/** The plain sentence of one callout. */
export function calloutText(c: LiveCallout, group: ClientGrouping): string {
	const m = getMessage();
	const attack = c.attack ? (m.RASP_ATTACK_LABELS[c.attack] ?? c.attack) : "";
	const who = c.kind === "agent_denied" || c.kind === "rasp_blocked" || c.kind === "rasp_through" ? c.subject : nodeTitle({ kind: "client", key: c.subject, label: c.subject }, group);
	return m.SLV_CALLOUT[c.kind]({ count: c.count, who, target: c.target, attack });
}

export default function LiveConnectionMap({ compact = false, initial = {}, title }: { compact?: boolean; initial?: LiveMapFiltersInput; title?: string }) {
	const m = getMessage();
	const project = useRootStore(getCurrentProject) as { id?: string; name?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [group, setGroup] = useState<ClientGrouping>(initial.group ?? "network");
	const [app, setApp] = useState<string | null>(initial.app ?? null);
	const [actor, setActor] = useState<string | null>(initial.actor ?? null);
	const [threatsOnly, setThreatsOnly] = useState(initial.threatsOnly ?? false);
	// SHIELD: crawler handling — the Crawlers facet: any, verified, spoofed, or one crawler.
	const [crawler, setCrawler] = useState<string | null>(initial.crawler ?? null);
	// SHIELD: our networks — Ours / Others / All.
	const [side, setSide] = useState<NodeSide>(initial.side ?? "all");
	// SHIELD: expand others — kinds whose "others" node was clicked open (live only; a replay keeps its read's folding).
	const [expand, setExpand] = useState<LiveNodeKind[]>([]);
	const [paused, setPaused] = useState(false);
	const [selected, setSelected] = useState<GraphSelection | null>(null);
	const [now, setNow] = useState(() => Date.now());
	// SHIELD: live map replay — the replayed window (null: live), the frame shown, playback.
	const router = useRouter();
	const pathname = usePathname();
	const [replay, setReplay] = useState<{ window: ReplayWindow; bucketMs: number | null } | null>(null);
	const [frame, setFrameState] = useState(0);
	const [playing, setPlaying] = useState(false);
	const [speed, setSpeed] = useState<ReplaySpeed>(1);
	const [copied, setCopied] = useState(false);

	const url = projectId ? liveMapUrl({ group, app, actor, threatsOnly, crawler, side, expand }) : null;
	const poll = useLivePoll<LiveMapView>(url, `${projectId ?? ""}|${configId ?? ""}`, {
		intervalMs: SLV_POLL_MS.map,
		minIntervalMs: SLV_POLL_MS.map,
		maxBackoffMs: SLV_MAX_BACKOFF_MS,
		paused: paused || !!replay,
		failed: m.SLV_LOAD_FAILED,
	});
	// An answer without the map's shape is treated as no answer, never drawn half.
	const liveData = poll.data && Array.isArray(poll.data.nodes) && Array.isArray(poll.data.edges) ? poll.data : null;
	const actions = useLiveActions(poll.refresh);

	const replayed = useReplayData(projectId && replay ? replayUrl(replay.window, { group, app, actor, threatsOnly, crawler, side }, replay.bucketMs) : null);
	const rv = replay && replayed.data ? replayed.data : null;
	const shownFrame = rv ? clampFrame(rv, frame) : 0;
	const frameData = useMemo(() => (rv ? frameView(rv, shownFrame) : null), [rv, shownFrame]);
	const scale = useMemo(() => (rv && frameData ? nodeScale(rv, frameData) : null), [rv, frameData]);
	const range = rv ? frameRange(rv, shownFrame) : null;
	const data = replay ? frameData : liveData;
	const setFrame = useCallback((i: number) => setFrameState(i), []);
	usePlayback(rv, shownFrame, setFrame, playing, setPlaying, speed);

	// A link that opens a replay (?replay=<from>,<to>&t=<frame>), read once on arrival.
	useEffect(() => {
		const link = parseReplayLink(new URLSearchParams(window.location.search), Date.now());
		if (link) {
			setReplay({ window: link.window, bucketMs: null });
			setFrameState(link.frame);
		}
	}, []);
	// The address follows the replay while it rests on a frame (not on every frame while playing).
	useEffect(() => {
		if (playing || !pathname) return;
		const query = withReplayLink(window.location.search, replay ? { window: replay.window, frame: shownFrame } : null);
		const next = query ? `${pathname}?${query}` : pathname;
		if (next !== `${pathname}${window.location.search}`) router.replace(next, { scroll: false });
	}, [replay, shownFrame, playing, pathname]); // eslint-disable-line react-hooks/exhaustive-deps

	const startReplay = (w: ReplayWindow, bucketMs: number | null = null) => {
		setSelected(null);
		setPlaying(false);
		setFrameState(0);
		setReplay({ window: w, bucketMs });
	};
	const backToLive = () => {
		setPlaying(false);
		setSelected(null);
		setReplay(null);
	};
	const jumpTo = (i: number, pause = false) => {
		if (pause) setPlaying(false);
		setFrameState(rv ? clampFrame(rv, i) : i);
	};
	const copyLink = () => {
		if (!replay || !pathname) return;
		const query = withReplayLink(window.location.search, { window: replay.window, frame: shownFrame });
		void navigator.clipboard
			?.writeText(`${window.location.origin}${pathname}?${query}`)
			.then(() => {
				setCopied(true);
				setTimeout(() => setCopied(false), 4_000);
			})
			.catch(() => undefined);
	};
	// Opening a node or link while playing pauses there: its panel reads that frame's moment.
	const select = (s: GraphSelection | null) => {
		// SHIELD: expand others — on the live map, an "others" node opens its column instead of a panel.
		if (s?.type === "node" && !replay && s.id.endsWith(`:${SLV_OTHER}`)) {
			const kind = s.id.slice(0, s.id.indexOf(":")) as LiveNodeKind;
			if ((LIVE_NODE_KINDS as readonly string[]).includes(kind)) {
				setExpand((cur) => (cur.includes(kind) ? cur : [...cur, kind]));
				setSelected(null);
				return;
			}
		}
		if (s && playing) setPlaying(false);
		setSelected(s);
	};

	useEffect(() => {
		const timer = setInterval(() => setNow(Date.now()), 5_000);
		return () => clearInterval(timer);
	}, []);
	// A selection that left the map closes its panel.
	useEffect(() => {
		if (!selected || !data) return;
		const there = selected.type === "node" ? data.nodes.some((n) => n.id === selected.id) : data.edges.some((e) => e.id === selected.id);
		if (!there) setSelected(null);
	}, [data, selected]);

	const filters = useMemo(() => {
		const out = [];
		if (app) out.push({ id: "app", label: m.SLV_FILTER_APP(app), onClear: () => setApp(null) });
		if (actor) out.push({ id: "actor", label: m.SLV_FILTER_ACTOR(actor.startsWith("agent:") ? (data?.nodes.find((n) => n.id === `agent:${actor.slice(6)}`)?.label ?? actor.slice(6)) : actor), onClear: () => setActor(null) });
		if (threatsOnly) out.push({ id: "threats", label: m.SLV_FILTER_THREATS, onClear: () => setThreatsOnly(false) });
		if (crawler) out.push({ id: "crawler", label: m.CRAWL_FILTER_CHIP(crawlerFilterLabel(crawler)), onClear: () => setCrawler(null) });
		if (side !== "all") out.push({ id: "side", label: m.OURNET_SIDES[side], onClear: () => setSide("all") });
		for (const k of replay ? [] : expand) out.push({ id: `expand-${k}`, label: m.SLV_EXPANDED_CHIP(m.SLV_KIND_LABELS[k]), onClear: () => setExpand((cur) => cur.filter((x) => x !== k)) });
		return out;
	}, [app, actor, threatsOnly, crawler, side, expand, replay, data, m]);
	const clearAll = useCallback(() => {
		setApp(null);
		setActor(null);
		setThreatsOnly(false);
		setCrawler(null);
		setSide("all");
		setExpand([]);
	}, []);
	const crawlerNames = useMemo(() => Array.from(new Set([...(data?.nodes ?? []).map((n) => n.crawler?.name ?? "").filter(Boolean), ...(crawler && !["any", "verified", "spoofed"].includes(crawler) ? [crawler] : [])])).sort(), [data, crawler]);

	if (!projectId) return <Note>{m.SLV_NO_PROJECT}</Note>;
	if (poll.status === "locked") return <Note>{poll.error ?? m.SLV_LOCKED}</Note>;
	if (poll.status === "denied") return <Note>{poll.error ?? m.SLV_DENIED}</Note>;

	const nothingInstalled = !!data && data.parts.edge === "not_installed" && data.parts.rasp === "not_installed" && data.parts.agents !== "ok";
	const liveState = poll.status === "loading" && !data ? "loading" : poll.status === "error" && !data ? "error" : !data || data.nodes.length === 0 ? "empty" : "ready";
	const replayState =
		replayed.status === "loading" && !rv ? "loading" : replayed.status === "error" || replayed.status === "denied" ? "error" : !rv || rv.nodes.length === 0 ? "empty" : "ready";
	const state = replay ? replayState : liveState;
	const partial = !!data && Object.values(data.parts).some((p) => p === "failed");
	const scope = [project?.name || m.SLV_SCOPE_PROJECT, app].filter(Boolean).join(" · ");
	const emptyText = replay ? m.SLV_REPLAY_EMPTY : side === "ours" ? m.OURNET_EMPTY_OURS : threatsOnly ? m.SLV_EMPTY_NO_THREATS : nothingInstalled ? m.SLV_EMPTY_INSTALL : m.SLV_EMPTY_QUIET;

	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")} aria-label={title ?? m.SLV_MAP_TITLE}>
			<div className="flex flex-wrap items-center gap-2">
				<div className="flex items-center gap-1" role="group" aria-label={m.SLV_GROUP_LABEL}>
					{CLIENT_GROUPINGS.map((g) => (
						<Button key={g} size="xs" color={g === group ? "primary" : "secondary"} aria-pressed={g === group} onPress={() => setGroup(g)}>
							{m.SLV_GROUP_OPTIONS[g]}
						</Button>
					))}
				</div>
				<label className="flex items-center gap-1 text-xs text-tertiary">
					<span>{m.SLV_APP_LABEL}</span>
					<select
						value={app ?? ""}
						onChange={(e) => setApp(e.target.value || null)}
						className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
					>
						<option value="">{m.SLV_ALL_APPS}</option>
						{Array.from(new Set([...(data?.apps ?? []), ...(app ? [app] : [])])).map((a) => (
							<option key={a} value={a}>
								{a}
							</option>
						))}
					</select>
				</label>
				<Button size="xs" color={threatsOnly ? "primary" : "secondary"} aria-pressed={threatsOnly} onPress={() => setThreatsOnly((v) => !v)}>
					{m.SLV_THREATS_ONLY}
				</Button>
				<label className="flex items-center gap-1 text-xs text-tertiary">
					<span>{m.CRAWL_FILTER_LABEL}</span>
					<select
						value={crawler ?? ""}
						onChange={(e) => setCrawler(e.target.value || null)}
						className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
					>
						<option value="">{m.CRAWL_FILTER_ALL}</option>
						<option value="any">{m.CRAWL_FILTER_ANY}</option>
						<option value="verified">{m.CRAWL_FILTER_VERIFIED}</option>
						<option value="spoofed">{m.CRAWL_FILTER_SPOOFED}</option>
						{crawlerNames.map((n) => (
							<option key={n} value={n}>
								{crawlerName(n)}
							</option>
						))}
					</select>
				</label>
				<div className="flex items-center gap-1" role="group" aria-label={m.OURNET_SIDE_LABEL}>
					{NODE_SIDES.map((s) => (
						<Button key={s} size="xs" color={s === side ? "primary" : "secondary"} aria-pressed={s === side} onPress={() => setSide(s)}>
							{m.OURNET_SIDES[s]}
						</Button>
					))}
				</div>
				{replay ? (
					<span className="flex items-center gap-1.5 text-xs text-tertiary">
						<span className="size-2 rounded-full bg-fg-brand-primary" aria-hidden />
						{m.SLV_REPLAY_MODE}
					</span>
				) : (
					<span className="flex items-center gap-1.5 text-xs text-tertiary" aria-live="polite">
						<span className={paused ? "size-2 rounded-full bg-fg-quaternary" : "size-2 animate-pulse rounded-full bg-fg-success-secondary"} aria-hidden />
						{paused ? m.SLV_PAUSED : m.SLV_LIVE}
						{poll.updatedAt ? ` · ${m.SLV_UPDATED(ago(new Date(poll.updatedAt).toISOString(), now))}` : ""}
					</span>
				)}
				{replay ? null : (
					<div className="ml-auto flex items-center gap-1">
						<Button size="xs" color="secondary" iconLeading={paused ? Play : Pause} onPress={() => setPaused((p) => !p)}>
							{paused ? m.SLV_RESUME : m.SLV_PAUSE}
						</Button>
						<Button size="xs" color="secondary" iconLeading={RefreshCw} isLoading={poll.refreshing} onPress={poll.refresh}>
							{m.SLV_REFRESH}
						</Button>
					</div>
				)}
			</div>
			<div className="flex flex-wrap items-start gap-2">
				<span className="pt-1 text-xs font-medium text-secondary" title={m.SLV_REPLAY_HINT}>
					{m.SLV_REPLAY}
				</span>
				<ReplayPicker
					active={!!replay}
					window={replay?.window ?? null}
					bucketMs={replay?.bucketMs ?? null}
					onPreset={(p) => startReplay(presetWindow(p, Date.now()))}
					onCustom={(w) => startReplay(w)}
					onBucket={(b) => replay && startReplay(replay.window, b)}
				/>
			</div>
			{replay && rv ? (
				<ReplayTimeline
					view={rv}
					frame={shownFrame}
					playing={playing}
					speed={speed}
					onFrame={jumpTo}
					onPlaying={setPlaying}
					onSpeed={setSpeed}
					onBackToLive={backToLive}
					onCopyLink={copyLink}
					copied={copied}
				/>
			) : replay ? (
				<div className="flex items-center gap-2">
					<Button size="xs" color="secondary" onPress={backToLive}>
						{m.SLV_REPLAY_BACK_TO_LIVE}
					</Button>
					{replayed.status === "error" ? (
						<Button size="xs" color="secondary" onPress={replayed.retry}>
							{m.SLV_REPLAY_RETRY}
						</Button>
					) : null}
				</div>
			) : null}
			{rv ? (
				<ul className="flex flex-col gap-0.5 text-xs text-tertiary">
					{rv.coarsened ? <li>{m.SLV_REPLAY_COARSENED(m.SLV_REPLAY_BUCKET_LABEL(rv.bucketMs), m.SLV_REPLAY_BUCKET_LABEL(rv.coarsened.requestedMs), rv.coarsened.frames)}</li> : null}
					{rv.tier === "flagged" ? <li>{m.SLV_REPLAY_FLAGGED_NOTE}</li> : null}
					{rv.truncated.edge || rv.truncated.rasp || rv.truncated.agents ? <li>{m.SLV_REPLAY_TRUNCATED}</li> : null}
					{rv.frames[shownFrame]?.traffic !== undefined ? <li>{m.SLV_REPLAY_TRAFFIC(rv.frames[shownFrame].traffic ?? 0)}</li> : null}
				</ul>
			) : null}
			<ActiveFilters filters={filters} onClearAll={clearAll} />

			{!replay && poll.status === "error" && data ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{m.SLV_STALE(poll.error ?? m.SLV_LOAD_FAILED)}</span>
					<Button size="xs" color="secondary" onPress={poll.refresh}>
						{m.SLV_RETRY}
					</Button>
				</div>
			) : null}

			{!replay && data?.callouts.length ? (
				<ul className="flex flex-col gap-1" aria-label={m.SLV_CALLOUTS_LABEL}>
					{data.callouts.map((c) => {
						const Icon = THREAT_ICON[c.tone];
						const there = data.nodes.some((n) => n.id === c.nodeId);
						return (
							<li key={c.id}>
								<button
									type="button"
									disabled={!there}
									onClick={() => setSelected({ type: "node", id: c.nodeId })}
									className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-sm text-secondary hover:bg-bg-secondary disabled:cursor-default disabled:hover:bg-transparent"
								>
									<Icon className={cx("mt-0.5 size-4 shrink-0", THREAT_TEXT[c.tone])} aria-hidden />
									<span>{calloutText(c, group)}</span>
								</button>
							</li>
						);
					})}
				</ul>
			) : null}

			<ChartFrame
				title={title ?? m.SLV_MAP_TITLE}
				measure={m.SLV_MAP_MEASURE}
				period={rv ? m.SLV_REPLAY_PERIOD(fmtMoment(Date.parse(rv.from)), fmtMoment(Date.parse(rv.to))) : m.SLV_PERIOD_5M}
				scope={scope}
				state={state}
				error={replay ? replayed.error : poll.error}
				onRetry={replay ? replayed.retry : poll.refresh}
				empty={emptyText}
				partial={partial}
				hint={data?.folded.length ? m.SLV_FOLDED_HINT : undefined}
				table={
					<div className="flex flex-col gap-3">
						{rv && range ? (
							<p className="text-xs font-medium text-secondary">
								{m.SLV_REPLAY_TABLE_FRAME}: {fmtMoment(range.from)} – {fmtMoment(range.to)}
							</p>
						) : null}
						<table className="w-full text-xs" aria-label={m.SLV_TABLE_NODES}>
							<caption className="py-1 text-left text-xs font-medium text-secondary">{m.SLV_TABLE_NODES}</caption>
							<thead>
								<tr className="text-left text-tertiary">
									<th className="py-1 font-medium">{m.SLV_COL_NODE}</th>
									<th className="py-1 font-medium">{m.SLV_COL_WHY}</th>
									<th className="py-1 font-medium">{m.SLV_COL_THREAT}</th>
								</tr>
							</thead>
							<tbody>
								{(data?.nodes ?? []).map((n) => (
									<tr key={n.id} className="border-t border-secondary">
										<td className="py-1">
											<button type="button" className="text-left hover:underline" onClick={() => select({ type: "node", id: n.id })}>
												{nodeTitle(n, group)}
											</button>
										</td>
										<td className="py-1 text-secondary">
											{oursTag(n) ? `${oursTag(n)} · ` : ""}
											{m.SLV_NODE_WHY({ kind: `${m.SLV_KIND_LABELS[n.kind] ?? n.kind}${n.unidentified ? ` (${m.SLV_APP_UNIDENTIFIED})` : ""}`, requests: n.counts.requests, findings: n.counts.findings, blocked: n.counts.blocked, through: n.counts.attacks, traps: n.counts.traps })}
										</td>
										<td className="py-1">{m.SLV_THREAT_LABELS[n.threat]}</td>
									</tr>
								))}
							</tbody>
						</table>
						<table className="w-full text-xs" aria-label={m.SLV_TABLE_LINKS}>
							<caption className="py-1 text-left text-xs font-medium text-secondary">{m.SLV_TABLE_LINKS}</caption>
							<thead>
								<tr className="text-left text-tertiary">
									<th className="py-1 font-medium">{m.SLV_COL_FROM}</th>
									<th className="py-1 font-medium">{m.SLV_COL_TO}</th>
									<th className="py-1 text-right font-medium">{m.SLV_COL_RATE}</th>
									<th className="py-1 text-right font-medium">{m.SLV_COL_BLOCKED}</th>
									<th className="py-1 text-right font-medium">{m.SLV_COL_THROUGH}</th>
									<th className="py-1 font-medium">{m.SLV_COL_THREAT}</th>
								</tr>
							</thead>
							<tbody>
								{(data?.edges ?? []).map((e) => {
									const from = data?.nodes.find((n) => n.id === e.from);
									const to = data?.nodes.find((n) => n.id === e.to);
									return (
										<tr key={e.id} className="border-t border-secondary">
											<td className="py-1">
												<button type="button" className="text-left hover:underline" onClick={() => select({ type: "edge", id: e.id })}>
													{from ? nodeTitle(from, group) : ""}
												</button>
											</td>
											<td className="py-1">{to ? nodeTitle(to, group) : ""}</td>
											<td className="py-1 text-right tabular-nums">{fmtRate(e.perSecond)}/s</td>
											<td className="py-1 text-right tabular-nums">{fmtCount(e.counts.blocked)}</td>
											<td className="py-1 text-right tabular-nums">{fmtCount(e.counts.attacks)}</td>
											<td className="py-1">{m.SLV_THREAT_LABELS[e.threat]}</td>
										</tr>
									);
								})}
							</tbody>
						</table>
						{rv ? (
							<ReplayEvents
								view={rv}
								frame={shownFrame}
								title={(n) => nodeTitle(n, group)}
								onJump={(e) => {
									jumpTo(e.frame, true);
									if (e.nodeId) setSelected({ type: "node", id: e.nodeId });
								}}
							/>
						) : null}
					</div>
				}
			>
				{data ? (
					<ConnectionGraph
						nodes={data.nodes}
						edges={data.edges}
						selected={selected}
						onSelect={select}
						layoutNodes={rv?.nodes}
						badges={{ you: m.OURNET_BADGE_YOU, ours: m.OURNET_BADGE_OURS, infra: m.OURNET_BADGE_INFRA }}
						scaleOf={scale ? (id) => scale.get(id) : undefined}
						labelOf={(n) => nodeLabel(n, data.windowSeconds, group)}
						edgeLabel={(e, a, b) => edgeLabel(e, a, b, group)}
						ariaLabel={m.SLV_GRAPH_ARIA(data.nodes.length, data.edges.length)}
						compact={compact}
						animate={replay ? playing : !paused}
					/>
				) : null}
			</ChartFrame>

			{state === "empty" && nothingInstalled ? (
				<div className="flex flex-wrap gap-3 text-xs">
					<Link href={EDGE_INSTANCES_PATH} className="font-medium text-brand-secondary hover:underline">
						{m.SLV_INSTALL_EDGE}
					</Link>
					<Link href={RASP_RULES_PATH} className="font-medium text-brand-secondary hover:underline">
						{m.SLV_INSTALL_RASP}
					</Link>
					<Link href="/agent-access" className="font-medium text-brand-secondary hover:underline">
						{m.SLV_INSTALL_GATEWAY}
					</Link>
				</div>
			) : null}

			{data ? (
				<div className="flex flex-wrap items-center justify-between gap-2">
					<div className="flex flex-wrap items-center gap-x-4 gap-y-1">
						<ThreatLegend />
						<CrawlerLegend />
						<span className="flex items-center gap-1 text-[11px] text-tertiary">
							<span className="rounded-full bg-fg-brand-primary px-1.5 text-[9px] font-semibold text-white" aria-hidden>
								{m.OURNET_BADGE_OURS}
							</span>
							<Link href={settingsHref("networks")} className="hover:underline">
								{m.OURNET_LEGEND}
							</Link>
						</span>
					</div>
					<ul className="flex flex-wrap gap-x-3 text-[11px] text-quaternary">
						{(["edge", "rasp", "agents"] as const).map((p) =>
							data.parts[p] !== "ok" ? <li key={p}>{m.SLV_PART_NOTE[p][data.parts[p]]}</li> : null
						)}
						<li>{(replay ? m.SLV_REPLAY_TOTALS_FRAME : m.SLV_TOTALS_WINDOW)(data.totals.clients, data.totals.apps, data.totals.requests, data.totals.blocked, data.totals.attacks)}</li>
					</ul>
				</div>
			) : null}

			<LivePanel
				selection={selected}
				view={data}
				group={group}
				actions={actions}
				onClose={() => setSelected(null)}
				onSelect={select}
				range={replay ? range : null}
				series={rv && selected ? seriesOf(rv, selected) : null}
				onFilterActor={(a) => {
					setActor(a);
					setSelected(null);
				}}
				onFilterApp={(a) => {
					setApp(a);
					setSelected(null);
				}}
			/>
		</section>
	);
}
