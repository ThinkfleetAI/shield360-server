"use client";

// SHIELD: problems — one problem. The root cause card says which rule chose
// it and shows the evidence (when it started, its numbers, top errors, a
// change just before); the blast radius lists what calls it with a mini map;
// the timeline orders every signal; the linked alerts, detections and
// incident open where they are worked. Actions: acknowledge, open a case,
// open the trace of the top error, open the app. Rex explains on request,
// advisory only.
//
// SHIELD: problem investigation — every timeline entry and signal, the root
// card's recent change and top errors open a right-side panel that digs into
// it (investigation-panel.tsx), deep-linked as ?event=<id>&section=<part>.

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { appTracesHref } from "@/lib/platform/spend/app-cost-shared";
import { ArrowLeft, Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import getMessage from "@/constants/messages";
import { getRequestHeaders } from "@/utils/api";
import { logSpanHref } from "@/lib/platform/logs/links";
import { layoutMap, type MapEdge, type MapNode } from "@/lib/apm/shared";
import { signalKey, type ProblemDetailView, type ProblemGraph, type ProblemSignal } from "@/lib/problems/shared";
import { useApm } from "@/components/(playground)/apm/use-apm";
import { fmtCount, fmtMs, fmtPct } from "@/components/(playground)/apm/format";
import { SEVERITY_TONE } from "./problems-page";
// SHIELD: Rex panel — ask about this problem beside the page.
import AskRexButton from "@/components/(playground)/rex-panel/ask-rex-button";
import InvestigationPanel from "./investigation-panel";
import { ROOT_EVENT, parseEventId, parseSection, type InvestigationSection } from "@/lib/problems/investigation-shared";

const time = (ms: number | string) => new Date(ms).toLocaleString();
/** A clickable timeline entry, signal or evidence line. */
const ENTRY = "wrap-break-word rounded-sm hover:underline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand";

async function post<T>(url: string): Promise<T> {
	const res = await fetch(url, { method: "POST", headers: { ...getRequestHeaders(), "Content-Type": "application/json" }, body: "{}" });
	const json = await res.json().catch(() => ({}));
	if (!res.ok || json?.err) throw new Error(typeof json?.err === "string" ? json.err : getMessage().OPERATION_FAILED);
	return json.data as T;
}

/** `event`: the investigation the entry opens (none for the acknowledgement and the close). */
export type TimelineEntry = { at: number; label: string; kind: string; link?: string; event?: string };

/** Every signal by start, the root's start, the acknowledgement and the close, oldest first. */
export function timelineOf(p: ProblemDetailView): TimelineEntry[] {
	const m = getMessage();
	const out: TimelineEntry[] = p.signals.map((s: ProblemSignal) => ({
		at: s.startedAt,
		kind: s.type,
		label: `${m.PROBLEM_SIGNAL_TYPES[s.type] ?? s.type} · ${s.node.slice(s.node.indexOf(":") + 1)} · ${s.title}`,
		link: s.link,
		event: signalKey(s),
	}));
	if (p.rootCause) out.push({ at: p.rootCause.startedAt, kind: "root", label: m.PROBLEM_TIMELINE_ROOT(p.rootCause.label), event: ROOT_EVENT });
	if (p.acknowledgedAt) out.push({ at: Date.parse(p.acknowledgedAt), kind: "acknowledged", label: m.PROBLEM_TIMELINE_ACKNOWLEDGED(p.acknowledgedByEmail || m.PROBLEM_TIMELINE_SOMEONE) });
	if (p.closedAt) out.push({ at: Date.parse(p.closedAt), kind: "closed", label: m.PROBLEM_TIMELINE_CLOSED });
	return out.sort((a, b) => a.at - b.at || (a.kind === "root" ? -1 : b.kind === "root" ? 1 : 0));
}

function MiniMap({ graph }: { graph: ProblemGraph }) {
	const m = getMessage();
	const W = 132;
	const H = 36;
	const nodes: MapNode[] = graph.nodes.map((n) => ({ id: n.id, kind: n.kind, label: n.label, perSecond: null, errorRate: null, p95: null }));
	const edges: MapEdge[] = graph.edges.map((e) => ({ source: e.source, target: e.target, perSecond: 0, errorRate: e.errorRate, p95: null }));
	const placed = layoutMap(nodes, edges, 170, 52);
	const at = new Map(placed.map((p) => [p.id, p]));
	const meta = new Map(graph.nodes.map((n) => [n.id, n]));
	const width = Math.max(200, ...placed.map((p) => p.x + W)) + 16;
	const height = Math.max(60, ...placed.map((p) => p.y + H)) + 16;
	if (!graph.nodes.length) return null;
	return (
		<div className="overflow-auto rounded-md border border-stone-200 dark:border-stone-800">
			<svg role="img" aria-label={m.PROBLEM_MAP} width={width} height={height} viewBox={`0 0 ${width} ${height}`} className="block">
				{graph.edges.map((e) => {
					const a = at.get(e.source);
					const b = at.get(e.target);
					if (!a || !b) return null;
					return (
						<line
							key={`${e.source}>${e.target}`}
							x1={a.x + 8 + W}
							y1={a.y + 8 + H / 2}
							x2={b.x + 8}
							y2={b.y + 8 + H / 2}
							stroke={e.errorRate > 0.05 ? "#f43f5e" : "#94a3b8"}
							strokeWidth={1.5}
						/>
					);
				})}
				{placed.map((p) => {
					const n = meta.get(p.id)!;
					return (
						<g key={p.id} transform={`translate(${p.x + 8}, ${p.y + 8})`}>
							<rect width={W} height={H} rx={6} className="fill-white dark:fill-stone-950" stroke={n.root ? "#e11d48" : n.affected ? "#f59e0b" : "#a8a29e"} strokeWidth={n.root ? 2.5 : 1.5} />
							<text x={8} y={22} className="fill-stone-900 text-[11px] dark:fill-stone-100">
								{n.label.length > 18 ? `${n.label.slice(0, 17)}…` : n.label}
							</text>
						</g>
					);
				})}
			</svg>
		</div>
	);
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
	return (
		<section className="flex flex-col gap-2 rounded-md border border-stone-200 p-3 dark:border-stone-800">
			<h2 className="text-sm font-semibold text-stone-900 dark:text-stone-100">{title}</h2>
			{children}
		</section>
	);
}

/** SHIELD: Investigate an issue — Engineering's Investigate page, prefilled with this problem. */
function investigateProblemHref(data: { title: string; rootLabel: string; startedAt: string; closedAt: string | null; rootCause: { kind?: string } | null }): string {
	const start = Date.parse(data.startedAt);
	const params = new URLSearchParams({ q: getMessage().ISSUE_PREFILL_PROBLEM(data.title).slice(0, 2_000) });
	if (data.rootCause?.kind === "service" && data.rootLabel) params.set("apps", data.rootLabel);
	if (Number.isFinite(start)) {
		params.set("from", new Date(start - 3_600_000).toISOString());
		params.set("to", new Date(Math.min(Date.now(), data.closedAt ? Date.parse(data.closedAt) : Date.now())).toISOString());
	}
	return `/telemetry/investigate?${params.toString()}`;
}

export default function ProblemDetail({ id }: { id: string }) {
	const m = getMessage();
	const { data, error, loading, retry } = useApm<ProblemDetailView>(id ? `/api/telemetry/problems/${encodeURIComponent(id)}` : null);
	const [busy, setBusy] = useState<string | null>(null);
	const [caseOpened, setCaseOpened] = useState(false);
	const [rex, setRex] = useState<{ text?: string; refused?: string; failed?: boolean } | null>(null);
	const timeline = useMemo(() => (data ? timelineOf(data) : []), [data]);
	const [open, setOpen] = useState<{ event: string; section: InvestigationSection | null } | null>(null);
	// SHIELD: problem investigation — the panel's address is the page's ?event= (and &section=).
	useEffect(() => {
		const read = () => {
			const q = new URLSearchParams(window.location.search);
			const event = q.get("event");
			setOpen(event && parseEventId(event) ? { event, section: parseSection(q.get("section")) } : null);
		};
		read();
		window.addEventListener("popstate", read);
		return () => window.removeEventListener("popstate", read);
	}, []);
	const openEvent = useCallback((event: string, section: InvestigationSection | null = null) => {
		setOpen({ event, section });
		const url = new URL(window.location.href);
		url.searchParams.set("event", event);
		if (section) url.searchParams.set("section", section);
		else url.searchParams.delete("section");
		window.history.pushState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
	}, []);
	const closeEvent = useCallback(() => {
		setOpen(null);
		const url = new URL(window.location.href);
		url.searchParams.delete("event");
		url.searchParams.delete("section");
		window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
	}, []);

	if (error)
		return (
			<section className="p-4">
				<div role="alert" className="flex flex-wrap items-center gap-2 rounded-md border border-rose-200 p-3 text-sm text-rose-700 dark:border-rose-900 dark:text-rose-300">
					<span>{error}</span>
					<Button size="sm" variant="outline" onClick={retry}>
						{m.PROBLEMS_RETRY}
					</Button>
				</div>
			</section>
		);
	if (loading || !data)
		return (
			<section className="flex items-center gap-2 p-6 text-sm text-stone-500" role="status">
				<Loader2 className="h-4 w-4 animate-spin" /> {m.PROBLEM_LOADING}
			</section>
		);

	const root = data.rootCause;
	const topTrace = root?.topErrors.find((e) => e.traceId && e.spanId);
	const acknowledge = async () => {
		setBusy("ack");
		try {
			await post(`/api/telemetry/problems/${encodeURIComponent(data.id)}/acknowledge`);
			retry();
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy(null);
		}
	};
	const openCase = async () => {
		setBusy("case");
		try {
			const res = await fetch("/api/cases", {
				method: "POST",
				headers: { ...getRequestHeaders(), "Content-Type": "application/json" },
				body: JSON.stringify({
					title: m.PROBLEM_CASE_TITLE(data.title).slice(0, 200),
					description: m.PROBLEM_CASE_DESCRIPTION(data.rootLabel, time(root?.startedAt ?? data.startedAt), data.signalCount, `/telemetry/problems/${data.id}`),
					severity: data.severity === "critical" ? "high" : "medium",
				}),
			});
			const json = await res.json().catch(() => ({}));
			if (!res.ok) throw new Error(json.err || m.OPERATION_FAILED);
			setCaseOpened(true);
			toast.success(m.PROBLEM_CASE_OPENED);
		} catch (err) {
			toast.error(err instanceof Error ? err.message : m.OPERATION_FAILED);
		} finally {
			setBusy(null);
		}
	};
	const askRex = async () => {
		setBusy("rex");
		try {
			const r = await post<{ status: string; text?: string; reason?: string }>(`/api/telemetry/problems/${encodeURIComponent(data.id)}/summary`);
			setRex(r.status === "ok" ? { text: r.text } : r.status === "refused" ? { refused: m.PROBLEM_REX_REFUSED[r.reason ?? ""] ?? m.PROBLEM_REX_FAILED } : { failed: true });
		} catch {
			setRex({ failed: true });
		} finally {
			setBusy(null);
		}
	};
	const summaryText = rex?.text ?? data.summary?.text ?? null;

	return (
		<section className="flex flex-col gap-3 p-4">
			<Link href="/telemetry/problems" className="inline-flex items-center gap-1 text-xs text-stone-500 hover:underline dark:text-stone-400">
				<ArrowLeft className="h-3 w-3" /> {m.PROBLEM_BACK}
			</Link>
			<div className="flex flex-wrap items-start justify-between gap-2">
				<div className="min-w-0">
					<h1 className="text-base font-semibold text-stone-900 dark:text-stone-100">{data.title}</h1>
					<p className="flex flex-wrap items-center gap-2 text-xs text-stone-500 dark:text-stone-400">
						<span className={`rounded-sm px-1.5 py-0.5 text-[11px] font-medium ${SEVERITY_TONE[data.severity]}`}>{m.PROBLEM_SEVERITY_LABELS[data.severity]}</span>
						<span>{data.status === "open" ? (data.acknowledgedAt ? m.PROBLEM_STATUS_LABELS.acknowledged : m.PROBLEM_STATUS_LABELS.open) : m.PROBLEM_STATUS_LABELS.closed}</span>
						<span>{time(data.startedAt)}</span>
					</p>
				</div>
				<div className="flex flex-wrap gap-2">
					<AskRexButton item={{ kind: "problem", id: data.id }} />
					{/* SHIELD: Investigate an issue — prefilled with the problem, its root app and its window; nothing runs until the person starts it. */}
					<Button size="sm" variant="outline" asChild>
						<Link href={investigateProblemHref(data)}>{m.ISSUE_FROM_PROBLEM}</Link>
					</Button>
					{data.canManage && data.status === "open" ? (
						<Button size="sm" variant="outline" disabled={!!data.acknowledgedAt || busy === "ack"} onClick={acknowledge}>
							{data.acknowledgedAt ? m.PROBLEM_ACKNOWLEDGED : m.PROBLEM_ACKNOWLEDGE}
						</Button>
					) : null}
					{caseOpened ? (
						// SHIELD: workspace isolation — cases are Security's page.
						<span role="status" className="text-xs text-stone-600 dark:text-stone-300">
							{m.PROBLEM_CASE_OPENED}
						</span>
					) : (
						<Button size="sm" variant="outline" disabled={busy === "case"} onClick={openCase}>
							{m.PROBLEM_OPEN_CASE}
						</Button>
					)}
					{topTrace ? (
						<Button size="sm" variant="outline" asChild>
							<Link href={logSpanHref({ spanId: topTrace.spanId, traceId: topTrace.traceId, from: `/telemetry/problems/${data.id}` })}>{m.PROBLEM_OPEN_TRACE}</Link>
						</Button>
					) : null}
					{/* SHIELD: workspace isolation — the app page is Security's; the root service's traces are Engineering's own. */}
					{root?.agentKey ? (
						<Button size="sm" variant="outline" asChild>
							<Link href={appTracesHref(root.label)}>{m.APM_OPEN_APP_TRACES(root.label)}</Link>
						</Button>
					) : null}
				</div>
			</div>

			<div className="grid gap-3 lg:grid-cols-2">
				<Card title={m.PROBLEM_ROOT_CAUSE}>
					{root ? (
						<div className="flex flex-col gap-2 text-xs" data-testid="root-cause">
							<p className="text-sm font-medium text-stone-900 dark:text-stone-100">
								{root.label} <span className="text-xs font-normal text-stone-500">· {m.APM_MAP_KIND[root.kind]}</span>
							</p>
							<p className="text-stone-600 dark:text-stone-300">{m.PROBLEM_ROOT_RULES[root.rule]}</p>
							<p className="text-stone-600 dark:text-stone-300">{m.PROBLEM_ROOT_STARTED(time(root.startedAt))}</p>
							<div>
								<Button size="sm" variant="outline" onClick={() => openEvent(ROOT_EVENT)}>
									{m.PROBLEM_INV_INVESTIGATE}
								</Button>
							</div>
							<dl className="grid grid-cols-3 gap-2">
								<div>
									<dt className="text-stone-500">{m.PROBLEM_METRIC_REQUESTS}</dt>
									<dd className="tabular-nums">{root.metrics.requests != null ? fmtCount(root.metrics.requests) : "—"}</dd>
								</div>
								<div>
									<dt className="text-stone-500">{m.PROBLEM_METRIC_ERRORS}</dt>
									<dd className="tabular-nums">{fmtPct(root.metrics.errorRate, 2)}</dd>
								</div>
								<div>
									<dt className="text-stone-500">{m.PROBLEM_METRIC_P95}</dt>
									<dd className="tabular-nums">{fmtMs(root.metrics.p95)}</dd>
								</div>
							</dl>
							<div>
								<h3 className="font-semibold text-stone-700 dark:text-stone-300">{m.PROBLEM_TOP_ERRORS}</h3>
								{root.topErrors.length ? (
									<ul className="space-y-0.5">
										{root.topErrors.map((e, i) => (
											<li key={i} className="wrap-break-word">
												<button type="button" className={`${ENTRY} text-left`} onClick={() => openEvent(ROOT_EVENT, "errors")}>
													{m.PROBLEM_ERROR_LINE(e.operation, e.type, e.count)}
												</button>
												{e.message ? <span className="block text-stone-500">{e.message}</span> : null}
											</li>
										))}
									</ul>
								) : (
									<p className="text-stone-500">{m.PROBLEM_NO_ERRORS}</p>
								)}
							</div>
							<div>
								<h3 className="font-semibold text-stone-700 dark:text-stone-300">{m.PROBLEM_CHANGE}</h3>
								{root.change ? (
									<button type="button" className={`${ENTRY} text-left`} onClick={() => openEvent(ROOT_EVENT, "changes")}>
										{m.PROBLEM_CHANGE_LINE(m.PROBLEM_CHANGE_KINDS[root.change.kind] ?? root.change.kind, root.change.label, root.change.minutesBefore)}
									</button>
								) : (
									<p className="text-stone-600 dark:text-stone-300">{m.PROBLEM_NO_CHANGE}</p>
								)}
							</div>
							{root.alternatives.length ? (
								<div>
									<h3 className="font-semibold text-stone-700 dark:text-stone-300">{m.PROBLEM_ALTERNATIVES}</h3>
									<ul className="space-y-0.5">
										{root.alternatives.map((a) => (
											<li key={a.node}>
												{/* SHIELD: drill-down — an alternative root cause opens its own traces. */}
												<Link href={appTracesHref(a.label)} className="text-sky-700 hover:underline dark:text-sky-400">
													{a.label}
												</Link>
												: {m.PROBLEM_ALT_REASONS[a.reason]}
											</li>
										))}
									</ul>
								</div>
							) : null}
						</div>
					) : null}
				</Card>

				<Card title={m.PROBLEM_BLAST}>
					<p className="text-xs text-stone-600 dark:text-stone-300">{m.PROBLEM_BLAST_SUMMARY(data.blastRadius.requests, data.blastRadius.failedRequests)}</p>
					<MiniMap graph={data.graph} />
					{data.blastRadius.nodes.length ? (
						<ul className="space-y-0.5 text-xs">
							{data.blastRadius.nodes.map((n) => (
								<li key={n.node} className="flex flex-wrap justify-between gap-2">
									<span>
										{/* SHIELD: workspace isolation — a service's traces, in place of its app page (Security's). */}
										{n.agentKey ? (
											<Link href={appTracesHref(n.label)} className="text-sky-700 hover:underline dark:text-sky-400">
												{n.label}
											</Link>
										) : (
											n.label
										)}{" "}
										<span className="text-stone-500">
											· {m.PROBLEM_BLAST_DEPTH(n.depth)}
											{n.affected ? ` · ${m.PROBLEM_BLAST_AFFECTED}` : ""}
										</span>
									</span>
									<span className="tabular-nums text-stone-500">{fmtPct(n.errorRate, 1)}</span>
								</li>
							))}
						</ul>
					) : (
						<p className="text-xs text-stone-500">{m.PROBLEM_BLAST_EMPTY}</p>
					)}
				</Card>
			</div>

			<Card title={m.PROBLEM_REX}>
				<p className="text-[11px] text-stone-500 dark:text-stone-400">{m.PROBLEM_REX_ADVISORY}</p>
				{summaryText ? <div className="whitespace-pre-wrap text-xs text-stone-800 dark:text-stone-200">{summaryText}</div> : null}
				{rex?.refused ? <p className="text-xs text-amber-700 dark:text-amber-400">{rex.refused}</p> : null}
				{rex?.failed ? <p className="text-xs text-rose-700 dark:text-rose-400">{m.PROBLEM_REX_FAILED}</p> : null}
				{!rex?.text && data.summary ? <p className="text-[11px] text-stone-500">{m.PROBLEM_REX_BY(data.summary.model ?? "", time(data.summary.at))}</p> : null}
				{data.canManage ? (
					<div>
						<Button size="sm" variant="outline" disabled={busy === "rex"} onClick={askRex}>
							{busy === "rex" ? m.PROBLEM_REX_WORKING : summaryText ? m.PROBLEM_REX_AGAIN : m.PROBLEM_REX_ASK}
						</Button>
					</div>
				) : null}
			</Card>

			<div className="grid gap-3 lg:grid-cols-2">
				<Card title={m.PROBLEM_TIMELINE}>
					<ol className="space-y-1 text-xs" data-testid="problem-timeline">
						{timeline.map((t, i) => (
							<li key={i} className="flex gap-2">
								<span className="shrink-0 tabular-nums text-stone-500">{new Date(t.at).toLocaleTimeString()}</span>
								{/* SHIELD: problem investigation — each entry opens its panel; a signal's own page (maybe another workspace's) is not linked from here. */}
								{t.event ? (
									<button
										type="button"
										aria-haspopup="dialog"
										className={`${ENTRY} min-w-0 text-left ${t.kind === "root" ? "font-medium text-rose-700 dark:text-rose-400" : "text-sky-700 dark:text-sky-400"}`}
										onClick={() => openEvent(t.event!)}
									>
										{t.label}
									</button>
								) : (
									<span className="min-w-0 wrap-break-word">{t.label}</span>
								)}
							</li>
						))}
					</ol>
				</Card>
				<Card title={m.PROBLEM_INCIDENT}>
					{data.incident ? (
						<Link href={`/alerts/incidents?incident=${encodeURIComponent(data.incident.id)}`} className="text-xs text-sky-700 hover:underline dark:text-sky-400">
							{m.PROBLEM_OPEN_INCIDENT}: {data.incident.title}
						</Link>
					) : (
						<p className="text-xs text-stone-500">{m.PROBLEM_NO_INCIDENT}</p>
					)}
					<h3 className="mt-2 text-xs font-semibold text-stone-700 dark:text-stone-300">{m.PROBLEM_SIGNALS}</h3>
					<ul className="space-y-0.5 text-xs">
						{data.signals.map((s) => (
							<li key={`${s.type}:${s.sourceId}`} className="flex flex-wrap gap-1">
								<span className="text-stone-500">{m.PROBLEM_SIGNAL_TYPES[s.type] ?? s.type}</span>
								<button type="button" aria-haspopup="dialog" className={`${ENTRY} text-left text-sky-700 dark:text-sky-400`} onClick={() => openEvent(signalKey(s))}>
									{s.title}
								</button>
							</li>
						))}
					</ul>
				</Card>
			</div>
			{open ? <InvestigationPanel problem={data} event={open.event} section={open.section} onClose={closeEvent} /> : null}
		</section>
	);
}
