"use client";

/**
 * SHIELD: actor investigation — one client network, client address or agent
 * over the last hour: what it touched, what was blocked, what got through,
 * and what to do next, with a small connection graph and the timeline across
 * Edge, RASP (the same requests' traces), response rules, traps and the
 * agent gateway. Selecting a node in the graph narrows the timeline to it.
 *
 * One read (/api/security/live/actor), recorded as data access when the view
 * opens and asked again every 30 s; the server caches it per actor.
 */

import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import { Button } from "@/components/base/buttons/button";
import { Badge } from "@/components/base/badges/badges";
import ChartFrame from "@/components/charts/chart-frame";
import { Note, SubHeading, SURFACE } from "@/components/(playground)/command-center/frame/parts";
import { useLivePoll } from "@/components/(playground)/command-center/frame/use-live-poll";
import { ClientActions, TtlPicker } from "@/components/(playground)/security/command-center/respond";
import getMessage from "@/constants/messages";
import type { ActorTimelineItem, ActorView } from "@/lib/security/live/compose";
import { SLV_API, SLV_MAX_BACKOFF_MS, SLV_OTHER, SLV_POLL_MS } from "@/lib/security/live/shared";
import { RASP_RULES_PATH } from "@/lib/security/waf-rasp-links";
import { responseActionHref } from "@/lib/security/drill/record-links";
import { getDatabaseConfigList } from "@/selectors/database-config";
import { getCurrentProject } from "@/selectors/project";
import { useRootStore } from "@/store";
import { getRequestHeaders } from "@/utils/api";
import { cx } from "@/utils/cx";
import { formatDateTime } from "@/utils/date";
import ConnectionGraph, { type GraphSelection } from "./connection-graph";
import { edgeLabel, fmtCount, nodeLabel } from "./labels";
import { RecordLink, whatLabel } from "./attack-stream";
import { ThreatBadge } from "./threat-style";
import { useLiveActions } from "./use-live-actions";

type Kind = "network" | "ip" | "agent";
const KINDS: Kind[] = ["network", "ip", "agent"];

/** Whether a timeline item belongs to a selected graph node. */
export function inSelection(item: ActorTimelineItem, nodeId: string | null): boolean {
	if (!nodeId) return true;
	const at = nodeId.indexOf(":");
	const kind = nodeId.slice(0, at);
	const key = nodeId.slice(at + 1);
	if (key === SLV_OTHER) return true;
	if (kind === "app") return item.app === key;
	if (kind === "route") {
		const [app, route] = key.split("\u0001");
		return item.app === app && item.route === route;
	}
	if (kind === "tool") return item.route === key;
	if (kind === "sink") return item.layer === "rasp";
	return true;
}

function ActorSearch({ initialKind, initialValue }: { initialKind: Kind; initialValue: string }) {
	const m = getMessage();
	const router = useRouter();
	const [kind, setKind] = useState<Kind>(initialKind);
	const [value, setValue] = useState(initialValue);
	const submit = (e: FormEvent) => {
		e.preventDefault();
		const v = value.trim();
		if (v) router.push(`/security/investigate?${new URLSearchParams({ [kind]: v }).toString()}`);
	};
	return (
		<form onSubmit={submit} className="flex flex-wrap items-end gap-2" aria-label={m.SLV_ACTOR_SEARCH_LABEL}>
			<label className="flex flex-col gap-1 text-xs text-tertiary">
				{m.SLV_ACTOR_KIND_LABEL}
				<select value={kind} onChange={(e) => setKind(e.target.value as Kind)} className="rounded-md border border-primary bg-bg-primary px-2 py-1 text-xs text-text-primary">
					{KINDS.map((k) => (
						<option key={k} value={k}>
							{m.SLV_ACTOR_KINDS[k]}
						</option>
					))}
				</select>
			</label>
			<label className="flex min-w-56 flex-1 flex-col gap-1 text-xs text-tertiary">
				{m.SLV_ACTOR_VALUE_LABEL}
				<input value={value} onChange={(e) => setValue(e.target.value)} placeholder={m.SLV_ACTOR_PLACEHOLDER[kind]} className="rounded-md border border-primary bg-bg-primary px-2 py-1 font-mono text-xs text-text-primary" />
			</label>
			<Button type="submit" size="xs" color="primary">
				{m.SLV_ACTOR_GO}
			</Button>
		</form>
	);
}

export default function ActorInvestigation() {
	const m = getMessage();
	const params = useSearchParams();
	const rawKind = params?.get("kind") ?? "network";
	const kind: Kind = (KINDS as string[]).includes(rawKind) ? (rawKind as Kind) : "network";
	const value = params?.get("value")?.trim() ?? "";
	const project = useRootStore(getCurrentProject) as { id?: string } | undefined;
	const configs = useRootStore(getDatabaseConfigList) as { id: string; isCurrent?: boolean }[] | undefined;
	const configId = Array.isArray(configs) ? (configs.find((c) => c.isCurrent)?.id ?? null) : null;
	const projectId = project?.id ?? null;
	const [selected, setSelected] = useState<GraphSelection | null>(null);
	const [ttl, setTtl] = useState(60);
	const query = value ? new URLSearchParams({ kind, value }).toString() : null;

	// Opening the view is the recorded read; the polls continue it (and hit the same cache).
	useEffect(() => {
		if (!query || !projectId) return;
		void fetch(`${SLV_API}/actor?${query}`, { headers: getRequestHeaders(), cache: "no-store" }).catch(() => undefined);
	}, [query, projectId]);
	const poll = useLivePoll<ActorView>(query && projectId ? `${SLV_API}/actor?${query}&poll=1` : null, `${projectId ?? ""}|${configId ?? ""}`, {
		intervalMs: SLV_POLL_MS.actor,
		maxBackoffMs: SLV_MAX_BACKOFF_MS,
		paused: false,
		failed: m.SLV_ACTOR_FAILED,
	});
	const data = poll.data;
	const actions = useLiveActions(poll.refresh);
	useEffect(() => setSelected(null), [query]);

	const selectedNode = selected?.type === "node" ? selected.id : null;
	const timeline = useMemo(() => (data?.timeline ?? []).filter((t) => inSelection(t, selectedNode)), [data, selectedNode]);

	if (!projectId) return <Note>{m.SLV_NO_PROJECT}</Note>;

	return (
		<div className="flex flex-col gap-3">
			<section className={cx(SURFACE, "p-3 lg:p-4")}>
				<ActorSearch key={query ?? ""} initialKind={kind} initialValue={value} />
			</section>
			{!query ? <Note>{m.SLV_ACTOR_START}</Note> : null}
			{query && poll.status === "denied" ? <Note>{poll.error ?? m.SLV_DENIED}</Note> : null}
			{query && poll.status === "locked" ? <Note>{poll.error ?? m.SLV_LOCKED}</Note> : null}
			{query && poll.status === "error" && !data ? (
				<div role="alert" className="flex items-center gap-2 rounded-lg bg-error-primary px-3 py-2 text-xs text-error-primary">
					<span>{poll.error ?? m.SLV_ACTOR_FAILED}</span>
					<Button size="xs" color="secondary" onPress={poll.refresh}>
						{m.SLV_RETRY}
					</Button>
				</div>
			) : null}
			{query && poll.status === "loading" && !data ? <div className="h-64 animate-pulse rounded-xl bg-bg-tertiary" aria-busy /> : null}

			{data ? (
				<>
					<section className={cx(SURFACE, "flex flex-col gap-3 p-3 lg:p-4")}>
						<div className="flex flex-wrap items-center gap-2">
							<h2 className="break-all font-mono text-base font-semibold text-text-primary">{data.actor}</h2>
							{data.identity.kind ? (
								<Badge type="color" size="sm" color="gray">
									{data.kind === "agent" ? m.SLV_KIND_LABELS.agent : (m.SCC_CLIENT_KINDS[data.identity.kind] ?? data.identity.kind)}
								</Badge>
							) : null}
							{data.identity.country ? (
								<Badge type="color" size="sm" color="gray">
									{data.identity.country}
								</Badge>
							) : null}
							{data.act.contained ? (
								<Badge type="pill-color" size="sm" color="blue">
									{m.SLV_CONTAINED}
								</Badge>
							) : null}
							{data.act.blockedUntil ? (
								<Badge type="pill-color" size="sm" color="blue">
									{m.SLV_BLOCKED_UNTIL(formatDateTime(data.act.blockedUntil))}
								</Badge>
							) : null}
							<span className="ml-auto text-xs text-tertiary">{m.CHART_CAPTION({ measure: m.SLV_ACTOR_MEASURE, window: m.SLV_PERIOD_1H, scope: data.actor })}</span>
						</div>
						<p className="text-sm text-secondary">{data.found ? m.SLV_ACTOR_SUMMARY(data.kind === "agent", data.actor, data.summary) : m.SLV_ACTOR_NOT_FOUND}</p>
						{Object.entries(data.parts).some(([, p]) => p === "failed") ? <Note tone="warning">{m.CHART_PARTIAL}</Note> : null}

						<div className="flex flex-col gap-2">
							<SubHeading>{m.SLV_NEXT_TITLE}</SubHeading>
							<ul className="flex flex-col gap-2">
								{data.next.map((n) => (
									<li key={n.id} className="flex flex-wrap items-center gap-2 text-sm text-secondary">
										<span>{m.SLV_NEXT[n.id](n.app ?? "")}</span>
										{n.id === "rasp_block" ? (
											<Link href={RASP_RULES_PATH} className="text-xs font-medium text-brand-secondary hover:underline">
												{m.SLV_OPEN_RASP_RULES}
											</Link>
										) : null}
										{n.id === "contain" && data.act.agentId && data.can.contain ? (
											<Button size="xs" color="primary-destructive" isLoading={actions.aid.busy === `kill:${data.act.agentId}`} isDisabled={!!actions.aid.busy} onPress={() => void actions.aid.kill(data.act.agentId!, data.actor)}>
												{m.SLV_CONTAIN}
											</Button>
										) : null}
									</li>
								))}
							</ul>
							{data.act.blockTarget && (data.can.act || data.can.cases) ? (
								<div className="flex flex-col gap-2">
									{data.can.act ? <TtlPicker ttl={ttl} onTtl={setTtl} /> : null}
									<ClientActions client={{ client: data.act.blockTarget, active: null }} actions={actions.scc} can={{ act: data.can.act, cases: data.can.cases }} ttl={ttl} />
								</div>
							) : null}
						</div>
					</section>

					<div className="grid grid-cols-1 gap-3 xl:grid-cols-5">
						<section className={cx(SURFACE, "p-3 lg:p-4 xl:col-span-3")}>
							<ChartFrame
								title={m.SLV_ACTOR_GRAPH_TITLE}
								measure={m.SLV_ACTOR_GRAPH_MEASURE}
								period={m.SLV_PERIOD_1H}
								scope={data.actor}
								state={data.graph.nodes.length > 1 ? "ready" : "empty"}
								empty={m.SLV_ACTOR_GRAPH_EMPTY}
								hint={m.SLV_ACTOR_GRAPH_HINT}
								table={
									<ul className="flex flex-col gap-1 text-xs">
										{data.graph.edges.map((e) => (
											<li key={e.id}>{edgeLabel(e, data.graph.nodes.find((x) => x.id === e.from), data.graph.nodes.find((x) => x.id === e.to))}</li>
										))}
									</ul>
								}
							>
								<ConnectionGraph
									nodes={data.graph.nodes}
									edges={data.graph.edges}
									selected={selected}
									onSelect={setSelected}
									labelOf={(n) => nodeLabel(n, data.windowSeconds)}
									edgeLabel={(e, a, b) => edgeLabel(e, a, b)}
									ariaLabel={m.SLV_GRAPH_ARIA(data.graph.nodes.length, data.graph.edges.length)}
									compact
									animate={false}
								/>
							</ChartFrame>
						</section>
						<section className={cx(SURFACE, "flex flex-col gap-2 p-3 lg:p-4 xl:col-span-2")}>
							<SubHeading>{m.SLV_ACTOR_TIMELINE}</SubHeading>
							{selectedNode ? (
								<button type="button" className="self-start text-xs font-medium text-brand-secondary hover:underline" onClick={() => setSelected(null)}>
									{m.SLV_ACTOR_TIMELINE_ALL}
								</button>
							) : null}
							{timeline.length === 0 ? (
								<Note>{m.SLV_ACTOR_TIMELINE_EMPTY}</Note>
							) : (
								<ol className="flex max-h-[60vh] flex-col overflow-y-auto">
									{timeline.map((t) => (
										<li key={t.id} className="flex flex-col gap-0.5 border-t border-secondary py-1.5 text-xs first:border-t-0">
											<div className="flex flex-wrap items-center gap-2">
												<time dateTime={t.at} className="tabular-nums text-tertiary">
													{formatDateTime(t.at)}
												</time>
												<span className="text-tertiary">{m.SLV_LAYER_LABELS[t.layer]}</span>
												<ThreatBadge threat={t.threat} />
											</div>
											<div className="text-text-primary">{t.what.map((w) => whatLabel(t.layer === "traps" ? "edge" : t.layer, w)).join(", ") || m.SLV_ACTOR_NO_FINDING}</div>
											{t.app || t.route || t.detail ? <div className="text-secondary">{[t.app, t.route, t.detail].filter(Boolean).join(" · ")}</div> : null}
											{/* SHIELD: security drill-down — the item's raw record. */}
											<RecordLink row={t} />
										</li>
									))}
								</ol>
							)}
						</section>
					</div>

					{data.rules.length ? (
						<section className={cx(SURFACE, "flex flex-col gap-2 p-3 lg:p-4")}>
							<SubHeading>{m.SLV_ACTOR_RULES}</SubHeading>
							<table className="w-full text-xs">
								<thead>
									<tr className="text-left text-tertiary">
										<th className="py-1 font-medium">{m.SLV_COL_WHEN}</th>
										<th className="py-1 font-medium">{m.SLV_COL_RULE}</th>
										<th className="py-1 font-medium">{m.SLV_COL_OUTCOME}</th>
										<th className="py-1 font-medium">{m.SLV_COL_TARGET}</th>
									</tr>
								</thead>
								<tbody>
									{data.rules.map((r) => (
										<tr key={r.id} className="border-t border-secondary">
											<td className="py-1">{formatDateTime(r.at)}</td>
											<td className="py-1">
												{/* SHIELD: security drill-down — the action's detail on the Rules page. */}
												<Link href={responseActionHref(r.id)} className="text-brand-secondary hover:underline">
													{r.ruleName}
												</Link>
											</td>
											<td className="py-1">{m.SLV_OUTCOME_LABELS[r.outcome] ?? r.outcome}</td>
											<td className="py-1 font-mono">{r.target}</td>
										</tr>
									))}
								</tbody>
							</table>
						</section>
					) : null}
					<p className="text-[11px] text-quaternary">{m.SLV_ACTOR_LIMITS(fmtCount(data.summary.requests))}</p>
				</>
			) : null}
		</div>
	);
}
