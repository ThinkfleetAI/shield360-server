"use client";

/**
 * SHIELD: live connection map — the side panel for one node or one edge: what
 * it is doing now (the last 5 minutes, in one sentence), its last 15 minutes
 * per minute, what it connects to, and what to do: block its network
 * everywhere (the response rules' list Edge enforces), contain an agent (the
 * kill switch), open a case or an attack story, or open the actor
 * investigation. Every action goes through its existing, permission-checked
 * route; the buttons show only where the role may use them. Nothing here
 * leaves the Security workspace.
 */

import { CrawlerBadge } from "@/components/(playground)/security/crawlers/crawler-badge";
import { crawlerRequestsHref } from "@/components/(playground)/security/crawlers/links";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Badge } from "@/components/base/badges/badges";
import { Button } from "@/components/base/buttons/button";
import ChartFrame from "@/components/charts/chart-frame";
import { BarList, Note, SubHeading } from "@/components/(playground)/command-center/frame/parts";
import { ClientActions, TtlPicker } from "@/components/(playground)/security/command-center/respond";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { agentActor, peakOf, SLV_API, SLV_OTHER, type ClientGrouping, type LiveEdge, type LiveMapView, type LiveNode, type LiveStory, type StoryBucket } from "@/lib/security/live/shared";
import type { ReplayWindow } from "@/lib/security/live/replay";
import { RASP_ATTACKS_PATH } from "@/lib/security/waf-rasp-links";
import { settingsHref } from "@/lib/security/rules/view";
import { getRequestHeaders } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import type { GraphSelection } from "./connection-graph";
import { edgeLabel, fmtCount, fmtRate, nodeTitle } from "./labels";
import { ThreatBadge } from "./threat-style";
import type { LiveActions } from "./use-live-actions";
import StoryBars from "./story-bars";
import LiveDetailSection from "./live-detail";

// SHIELD: investigation — an actor opens Security → Investigate.
export const actorHref = (kind: "network" | "ip" | "agent", value: string) => `/security/investigate?${new URLSearchParams({ [kind]: value }).toString()}`;

type StoryState = { status: "idle" | "loading" | "ready" | "error"; data: LiveStory | null; error: string | null };

function useStory(selection: GraphSelection | null, view: LiveMapView | null, group: ClientGrouping): StoryState & { retry: () => void } {
	const m = getMessage();
	const [state, setState] = useState<StoryState>({ status: "idle", data: null, error: null });
	const [nonce, setNonce] = useState(0);
	const ids = useMemo(() => {
		if (!selection || !view) return null;
		if (selection.type === "node") return selection.id.endsWith(`:${SLV_OTHER}`) ? null : [selection.id];
		const e = view.edges.find((x) => x.id === selection.id);
		if (!e || e.from.endsWith(`:${SLV_OTHER}`) || e.to.endsWith(`:${SLV_OTHER}`)) return null;
		return [e.from, e.to];
	}, [selection, view]);
	const key = ids ? ids.join(">") : null;
	useEffect(() => {
		if (!key || !ids) {
			setState({ status: "idle", data: null, error: null });
			return;
		}
		let live = true;
		setState((s) => ({ status: "loading", data: s.data, error: null }));
		const params = new URLSearchParams({ node: ids[0], group });
		if (ids[1]) params.set("to", ids[1]);
		fetch(`${SLV_API}/story?${params.toString()}`, { headers: getRequestHeaders(), cache: "no-store" })
			.then(async (r) => {
				const body = (await r.json().catch(() => ({}))) as { data?: LiveStory; err?: string };
				if (!live) return;
				if (!r.ok || !body.data) setState({ status: "error", data: null, error: body.err ?? m.SLV_STORY_FAILED });
				else setState({ status: "ready", data: body.data, error: null });
			})
			.catch(() => live && setState({ status: "error", data: null, error: m.SLV_STORY_FAILED }));
		return () => {
			live = false;
		};
	}, [key, group, nonce]); // eslint-disable-line react-hooks/exhaustive-deps
	return { ...state, retry: () => setNonce((n) => n + 1) };
}

export default function LivePanel({
	selection,
	view,
	group,
	actions,
	onClose,
	onSelect,
	onFilterActor,
	onFilterApp,
	range = null,
	series = null,
}: {
	selection: GraphSelection | null;
	view: LiveMapView | null;
	group: ClientGrouping;
	actions: LiveActions;
	onClose: () => void;
	onSelect: (s: GraphSelection) => void;
	onFilterActor: (actor: string) => void;
	onFilterApp: (app: string) => void;
	/** SHIELD: live map replay — the paused frame's exact range: the detail reads only that moment. */
	range?: ReplayWindow | null;
	/** SHIELD: live map replay — the selection's series over the replayed window (already loaded; no story read). */
	series?: StoryBucket[] | null;
}) {
	const m = getMessage();
	const [ttl, setTtl] = useState(60);
	const live = useStory(range ? null : selection, view, group);
	const story: StoryState & { retry: () => void } = series ? { status: "ready", data: { windowSeconds: 0, buckets: series, totals: { requests: 0, blocked: 0, attacks: 0, findings: 0, calls: 0, denied: 0 }, parts: { edge: null, rasp: null, agents: null }, peak: peakOf(series), cachedSeconds: 0 }, error: null, retry: () => undefined } : live;
	const nodes = useMemo(() => new Map((view?.nodes ?? []).map((n) => [n.id, n])), [view]);
	const node: LiveNode | null = selection?.type === "node" ? (nodes.get(selection.id) ?? null) : null;
	const edge: LiveEdge | null = selection?.type === "edge" ? (view?.edges.find((e) => e.id === selection.id) ?? null) : null;
	const open = !!(node || edge);
	const seconds = view?.windowSeconds ?? 300;
	const subject = node ?? edge;
	const title = node ? nodeTitle(node, group) : edge ? edgeLabel(edge, nodes.get(edge.from), nodes.get(edge.to), group) : "";
	const counts = subject?.counts;

	const connections = useMemo(() => {
		if (!node || !view) return [];
		return view.edges
			.filter((e) => e.from === node.id || e.to === node.id)
			.map((e) => {
				const other = nodes.get(e.from === node.id ? e.to : e.from);
				return { e, other };
			})
			.filter((x) => !!x.other)
			.sort((a, b) => b.e.counts.requests + b.e.counts.findings - (a.e.counts.requests + a.e.counts.findings))
			.slice(0, 8);
	}, [node, view, nodes]);

	const blockTarget = node?.act?.blockTarget ?? null;
	const agentId = node?.act?.agentId ?? null;
	const can = view?.can ?? { act: false, cases: false, contain: false };
	const app = node?.kind === "app" && node.key && node.key !== SLV_OTHER ? node.key : node?.kind === "route" ? node.detail : null;

	return (
		<Sheet open={open} onOpenChange={(o) => (!o ? onClose() : undefined)}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				{subject && counts ? (
					<div className="flex flex-col gap-4">
						<SheetHeader>
							<SheetTitle className="flex flex-wrap items-center gap-2 text-base">
								<span className="break-all font-mono">{title}</span>
								<ThreatBadge threat={subject.threat} />
								{/* SHIELD: crawler handling — which crawler this client is, verified or spoofed; the drill opens its raw requests. */}
								{node?.crawler ? (
									<a href={crawlerRequestsHref(node.crawler)} className="no-underline">
										<CrawlerBadge badge={node.crawler} />
									</a>
								) : null}
							</SheetTitle>
							<SheetDescription>{node ? (m.SLV_KIND_LABELS[node.kind] ?? node.kind) : m.SLV_EDGE_KIND}</SheetDescription>
						</SheetHeader>

						<p className="text-sm text-secondary">
							{(range ? m.SLV_REPLAY_PANEL_FRAME : m.SLV_PANEL_NOW)({
								requests: counts.requests,
								rate: fmtRate((counts.requests || counts.findings) / seconds),
								blocked: counts.blocked,
								through: counts.attacks,
								traps: counts.traps,
								findings: counts.findings,
								errors: counts.errors,
								agents: node?.kind === "agent" || node?.kind === "tool" || node?.kind === "gateway",
							})}
						</p>

						<dl className="grid grid-cols-3 gap-2">
							{[
								[m.SLV_COL_RATE, `${fmtRate((counts.requests || counts.findings) / seconds)}/s`],
								[m.SLV_COL_BLOCKED, fmtCount(counts.blocked)],
								[m.SLV_COL_THROUGH, fmtCount(counts.attacks)],
							].map(([label, value]) => (
								<div key={label} className="rounded-lg bg-bg-secondary p-2">
									<dt className="text-[11px] text-tertiary">{label}</dt>
									<dd className="text-lg font-semibold tabular-nums text-text-primary">{value}</dd>
								</div>
							))}
						</dl>
						{node?.act?.blockedUntil !== undefined && node.act.blockedUntil !== null ? (
							<Badge type="pill-color" size="md" color="blue">
								{m.SLV_BLOCKED_UNTIL(formatDateTime(node.act.blockedUntil))}
							</Badge>
						) : null}
						{/* SHIELD: our networks — which list entry made this client ours, and whether the viewer is in it. */}
						{node?.you || node?.ours ? (
							<div className="flex flex-col gap-1 rounded-lg bg-bg-secondary p-2 text-xs text-secondary">
								{node.you ? <p>{m.OURNET_PANEL_YOU}</p> : null}
								{node.ours?.kind === "infra" ? <p>{m.OURNET_PANEL_INFRA(node.ours.cidr)}</p> : null}
								{node.ours?.kind === "network" ? <p>{(node.ours.partial ? m.OURNET_PANEL_INCLUDES : m.OURNET_PANEL_MATCHED)(node.ours.name, node.ours.cidr)}</p> : null}
								<Link href={settingsHref("networks")} className="font-medium text-brand-secondary hover:underline">
									{m.OURNET_PANEL_EDIT}
								</Link>
							</div>
						) : null}
						{node?.act?.contained ? (
							<Badge type="pill-color" size="md" color="blue">
								{m.SLV_CONTAINED}
							</Badge>
						) : null}

						<ChartFrame
							title={series ? m.SLV_REPLAY_STORY_TITLE : m.SLV_STORY_TITLE}
							measure={series ? m.SLV_REPLAY_STORY_MEASURE : m.SLV_STORY_MEASURE}
							period={series ? m.SLV_REPLAY_PERIOD_WINDOW : m.SLV_PERIOD_15M}
							scope={title}
							state={story.status === "idle" ? "unavailable" : story.status === "loading" && !story.data ? "loading" : story.status === "error" ? "error" : story.data && story.data.buckets.some((b) => b.requests + b.findings + b.calls > 0) ? "ready" : "empty"}
							error={story.error}
							onRetry={story.retry}
							empty={series ? m.SLV_REPLAY_STORY_EMPTY : m.SLV_STORY_EMPTY}
							partial={!!story.data && Object.values(story.data.parts).some((p) => p === "failed")}
							hint={story.data?.peak ? (series ? m.SLV_REPLAY_STORY_PEAK : m.SLV_STORY_PEAK)(formatDateTime(story.data.peak.at), story.data.peak.value, story.data.peak.ratio) : undefined}
							table={
								<table className="w-full text-xs">
									<thead>
										<tr className="text-left text-tertiary">
											<th className="py-1 font-medium">{series ? m.SLV_REPLAY_COL_FRAME : m.SLV_COL_MINUTE}</th>
											<th className="py-1 text-right font-medium">{m.SLV_COL_TRAFFIC}</th>
											<th className="py-1 text-right font-medium">{m.SLV_COL_BLOCKED}</th>
											<th className="py-1 text-right font-medium">{m.SLV_COL_THROUGH}</th>
										</tr>
									</thead>
									<tbody>
										{(story.data?.buckets ?? []).map((b) => (
											<tr key={b.at} className="border-t border-secondary">
												<td className="py-1">{formatDateTime(b.at)}</td>
												<td className="py-1 text-right tabular-nums">{fmtCount(b.requests + b.findings + b.calls)}</td>
												<td className="py-1 text-right tabular-nums">{fmtCount(b.blocked + b.denied)}</td>
												<td className="py-1 text-right tabular-nums">{fmtCount(b.attacks)}</td>
											</tr>
										))}
									</tbody>
								</table>
							}
						>
							{story.data ? <StoryBars buckets={story.data.buckets} label={series ? m.SLV_REPLAY_STORY_TITLE : m.SLV_STORY_TITLE} /> : null}
						</ChartFrame>
						{selection?.type === "node" && node?.key === SLV_OTHER ? <Note>{m.SLV_OTHERS_HINT}</Note> : null}
						{node?.unidentified ? <Note>{m.SLV_APP_UNIDENTIFIED_HINT}</Note> : null}

						<LiveDetailSection selection={selection} view={view} group={group} kind={node ? node.kind : edge ? "link" : null} range={range} />

						{node ? (
							<div className="flex flex-col gap-1">
								<SubHeading>{m.SLV_PANEL_CONNECTIONS}</SubHeading>
								<BarList
									empty={m.SLV_PANEL_NO_CONNECTIONS}
									items={connections.map(({ e, other }) => ({
										key: e.id,
										label: nodeTitle(other!, group),
										value: e.counts.requests || e.counts.findings,
										detail: m.SLV_THREAT_LABELS[e.threat],
										tone: e.threat === "attack" ? "danger" : e.threat === "suspicious" ? "warning" : e.threat === "blocked" ? "info" : "neutral",
										onClick: () => onSelect({ type: "edge", id: e.id }),
									}))}
								/>
							</div>
						) : null}

						<div className="flex flex-col gap-2">
							<SubHeading>{m.SLV_PANEL_ACTIONS}</SubHeading>
							{blockTarget && (can.act || can.cases) ? (
								<>
									{can.act ? <TtlPicker ttl={ttl} onTtl={setTtl} /> : null}
									<ClientActions client={{ client: blockTarget, active: null }} actions={actions.scc} can={{ act: can.act, cases: can.cases }} ttl={ttl} />
									{can.act ? <Note>{m.SLV_BLOCK_EVERYWHERE_HINT}</Note> : null}
								</>
							) : null}
							{agentId && can.contain && !node?.act?.contained ? (
								<div>
									<Button size="xs" color="primary-destructive" isLoading={actions.aid.busy === `kill:${agentId}`} isDisabled={!!actions.aid.busy} onPress={() => void actions.aid.kill(agentId, node ? nodeTitle(node) : agentId)}>
										{m.SLV_CONTAIN}
									</Button>
								</div>
							) : null}
							<div className="flex flex-wrap gap-2">
								{blockTarget ? (
									<Link href={actorHref("network", blockTarget)} className="text-xs font-medium text-brand-secondary hover:underline">
										{m.SLV_OPEN_INVESTIGATION}
									</Link>
								) : null}
								{agentId ? (
									<Link href={actorHref("agent", agentId)} className="text-xs font-medium text-brand-secondary hover:underline">
										{m.SLV_OPEN_INVESTIGATION}
									</Link>
								) : null}
								{node?.kind === "client" && node.key !== SLV_OTHER ? (
									<button type="button" className="text-xs font-medium text-brand-secondary hover:underline" onClick={() => onFilterActor(node.key)}>
										{m.SLV_SHOW_ONLY_THIS}
									</button>
								) : null}
								{agentId ? (
									<button type="button" className="text-xs font-medium text-brand-secondary hover:underline" onClick={() => onFilterActor(agentActor(agentId))}>
										{m.SLV_SHOW_ONLY_THIS}
									</button>
								) : null}
								{app ? (
									<>
										<button type="button" className="text-xs font-medium text-brand-secondary hover:underline" onClick={() => onFilterApp(app)}>
											{m.SLV_SHOW_ONLY_APP}
										</button>
										<Link href={`${RASP_ATTACKS_PATH}?${new URLSearchParams({ app }).toString()}`} className="text-xs font-medium text-brand-secondary hover:underline">
											{m.SLV_OPEN_RASP}
										</Link>
									</>
								) : null}
							</div>
							{!blockTarget && !agentId && !app ? <Note>{m.SLV_PANEL_NO_ACTIONS}</Note> : null}
						</div>
					</div>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
