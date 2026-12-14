"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import getMessage from "@/constants/messages";
import { getData } from "@/utils/api";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { SpanDetailNavigationRow } from "@/components/(playground)/observability/span-detail-sheet";
import type { LiveNodeDetail, LiveNodeRef, LiveNodeSession, LiveNodeVia, LiveViolation, LiveWindow } from "@/lib/platform/traffic/live-shared";
// SHIELD: live drill-down — open a guard event where it was found, or the violation in the feed.
import GuardEventDetailSheet from "@/components/(playground)/compliance/guard-event-detail";
import { VIOLATIONS_PATH } from "@/lib/platform/collector/policy-links";
import { isTrafficTargetKind } from "@/lib/platform/traffic/targets";
import { KIND_STYLE } from "./traffic-kinds";
import { formatCost, formatCount, formatDateTime, formatMs, formatTime } from "./traffic-format";
import { NewTabLink, OPENABLE, SpanDetailSheet, openable } from "./span-rows";

export interface LiveNodeOpen {
	ref: LiveNodeRef;
	title: string;
	/** "Agent", "Computer · macOS", "Model", … */
	subtitle: string;
	/** Links for an agent or computer in the current project. */
	links?: Array<{ href: string; label: string }>;
	/** Violations on this node in the window, from the map. */
	violations?: LiveViolation[];
	/** Agents and computers: whether the node is in the project open in the header. */
	isCurrentProject?: boolean;
	projectName?: string;
}

interface LiveNodeSheetProps {
	node: LiveNodeOpen | null;
	liveWindow: LiveWindow;
	onClose: () => void;
}

function query(ref: LiveNodeRef, liveWindow: LiveWindow, via: LiveNodeVia | null = null): string {
	const qs = new URLSearchParams({ window: liveWindow, type: ref.type });
	// SHIELD: live drill-down — only the calls with one counterpart.
	if (via && ref.type !== "target") {
		qs.set("via_kind", via.kind);
		qs.set("via_name", via.name);
	}
	if (ref.type === "agent") {
		qs.set("source", ref.sourceId);
		qs.set("env", ref.environment);
		qs.set("service", ref.service);
	} else if (ref.type === "computer") {
		qs.set("source", ref.sourceId);
		if (ref.collectorId) qs.set("collector", ref.collectorId);
		if (ref.hostName) qs.set("host", ref.hostName);
	} else {
		qs.set("kind", ref.kind);
		qs.set("target", ref.target);
	}
	return qs.toString();
}

/** SHIELD: drill-down (drill3) — with `href` (an anchor), the figure jumps to the list on this panel that holds what it counts. */
function Stat({ label, value, tone, href }: { label: string; value: string; tone?: string; href?: string }) {
	const body = (
		<>
			<div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
			<div className={`mt-0.5 font-semibold tabular-nums ${tone ?? "text-stone-900 dark:text-stone-100"}`}>{value}</div>
		</>
	);
	if (!href) return <div className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">{body}</div>;
	return (
		<a href={href} className="rounded-md border border-stone-200 px-3 py-2 text-left dark:border-stone-800">
			{body}
		</a>
	);
}

function Section({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section>
			<h3 className="mb-1.5 text-xs uppercase tracking-wide text-stone-400">{title}</h3>
			{children}
		</section>
	);
}

const ROW = "flex items-center justify-between gap-2 rounded-md border border-stone-200 px-2.5 py-1.5 text-sm dark:border-stone-800";

function sessionStatus(outcome: string): string {
	return !outcome || outcome === "unknown" ? getMessage().LIVE_NODE_SESSION_NO_OUTCOME : outcome.replace(/_/g, " ");
}

/** Only rows in the project open in the header can open: the detail reads that project's data. */
const canOpen = (row: { spanId: string; isCurrentProject: boolean }) => row.isCurrentProject && Boolean(row.spanId);

/**
 * SHIELD: live drill-down — how a violation opens: on its span; a guard event
 * (a coding-agent hook, the extension, the proxy) in its own detail; a
 * sequence-policy event in the Violations feed, which opens it by id; an
 * injection event in the feed. Only in the project open in the header.
 */
type ViolationOpen = { kind: "span" } | { kind: "guard"; eventId: string } | { kind: "feed"; href: string } | null;
function violationOpen(v: LiveViolation): ViolationOpen {
	if (!v.isCurrentProject) return null;
	if (v.spanId) return { kind: "span" };
	if (!v.eventId) return null;
	if (v.source === "guard") return { kind: "guard", eventId: v.eventId };
	if (v.source === "policy") return { kind: "feed", href: `${VIOLATIONS_PATH}?violation=${encodeURIComponent(v.eventId)}` };
	return { kind: "feed", href: VIOLATIONS_PATH };
}
// SHIELD: a session row carries its session id, for the detail's fallback summary.
const toNavRow = (row: { spanId: string; traceId?: string; sessionId?: string }): SpanDetailNavigationRow => ({
	spanId: row.spanId,
	...(row.traceId ? { traceId: row.traceId } : {}),
	...(row.sessionId ? { sessionId: row.sessionId } : {}),
});

function Sparkbars({ timeline }: { timeline: LiveNodeDetail["timeline"] }) {
	const max = Math.max(1, ...timeline.map((b) => b.calls));
	const w = 10;
	const h = 48;
	return (
		<svg viewBox={`0 0 ${timeline.length * w} ${h}`} preserveAspectRatio="none" className="h-12 w-full rounded-md border border-stone-200 dark:border-stone-800" role="img" aria-label={getMessage().LIVE_NODE_ACTIVITY}>
			{timeline.map((b, i) => {
				const bh = (b.calls / max) * (h - 4);
				const eh = b.calls ? (b.errors / b.calls) * bh : 0;
				return (
					<g key={b.t}>
						<title>{`${formatTime(b.t)} · ${b.calls.toLocaleString()}${b.errors ? ` · ${b.errors} err` : ""}`}</title>
						<rect x={i * w + 1} y={h - bh} width={w - 2} height={bh - eh} className="fill-stone-400 dark:fill-stone-600" />
						{eh > 0 ? <rect x={i * w + 1} y={h - eh} width={w - 2} height={eh} className="fill-red-500 dark:fill-red-400" /> : null}
					</g>
				);
			})}
		</svg>
	);
}

/**
 * Everything about one node of the live map, opened by double-clicking it:
 * totals, a timeline, what it talked to (or who talked to it), calls by
 * operation, the latest calls, and for computers what the collector saw.
 */
export default function LiveNodeSheet({ node, liveWindow, onClose }: LiveNodeSheetProps) {
	const m = getMessage();
	const pathname = usePathname();
	const router = useRouter();
	const [detail, setDetail] = useState<LiveNodeDetail | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	/** The span open in the detail sheet, and the list prev/next steps through. */
	const [openSpan, setOpenSpan] = useState<{ spanId: string; rows: SpanDetailNavigationRow[] } | null>(null);
	// SHIELD: live drill-down — the guard event open, and the counterpart the calls are narrowed to.
	const [openGuard, setOpenGuard] = useState<string | null>(null);
	const [via, setVia] = useState<LiveNodeVia | null>(null);

	// Another node starts unnarrowed.
	useEffect(() => setVia(null), [node]);

	useEffect(() => {
		setOpenSpan(null);
		setOpenGuard(null);
		if (!node) {
			setDetail(null);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setError(null);
		(async () => {
			try {
				const body = (await getData({ url: `/api/traffic/live/node?${query(node.ref, liveWindow, via)}`, method: "GET" })) as {
					data?: LiveNodeDetail;
					err?: string;
				};
				if (cancelled) return;
				if (body?.err) throw new Error(body.err);
				setDetail(body?.data ?? null);
			} catch (e) {
				if (!cancelled) setError(e instanceof Error ? e.message : String(e));
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [node, liveWindow, via]);

	const s = detail?.summary;
	const isTarget = node?.ref.type === "target";
	const failed = detail?.sources.filter((x) => !x.ok).length ?? 0;
	const c = detail?.collector;
	const from = pathname ?? "/traffic";
	const openFrom = (rows: Array<{ spanId: string; traceId?: string; sessionId?: string; isCurrentProject: boolean }>, spanId: string) =>
		setOpenSpan({ spanId, rows: rows.filter(canOpen).map(toNavRow) });
	// An agent or computer in another project: nothing in it can open here.
	const otherProjectHint =
		node && node.ref.type !== "target" && node.isCurrentProject === false && node.projectName
			? node.ref.type === "computer"
				? m.LIVE_TRAFFIC_OTHER_PROJECT_COMPUTER(node.projectName)
				: m.LIVE_TRAFFIC_OTHER_PROJECT(node.projectName)
			: null;
	const sessions = detail?.sessions;
	const showPerson = Boolean(sessions?.some((x) => x.user));

	return (
		<Sheet open={Boolean(node)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-2xl">
				{node ? (
					<>
						<SheetHeader>
							<SheetTitle className="break-all pr-6">{node.title}</SheetTitle>
							<SheetDescription>
								{node.subtitle} · {m.LIVE_NODE_WINDOW(m.LIVE_TRAFFIC_WINDOW_LABELS[liveWindow])}
							</SheetDescription>
						</SheetHeader>

						{node.links?.length ? (
							<div className="mt-3 flex flex-wrap gap-2 text-xs">
								{node.links.map((l) => (
									<Link
										key={l.href}
										href={l.href}
										className="rounded-md border border-stone-200 px-2 py-1 text-stone-700 hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:text-stone-200 dark:hover:bg-stone-900"
									>
										{l.label}
									</Link>
								))}
							</div>
						) : null}

						<div className="mt-4 flex flex-col gap-5">
							{loading && !detail ? (
								<div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
									<Loader2 className="h-4 w-4 animate-spin" />
									{m.LIVE_NODE_LOADING}
								</div>
							) : error ? (
								<p className="text-sm text-red-600 dark:text-red-400">{error}</p>
							) : detail && s ? (
								<>
									{failed ? <p className="text-xs text-amber-700 dark:text-amber-400">{m.LIVE_NODE_SOURCES_FAILED(failed)}</p> : null}
									{otherProjectHint ? <p className="text-xs text-stone-500 dark:text-stone-400">{otherProjectHint}</p> : null}
									{/* SHIELD: live drill-down — what the totals and calls below are narrowed to. */}
									{via ? (
										<div className="flex flex-wrap items-center gap-2 rounded-md border border-sky-200 bg-sky-50 px-2.5 py-1.5 text-sm text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-200" role="status">
											<span className="min-w-0 truncate">{m.LIVE_NODE_VIA(via.name)}</span>
											{loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden /> : null}
											<button type="button" onClick={() => setVia(null)} className="ml-auto text-xs underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-sky-500">
												{m.LIVE_NODE_VIA_CLEAR}
											</button>
										</div>
									) : null}

									<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
										<Stat href="#live-node-calls" label={m.LIVE_NODE_CALLS} value={formatCount(s.calls)} />
										<Stat
											href="#live-node-calls"
											label={m.LIVE_NODE_ERRORS}
											value={`${formatCount(s.errors)}${s.calls ? ` · ${((s.errors / s.calls) * 100).toFixed(1)}%` : ""}`}
											tone={s.errors ? "text-red-600 dark:text-red-400" : undefined}
										/>
										<Stat href="#live-node-calls" label={m.LIVE_NODE_TRACES} value={formatCount(s.traces)} />
										<Stat href="#live-node-calls" label={m.LIVE_NODE_COST} value={formatCost(s.cost)} />
										<Stat href="#live-node-calls" label={m.LIVE_NODE_P50} value={formatMs(s.p50Ms)} />
										<Stat href="#live-node-calls" label={m.LIVE_NODE_P95} value={formatMs(s.p95Ms)} />
										<Stat href="#live-node-calls" label={m.LIVE_NODE_TOKENS} value={`${formatCount(s.inputTokens)} / ${formatCount(s.outputTokens)}`} />
										<Stat href="#live-node-calls" label={m.LIVE_NODE_LAST_SEEN} value={s.lastSeenMs ? formatTime(s.lastSeenMs) : "—"} />
									</div>

									{node.violations?.length ? (
										<Section title={`${m.LIVE_TRAFFIC_VIOLATIONS} · ${node.violations.length.toLocaleString()}`}>
											<ul className="flex flex-col gap-1">
												{node.violations.slice(0, 30).map((v, _index, shownViolations) => {
													// SHIELD: live drill-down — a violation opens however it was recorded.
													const opens = violationOpen(v);
													const open =
														opens?.kind === "span"
															? () => openFrom(shownViolations, v.spanId)
															: opens?.kind === "guard"
																? () => setOpenGuard(opens.eventId)
																: null;
													return (
													<li
														key={v.id}
														className={`flex items-center justify-between gap-2 rounded-md border border-red-200 px-2.5 py-1.5 text-sm dark:border-red-900/70 ${open ? OPENABLE : ""}`}
														title={!v.isCurrentProject ? m.LIVE_NODE_OTHER_PROJECT_ROW(v.projectName) : undefined}
														{...(open ? openable(m.LIVE_NODE_OPEN_VIOLATION(v.category), open) : {})}
													>
														<span className="flex min-w-0 items-center gap-1.5">
															<span className={`size-2 shrink-0 rounded-full ${v.severity === "critical" ? "bg-red-600" : "bg-amber-500"}`} />
															<span className="truncate text-stone-800 dark:text-stone-100">{v.category}</span>
															<span className="shrink-0 text-xs text-stone-400">{m.LIVE_TRAFFIC_VIOLATION_SOURCES[v.source]}{v.action ? ` · ${v.action}` : ""}</span>
														</span>
														<span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums text-stone-500 dark:text-stone-400">
															{!v.isCurrentProject && node.ref.type === "target" ? <span className="text-stone-400">{v.projectName}</span> : null}
															{formatTime(v.timestampMs)}
															{opens?.kind === "span" ? <NewTabLink spanId={v.spanId} from={from} /> : null}
															{opens?.kind === "feed" ? (
																<Link href={opens.href} className="text-sky-700 underline dark:text-sky-400">
																	{m.LIVE_NODE_VIOLATION_IN_FEED}
																</Link>
															) : null}
														</span>
													</li>
													);
												})}
											</ul>
										</Section>
									) : null}

									<div id="live-node-calls" />
									{sessions ? (
										<Section title={sessions.length ? `${m.LIVE_NODE_SESSIONS} · ${sessions.length.toLocaleString()}` : m.LIVE_NODE_SESSIONS}>
											{detail.sessionsFailed ? <p className="mb-1.5 text-xs text-amber-700 dark:text-amber-400">{m.LIVE_NODE_SESSIONS_FAILED}</p> : null}
											{sessions.length ? (
												<SessionsTable
													sessions={sessions}
													showPerson={showPerson}
													from={from}
													onOpen={(spanId) => openFrom(sessions, spanId)}
												/>
											) : (
												<p className="text-sm text-stone-500 dark:text-stone-400">{m.LIVE_NODE_SESSIONS_EMPTY}</p>
											)}
										</Section>
									) : null}

									<Section title={m.LIVE_NODE_ACTIVITY}>
										<Sparkbars timeline={detail.timeline} />
									</Section>

									{c?.device ? (
										<Section title={m.LIVE_NODE_DEVICE}>
											{/* noDrill: facts about the computer itself (system, user, collector version, last seen), not counts; the computer's page is linked above. */}
											<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
												{/* noDrill: as above. */}
												<Stat label={m.LIVE_NODE_DEVICE_OS} value={m.LIVE_TRAFFIC_OS_LABELS[c.device.os] ?? c.device.os} />
												{/* noDrill: a fact about the computer. */}
												<Stat label={m.LIVE_NODE_DEVICE_USER} value={c.device.userName || "—"} />
												{/* noDrill: a fact about the computer. */}
												<Stat label={m.LIVE_NODE_DEVICE_VERSION} value={c.device.collectorVersion || "—"} />
												{/* noDrill: a fact about the computer. */}
												<Stat label={m.LIVE_NODE_DEVICE_SEEN} value={formatTime(c.device.lastSeenMs)} />
											</div>
										</Section>
									) : null}

									{detail.counterparts.length ? (
										<Section title={isTarget ? m.LIVE_NODE_REACHED_BY : m.LIVE_NODE_TALKS_TO}>
											<ul className="flex flex-col gap-1">
												{detail.counterparts.map((cp) => {
													const style = KIND_STYLE[cp.kind as keyof typeof KIND_STYLE];
													// SHIELD: live drill-down — an agent's or computer's counterpart narrows the calls to it.
													const narrows = !isTarget && !via && isTrafficTargetKind(cp.kind);
													return (
														<li
															key={`${cp.projectName}:${cp.kind}:${cp.name}`}
															className={`${ROW} ${narrows ? OPENABLE : ""}`}
															{...(narrows ? openable(m.LIVE_NODE_OPEN_COUNTERPART(cp.name), () => setVia({ kind: cp.kind as LiveNodeVia["kind"], name: cp.name })) : {})}
														>
															<span className="flex min-w-0 items-center gap-1.5">
																<span className={`size-2 shrink-0 rounded-full ${style?.swatch ?? "bg-stone-400"}`} />
																<span className="truncate text-stone-700 dark:text-stone-200">{cp.name}</span>
																{isTarget ? <span className="shrink-0 text-xs text-stone-400">{cp.projectName}</span> : null}
															</span>
															<span className={`shrink-0 text-xs tabular-nums ${cp.errors ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
																{m.TRAFFIC_CALLS(cp.calls)}
																{cp.errors ? ` · ${m.TRAFFIC_ERRORS(cp.errors)}` : ""}
															</span>
														</li>
													);
												})}
											</ul>
										</Section>
									) : null}

									{c && c.usage.length ? (
										<Section title={m.LIVE_NODE_USAGE}>
											<ul className="flex flex-col gap-1">
												{c.usage.map((u) => (
													<li key={`${u.host}:${u.tool}:${u.model}`} className={ROW}>
														<span className="truncate text-stone-700 dark:text-stone-200">
															{[u.tool, u.model].filter(Boolean).join(" → ")}
															{isTarget && u.host ? <span className="ml-1.5 text-xs text-stone-400">{u.host}</span> : null}
														</span>
														<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">
															{m.TRAFFIC_CALLS(u.calls)} · {formatCount(u.inputTokens)} / {formatCount(u.outputTokens)}
														</span>
													</li>
												))}
											</ul>
										</Section>
									) : null}

									{c && c.sites.length ? (
										<Section title={m.LIVE_NODE_SITES}>
											<ul className="flex flex-col gap-1">
												{c.sites.map((x) => (
													<li key={`${x.host}:${x.service}`} className={ROW}>
														<span className="truncate text-stone-700 dark:text-stone-200">
															{isTarget ? x.host : x.service}
														</span>
														<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">{Math.max(1, Math.round(x.seconds / 60))}m</span>
													</li>
												))}
											</ul>
										</Section>
									) : null}

									{c && c.processes.length ? (
										<Section title={m.LIVE_NODE_PROCESSES}>
											<ul className="flex flex-col gap-1">
												{c.processes.map((x) => (
													<li key={`${x.host}:${x.provider}`} className={ROW}>
														<span className="min-w-0 truncate text-stone-700 dark:text-stone-200">
															{isTarget ? `${x.host} · ` : `${x.provider} · `}
															<span className="font-mono text-xs">{x.processes.join(", ")}</span>
														</span>
														<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">{formatCount(x.samples)}</span>
													</li>
												))}
											</ul>
										</Section>
									) : null}

									{detail.operations.length ? (
										<Section title={m.LIVE_NODE_OPERATIONS}>
											<ul className="flex flex-col gap-1">
												{detail.operations.map((o) => (
													<li key={o.name} className={ROW}>
														<span className="truncate text-stone-700 dark:text-stone-200">{o.name}</span>
														<span className={`shrink-0 text-xs tabular-nums ${o.errors ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"}`}>
															{m.TRAFFIC_CALLS(o.calls)} · {formatMs(o.p50Ms)}
														</span>
													</li>
												))}
											</ul>
										</Section>
									) : null}

									{detail.recent.length ? (
										<Section title={m.LIVE_NODE_RECENT}>
											<table className="w-full text-sm">
												<thead>
													<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
														<th className="pb-1 font-normal">{m.LIVE_NODE_COL_TIME}</th>
														<th className="pb-1 font-normal">{m.LIVE_NODE_COL_OPERATION}</th>
														<th className="pb-1 font-normal">{m.LIVE_NODE_COL_WITH}</th>
														<th className="pb-1 text-right font-normal">{m.LIVE_NODE_COL_DURATION}</th>
														<th className="w-6 pb-1" aria-hidden />
													</tr>
												</thead>
												<tbody>
													{detail.recent.map((r) => (
														<tr
															key={`${r.spanId}:${r.timestampMs}`}
															className={`border-b border-stone-100 last:border-0 dark:border-stone-900 ${canOpen(r) ? OPENABLE : ""}`}
															title={!r.isCurrentProject ? m.LIVE_NODE_OTHER_PROJECT_ROW(r.projectName) : undefined}
															{...(canOpen(r) ? openable(m.LIVE_NODE_OPEN_DETAIL(r.name), () => openFrom(detail.recent, r.spanId)) : {})}
														>
															<td className="py-1.5 pr-2 tabular-nums text-stone-600 dark:text-stone-300" title={formatDateTime(r.timestampMs)}>
																{formatTime(r.timestampMs)}
															</td>
															<td className={`max-w-56 truncate py-1.5 pr-2 ${r.error ? "text-red-600 dark:text-red-400" : "text-stone-700 dark:text-stone-200"}`} title={r.subject ? `${r.name}\n${r.subject}` : r.name}>
																{r.name}
																{/* SHIELD: live drill-down — what the call acted on: the command, file or route. */}
																{r.subject ? <span className="block truncate font-mono text-xs text-stone-500 dark:text-stone-400">{r.subject}</span> : null}
															</td>
															<td className="max-w-40 truncate py-1.5 pr-2 text-stone-500 dark:text-stone-400" title={r.counterpart}>
																{r.counterpart || "—"}
															</td>
															<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">{formatMs(r.durationMs)}</td>
															<td className="py-1.5 pl-1.5 text-right">
																{canOpen(r) ? (
																	<NewTabLink spanId={r.spanId} from={from} />
																) : !r.isCurrentProject && isTarget ? (
																	<span className="text-xs text-stone-400">{r.projectName}</span>
																) : null}
															</td>
														</tr>
													))}
												</tbody>
											</table>
										</Section>
									) : null}

									{s.calls === 0 && !c?.usage.length && !c?.sites.length && !c?.processes.length ? (
										<p className="text-sm text-stone-500 dark:text-stone-400">{m.LIVE_NODE_EMPTY}</p>
									) : null}
								</>
							) : null}
						</div>

						{/* Rendered inside the node sheet so Esc and outside clicks close only the detail. */}
						{/* SHIELD: live drill-down — a guard event (a hook, the extension, the proxy) opened from Violations. */}
						<GuardEventDetailSheet
							eventId={openGuard}
							onClose={() => setOpenGuard(null)}
							onOpen={setOpenGuard}
							onFingerprint={(fingerprint) => router.push(`/compliance/data-protection?fingerprint=${encodeURIComponent(fingerprint)}`)}
						/>
						<SpanDetailSheet
							modal
							spanId={openSpan?.spanId ?? null}
							navigationRows={openSpan?.rows}
							onSpanChange={(spanId) => setOpenSpan((cur) => (cur ? { ...cur, spanId } : cur))}
							onClose={() => setOpenSpan(null)}
						/>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}

function SessionsTable({
	sessions,
	showPerson,
	from,
	onOpen,
}: {
	sessions: LiveNodeSession[];
	showPerson: boolean;
	from: string;
	onOpen: (spanId: string) => void;
}) {
	const m = getMessage();
	return (
		<table className="w-full text-sm">
			<thead>
				<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
					<th className="pb-1 font-normal">{m.LIVE_NODE_SESSION_COL_SESSION}</th>
					{showPerson ? <th className="pb-1 font-normal">{m.LIVE_NODE_SESSION_COL_PERSON}</th> : null}
					<th className="pb-1 font-normal">{m.LIVE_NODE_SESSION_COL_MODEL}</th>
					<th className="pb-1 font-normal">{m.LIVE_NODE_SESSION_COL_STARTED}</th>
					<th className="pb-1 font-normal">{m.LIVE_NODE_SESSION_COL_STATUS}</th>
					<th className="pb-1 text-right font-normal">{m.LIVE_NODE_SESSION_COL_COST}</th>
					<th className="w-6 pb-1" aria-hidden />
				</tr>
			</thead>
			<tbody>
				{sessions.map((x) => {
					const shortId = x.sessionId.slice(0, 8);
					const open = canOpen(x);
					return (
						<tr
							key={`${x.projectName}:${x.vendor}:${x.sessionId}`}
							className={`border-b border-stone-100 last:border-0 dark:border-stone-900 ${open ? OPENABLE : ""}`}
							title={!x.isCurrentProject ? m.LIVE_NODE_OTHER_PROJECT_ROW(x.projectName) : undefined}
							{...(open ? openable(m.LIVE_NODE_OPEN_DETAIL(m.LIVE_NODE_SESSION_LABEL(x.vendor, shortId)), () => onOpen(x.spanId)) : {})}
						>
							<td className="max-w-36 py-1.5 pr-2">
								<div className="truncate text-xs text-stone-700 dark:text-stone-200" title={x.vendor}>
									{x.vendor || "—"}
								</div>
								<div className="truncate font-mono text-[10px] text-stone-500 dark:text-stone-400" title={x.sessionId}>
									{shortId}
								</div>
							</td>
							{showPerson ? (
								<td className="max-w-36 truncate py-1.5 pr-2 text-stone-600 dark:text-stone-300" title={x.user}>
									{x.user || "—"}
								</td>
							) : null}
							<td className="max-w-32 truncate py-1.5 pr-2 font-mono text-xs text-stone-600 dark:text-stone-300" title={x.model}>
								{x.model || "—"}
							</td>
							<td className="py-1.5 pr-2 tabular-nums text-stone-600 dark:text-stone-300" title={x.startedMs ? formatDateTime(x.startedMs) : undefined}>
								{x.startedMs ? formatTime(x.startedMs) : "—"}
							</td>
							<td className="py-1.5 pr-2">
								<span className="inline-flex rounded-sm bg-stone-100 px-1.5 py-0.5 text-xs text-stone-700 dark:bg-stone-800 dark:text-stone-300">
									{sessionStatus(x.outcome)}
								</span>
							</td>
							<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">{formatCost(x.cost)}</td>
							<td className="py-1.5 pl-1.5 text-right">{open ? <NewTabLink spanId={x.spanId} from={from} /> : null}</td>
						</tr>
					);
				})}
			</tbody>
		</table>
	);
}
