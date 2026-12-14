"use client";

/**
 * SHIELD: one Live view — "Both": the environment's inbound map and its
 * outbound calls in one picture. A service that received requests and then
 * called out is drawn once, with its destinations to the right; the join is
 * by the name both sides already carry (lib/security/live/join.ts), never
 * guessed. What cannot be linked is listed side by side below the map, each
 * with the reason, and is never drawn as connected.
 *
 * Two reads, the ones Inbound and Outbound already make: the live map
 * (/api/security/live/map, cached per environment) and the environment's
 * outbound traffic over the same 5 minutes (/api/traffic/live?scope=environment).
 * Replay is not offered here: the outbound read has no past windows to step
 * through, so the page says so rather than replaying one side only.
 */

import Link from "next/link";
import { useMemo, useState } from "react";
import { Pause, Play, RefreshCw, X } from "lucide-react";
import { Button } from "@/components/base/buttons/button";
import ChartFrame from "@/components/charts/chart-frame";
import { Note, SubHeading, SURFACE } from "@/components/(playground)/command-center/frame/parts";
import { useLivePoll } from "@/components/(playground)/command-center/frame/use-live-poll";
import { outboundUrl } from "@/components/(playground)/traffic/live-traffic";
import getMessage from "@/constants/messages";
import type { OrganisationTraffic } from "@/lib/platform/traffic/live-shared";
import { LIVE_PATH, withDirection } from "@/lib/security/live/directions";
import { DESTINATION_PREFIX, filterJoin, joinLive, type LiveJoinPath } from "@/lib/security/live/join";
import { SLV_MAX_BACKOFF_MS, SLV_POLL_MS, type LiveEdge, type LiveMapView, type LiveNode } from "@/lib/security/live/shared";
import { liveMapUrl } from "./live-connection-map";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { cx } from "@/utils/cx";
import ConnectionGraph, { type GraphSelection, type NodeLabel } from "./connection-graph";
import { edgeLabel, fmtCount, nodeLabel, nodeTitle } from "./labels";
import { THREAT_ICON, THREAT_TEXT, ThreatLegend } from "./threat-style";

const isDestination = (id: string) => id.startsWith(DESTINATION_PREFIX);

/** The plain sentence of one joined path. */
export function pathSentence(p: LiveJoinPath): string {
	const m = getMessage();
	const top = p.destinations.find((d) => d.target)?.target ?? "";
	return m.LIVE_VIEW_BOTH_PATH({ service: p.service, requests: p.inbound.requests, calls: p.calls, destinations: p.destinations.length, top });
}

/** A destination node's label on the joined graph. */
function destinationLabel(n: LiveNode): NodeLabel {
	const m = getMessage();
	const title = n.members !== undefined ? m.LIVE_VIEW_BOTH_OTHER_DESTINATIONS(n.members) : n.label;
	const sub = m.LIVE_VIEW_CALLS(n.counts.requests, n.counts.errors, n.counts.flagged);
	return { title, sub, aria: m.SLV_NODE_ARIA(m.LIVE_VIEW_DESTINATION, title, sub, m.SLV_THREAT_LABELS[n.threat]) };
}

export default function LiveBoth() {
	const m = getMessage();
	const project = useRootStore(getCurrentProject) as { id?: string; name?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [paused, setPaused] = useState(false);
	const [threatsOnly, setThreatsOnly] = useState(false);
	const [service, setService] = useState<string | null>(null);
	const [selected, setSelected] = useState<GraphSelection | null>(null);
	const resetKey = `${projectId ?? ""}|${configId ?? ""}`;
	const options = { intervalMs: SLV_POLL_MS.map, minIntervalMs: SLV_POLL_MS.map, maxBackoffMs: SLV_MAX_BACKOFF_MS, paused };
	const inPoll = useLivePoll<LiveMapView>(projectId ? liveMapUrl({ group: "network", app: null, actor: null, threatsOnly: false }) : null, resetKey, { ...options, failed: m.SLV_LOAD_FAILED });
	const outPoll = useLivePoll<OrganisationTraffic>(projectId ? outboundUrl("5m", "environment") : null, resetKey, { ...options, failed: m.TRAFFIC_ERROR_LOAD_FAILED });
	// An answer without its shape is no answer, never joined half.
	const inbound = inPoll.data && Array.isArray(inPoll.data.nodes) && Array.isArray(inPoll.data.edges) ? inPoll.data : null;
	const outbound = outPoll.data && Array.isArray(outPoll.data.agents) && Array.isArray(outPoll.data.edges) ? outPoll.data : null;
	const joined = useMemo(() => (inbound && outbound ? joinLive(inbound, outbound, configId) : null), [inbound, outbound, configId]);
	const view = useMemo(() => (joined ? filterJoin(joined, { threatsOnly, service }) : null), [joined, threatsOnly, service]);

	if (!projectId) return <Note>{m.SLV_NO_PROJECT}</Note>;
	for (const p of [inPoll, outPoll]) {
		if (p.status === "locked") return <Note>{p.error ?? m.SLV_LOCKED}</Note>;
		if (p.status === "denied") return <Note>{p.error ?? m.LIVE_VIEW_DENIED}</Note>;
	}

	const failed = (inPoll.status === "error" && !inbound) || (outPoll.status === "error" && !outbound);
	const state = failed ? "error" : !view ? "loading" : view.graph.nodes.length === 0 && view.outboundOnly.length === 0 ? "empty" : "ready";
	const error = (!inbound ? inPoll.error : null) ?? (!outbound ? outPoll.error : null);
	const retry = () => {
		inPoll.refresh();
		outPoll.refresh();
	};
	const stale = (inPoll.status === "error" && !!inbound) || (outPoll.status === "error" && !!outbound);
	const nodeById = new Map((view?.graph.nodes ?? []).map((n) => [n.id, n]));
	const titleOf = (id: string) => {
		const n = nodeById.get(id);
		if (!n) return id;
		return isDestination(n.id) ? destinationLabel(n).title : nodeTitle(n);
	};
	const pathOf = (id: string) => view?.paths.find((p) => p.inboundNodeId === id) ?? null;
	const services = Array.from(new Set([...(joined?.paths ?? []).map((p) => p.service), ...(service ? [service] : [])])).sort();
	const inboundHref = `${LIVE_PATH}?${withDirection("", "inbound")}`;
	const outboundHref = `${LIVE_PATH}?${withDirection("", "outbound", "environment")}`;

	return (
		<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")} aria-label={m.LIVE_VIEW_BOTH_LABEL}>
			<div className="flex flex-wrap items-center gap-2">
				<Button size="xs" color={threatsOnly ? "primary" : "secondary"} aria-pressed={threatsOnly} onPress={() => setThreatsOnly((v) => !v)}>
					{m.SLV_THREATS_ONLY}
				</Button>
				<label className="flex items-center gap-1 text-xs text-tertiary">
					<span>{m.LIVE_VIEW_SERVICE_LABEL}</span>
					<select
						value={service ?? ""}
						onChange={(e) => {
							setService(e.target.value || null);
							setSelected(null);
						}}
						className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary focus-visible:outline-2 focus-visible:outline-brand"
					>
						<option value="">{m.LIVE_VIEW_ALL_SERVICES}</option>
						{services.map((s) => (
							<option key={s} value={s}>
								{s}
							</option>
						))}
					</select>
				</label>
				<span className="flex items-center gap-1.5 text-xs text-tertiary" aria-live="polite">
					<span className={paused ? "size-2 rounded-full bg-fg-quaternary" : "size-2 animate-pulse rounded-full bg-fg-success-secondary"} aria-hidden />
					{paused ? m.SLV_PAUSED : m.SLV_LIVE}
				</span>
				<div className="ml-auto flex items-center gap-1">
					<Button size="xs" color="secondary" iconLeading={paused ? Play : Pause} onPress={() => setPaused((p) => !p)}>
						{paused ? m.SLV_RESUME : m.SLV_PAUSE}
					</Button>
					<Button size="xs" color="secondary" iconLeading={RefreshCw} isLoading={inPoll.refreshing || outPoll.refreshing} onPress={retry}>
						{m.SLV_REFRESH}
					</Button>
				</div>
			</div>
			<ul className="flex flex-col gap-0.5 text-xs text-tertiary">
				<li>{m.LIVE_VIEW_BOTH_SCOPE_NOTE}</li>
				<li>{m.LIVE_VIEW_BOTH_JOIN_NOTE}</li>
				<li>{m.LIVE_VIEW_BOTH_REPLAY_NOTE}</li>
			</ul>

			{stale ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{m.SLV_STALE(inPoll.error ?? outPoll.error ?? m.SLV_LOAD_FAILED)}</span>
					<Button size="xs" color="secondary" onPress={retry}>
						{m.SLV_RETRY}
					</Button>
				</div>
			) : null}

			{view && (view.paths.length || view.outboundOnly.length || view.inboundOnly.length) ? (
				<ul className="flex flex-col gap-1" aria-label={m.SLV_CALLOUTS_LABEL}>
					{view.paths.slice(0, 3).map((p) => {
						const Icon = THREAT_ICON[p.threat];
						return (
							<li key={p.inboundNodeId}>
								<button
									type="button"
									onClick={() => setSelected({ type: "node", id: p.inboundNodeId })}
									className="flex w-full items-start gap-2 rounded-md px-2 py-1 text-left text-sm text-secondary hover:bg-bg-secondary"
								>
									<Icon className={cx("mt-0.5 size-4 shrink-0", THREAT_TEXT[p.threat])} aria-hidden />
									<span>{pathSentence(p)}</span>
								</button>
							</li>
						);
					})}
					{view.inboundOnly.length || view.outboundOnly.length ? (
						<li className="px-2 py-1 text-sm text-secondary">
							<a href="#live-both-unlinked" className="hover:underline">
								{m.LIVE_VIEW_BOTH_UNLINKED_SENTENCE(view.inboundOnly.length, view.outboundOnly.length)}
							</a>
						</li>
					) : null}
				</ul>
			) : null}

			<ChartFrame
				title={m.LIVE_VIEW_BOTH_TITLE}
				measure={m.LIVE_VIEW_BOTH_MEASURE}
				period={m.SLV_PERIOD_5M}
				scope={project?.name || m.SLV_SCOPE_PROJECT}
				state={state}
				error={error}
				onRetry={retry}
				empty={threatsOnly ? m.SLV_EMPTY_NO_THREATS : m.LIVE_VIEW_BOTH_EMPTY}
				partial={!!inbound && Object.values(inbound.parts).some((p) => p === "failed")}
				table={
					<table className="w-full text-xs" aria-label={m.LIVE_VIEW_BOTH_TABLE}>
						<caption className="py-1 text-left text-xs font-medium text-secondary">{m.LIVE_VIEW_BOTH_TABLE}</caption>
						<thead>
							<tr className="text-left text-tertiary">
								<th className="py-1 font-medium">{m.LIVE_VIEW_COL_SERVICE}</th>
								<th className="py-1 text-right font-medium">{m.LIVE_VIEW_COL_RECEIVED}</th>
								<th className="py-1 text-right font-medium">{m.LIVE_VIEW_COL_CALLS}</th>
								<th className="py-1 font-medium">{m.LIVE_VIEW_COL_DESTINATIONS}</th>
								<th className="py-1 font-medium">{m.SLV_COL_THREAT}</th>
							</tr>
						</thead>
						<tbody>
							{(view?.paths ?? []).map((p) => (
								<tr key={p.inboundNodeId} className="border-t border-secondary">
									<td className="py-1">
										<button type="button" className="text-left hover:underline" onClick={() => setSelected({ type: "node", id: p.inboundNodeId })}>
											{p.service}
										</button>
									</td>
									<td className="py-1 text-right tabular-nums">{fmtCount(p.inbound.requests)}</td>
									<td className="py-1 text-right tabular-nums">{fmtCount(p.calls)}</td>
									<td className="py-1">{p.destinations.map((d) => d.target || d.id).join(", ")}</td>
									<td className="py-1">{m.SLV_THREAT_LABELS[p.threat]}</td>
								</tr>
							))}
						</tbody>
					</table>
				}
			>
				{view && inbound ? (
					<ConnectionGraph
						nodes={view.graph.nodes}
						edges={view.graph.edges}
						selected={selected}
						onSelect={setSelected}
						labelOf={(n) => (isDestination(n.id) ? destinationLabel(n) : nodeLabel(n, inbound.windowSeconds))}
						edgeLabel={(e: LiveEdge, a, b) => (b && isDestination(b.id) ? m.LIVE_VIEW_BOTH_EDGE_ARIA(a ? nodeTitle(a) : "", destinationLabel(b).title, e.counts.requests, e.counts.errors) : edgeLabel(e, a, b))}
						ariaLabel={m.SLV_GRAPH_ARIA(view.graph.nodes.length, view.graph.edges.length)}
						animate={!paused}
					/>
				) : null}
			</ChartFrame>

			{selected?.type === "node" && nodeById.has(selected.id) ? (
				<BothDetail
					node={nodeById.get(selected.id)!}
					path={pathOf(selected.id)}
					titleOf={titleOf}
					inboundHref={inboundHref}
					outboundHref={outboundHref}
					onClose={() => setSelected(null)}
				/>
			) : null}

			{view ? (
				<div id="live-both-unlinked" className="grid gap-3 md:grid-cols-2">
					<div className="flex flex-col gap-1">
						<SubHeading>{m.LIVE_VIEW_BOTH_INBOUND_ONLY}</SubHeading>
						{view.inboundOnly.length ? (
							<ul className="flex flex-col gap-0.5 text-xs text-secondary">
								{view.inboundOnly.map((u) => (
									<li key={u.nodeId}>
										<button type="button" className="text-left hover:underline" onClick={() => setSelected({ type: "node", id: u.nodeId })}>
											{u.name}
										</button>
										<span className="text-tertiary"> · {m.LIVE_VIEW_JOIN_REASONS[u.reason]}</span>
									</li>
								))}
							</ul>
						) : (
							<Note>{m.LIVE_VIEW_BOTH_NONE}</Note>
						)}
					</div>
					<div className="flex flex-col gap-1">
						<SubHeading>{m.LIVE_VIEW_BOTH_OUTBOUND_ONLY}</SubHeading>
						{view.outboundOnly.length ? (
							<ul className="flex flex-col gap-0.5 text-xs text-secondary">
								{view.outboundOnly.map((u) => (
									<li key={u.id}>
										<span>{u.name}</span>
										<span className="text-tertiary">
											{" "}
											· {m.LIVE_VIEW_CALLS(u.calls, u.errors, 0)} · {m.LIVE_VIEW_JOIN_REASONS[u.reason]}
										</span>
									</li>
								))}
							</ul>
						) : (
							<Note>{m.LIVE_VIEW_BOTH_NONE}</Note>
						)}
						{view.outboundOnly.length ? (
							<Link href={outboundHref} className="text-xs font-medium text-brand-secondary hover:underline">
								{m.LIVE_VIEW_OPEN_OUTBOUND}
							</Link>
						) : null}
					</div>
				</div>
			) : null}

			{view ? <ThreatLegend /> : null}
		</section>
	);
}

function BothDetail({ node, path, titleOf, inboundHref, outboundHref, onClose }: { node: LiveNode; path: LiveJoinPath | null; titleOf: (id: string) => string; inboundHref: string; outboundHref: string; onClose: () => void }) {
	const m = getMessage();
	const destination = isDestination(node.id);
	const title = titleOf(node.id);
	const side = path ? m.LIVE_VIEW_SIDE_BOTH : destination ? m.LIVE_VIEW_SIDE_OUTBOUND : m.LIVE_VIEW_SIDE_INBOUND;
	return (
		<aside className="flex flex-col gap-2 rounded-lg border border-secondary p-3" aria-label={m.LIVE_VIEW_DETAIL_LABEL(title)}>
			<div className="flex items-start justify-between gap-2">
				<div className="min-w-0">
					<p className="text-[11px] uppercase tracking-wide text-tertiary">{side}</p>
					<h3 className="break-all text-sm font-semibold text-primary">{title}</h3>
				</div>
				<button type="button" aria-label={m.LIVE_TRAFFIC_CLEAR} onClick={onClose} className="rounded-sm p-0.5 text-tertiary hover:text-primary">
					<X className="size-4" />
				</button>
			</div>
			{destination ? (
				<p className="text-xs text-secondary">{m.LIVE_VIEW_CALLS(node.counts.requests, node.counts.errors, node.counts.flagged)}</p>
			) : (
				<p className="text-xs text-secondary">{m.LIVE_VIEW_RECEIVED(node.counts.requests, node.counts.blocked, node.counts.attacks)}</p>
			)}
			{path ? (
				<div className="grid gap-3 md:grid-cols-2">
					<div>
						<SubHeading>{m.LIVE_VIEW_BOTH_REACHED_BY}</SubHeading>
						<ul className="text-xs text-secondary">
							{path.sources.length ? path.sources.map((s) => <li key={s}>{titleOf(s)}</li>) : <li>{m.LIVE_VIEW_BOTH_NONE}</li>}
						</ul>
					</div>
					<div>
						<SubHeading>{m.LIVE_VIEW_BOTH_CALLED}</SubHeading>
						<ul className="text-xs text-secondary">
							{path.destinations.map((d) => (
								<li key={d.id}>
									{d.target || d.id} · {m.LIVE_VIEW_CALLS(d.calls, d.errors, d.violations)}
								</li>
							))}
						</ul>
					</div>
				</div>
			) : null}
			<div className="flex flex-wrap gap-3 text-xs">
				{!destination ? (
					<Link href={inboundHref} className="font-medium text-brand-secondary hover:underline">
						{m.LIVE_VIEW_OPEN_INBOUND}
					</Link>
				) : null}
				{path || destination ? (
					<Link href={outboundHref} className="font-medium text-brand-secondary hover:underline">
						{m.LIVE_VIEW_OPEN_OUTBOUND}
					</Link>
				) : null}
			</div>
		</aside>
	);
}
