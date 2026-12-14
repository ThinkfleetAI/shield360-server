"use client";

import { useEffect, useState } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Loader2 } from "lucide-react";
import getMessage from "@/constants/messages";
import { getData } from "@/utils/api";
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from "@/components/ui/sheet";
import type { TrafficEdge, TrafficTarget } from "@/lib/platform/traffic/agent-traffic";
import { formatCost, formatCount, formatDateTime, formatMs, formatTime } from "./traffic-format";
import { NewTabLink, OPENABLE, SpanDetailSheet, openable } from "./span-rows";

interface TrafficEdgePanelProps {
	agentKey: string;
	agentName: string;
	target: TrafficTarget | null;
	range: { start: number; end: number };
	onClose: () => void;
}

/** SHIELD: drill-down (drill3) — with `href` (an anchor), the figure jumps to the list on this panel that holds what it counts. */
function Stat({ label, value, href }: { label: string; value: string; href?: string }) {
	const body = (
		<>
			<div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
			<div className="mt-0.5 font-semibold tabular-nums text-stone-900 dark:text-stone-100">{value}</div>
		</>
	);
	if (!href) return <div className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">{body}</div>;
	return (
		<a href={href} className="rounded-md border border-stone-200 px-3 py-2 text-left dark:border-stone-800">
			{body}
		</a>
	);
}

function SectionTitle({ children }: { children: string }) {
	return <h3 className="mb-1 text-xs uppercase tracking-wide text-stone-400">{children}</h3>;
}

/**
 * One spoke of an agent's traffic map, opened: the "follow stream" view for a
 * single agent→target conversation, down to the spans to open in the trace
 * view.
 */
export default function TrafficEdgePanel({ agentKey, agentName, target, range, onClose }: TrafficEdgePanelProps) {
	const m = getMessage();
	const pathname = usePathname();
	const search = useSearchParams()?.toString() ?? "";
	const [edge, setEdge] = useState<TrafficEdge | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	// The agent page is the current project, so every span here opens in place.
	const [openSpanId, setOpenSpanId] = useState<string | null>(null);
	const folded = Boolean(target?.folded);

	useEffect(() => {
		setOpenSpanId(null);
		if (!target || folded) {
			setEdge(null);
			return;
		}
		let cancelled = false;
		setLoading(true);
		setError(null);
		const qs = new URLSearchParams({
			kind: target.kind,
			target: target.target,
			start: new Date(range.start).toISOString(),
			end: new Date(range.end).toISOString(),
		});
		(async () => {
			try {
				const body = (await getData({ url: `/api/agents/${agentKey}/traffic/edge?${qs}`, method: "GET" })) as {
					data?: TrafficEdge;
					err?: string;
				};
				if (cancelled) return;
				if (body?.err) throw new Error(body.err);
				setEdge(body.data ?? null);
			} catch (e) {
				if (!cancelled) setError(e instanceof Error ? e.message : String(e));
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [agentKey, target, folded, range.start, range.end]);

	const from = `${pathname}${search ? `?${search}` : ""}`;
	const title = target ? (folded ? m.TRAFFIC_OTHER_LABEL(target.folded!) : target.target) : "";

	return (
		<Sheet open={Boolean(target)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				{target ? (
					<>
						<SheetHeader>
							<SheetTitle className="break-all pr-6">{`${agentName} → ${title}`}</SheetTitle>
							<SheetDescription>
								{m.TRAFFIC_KIND_SINGULAR[target.kind]}
								{target.provider ? ` · ${m.TRAFFIC_VIA(target.provider)}` : ""}
								{` · ${formatDateTime(range.start)} – ${formatDateTime(range.end)}`}
							</SheetDescription>
						</SheetHeader>

						<div className="mt-4 flex flex-col gap-5">
							{folded ? (
								<>
									<p className="text-sm text-stone-600 dark:text-stone-300">{m.TRAFFIC_EDGE_FOLDED(target.folded!)}</p>
									<div className="grid grid-cols-2 gap-2">
										{/* noDrill: the folded targets' combined counts; each target is its own node on the map. */}
										<Stat label={m.TRAFFIC_EDGE_CALLS} value={formatCount(target.calls)} />
										{/* noDrill: as above. */}
										<Stat label={m.TRAFFIC_EDGE_ERRORS} value={formatCount(target.errors)} />
									</div>
								</>
							) : loading ? (
								<div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
									<Loader2 className="h-4 w-4 animate-spin" />
									{m.TRAFFIC_EDGE_LOADING}
								</div>
							) : error ? (
								<p className="text-sm text-red-600 dark:text-red-400">{error}</p>
							) : !edge || edge.summary.calls === 0 ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.TRAFFIC_EDGE_EMPTY}</p>
							) : (
								<>
									<div className="grid grid-cols-2 gap-2">
										<Stat href="#edge-recent" label={m.TRAFFIC_EDGE_CALLS} value={formatCount(edge.summary.calls)} />
										<Stat href="#edge-recent" label={m.TRAFFIC_EDGE_ERRORS} value={formatCount(edge.summary.errors)} />
										<Stat href="#edge-recent" label={m.TRAFFIC_EDGE_P50} value={formatMs(edge.summary.p50Ms)} />
										<Stat href="#edge-recent" label={m.TRAFFIC_EDGE_P95} value={formatMs(edge.summary.p95Ms)} />
										{target.kind === "model" ? (
											<>
												<Stat
													href="#edge-recent"
													label={m.TRAFFIC_EDGE_TOKENS}
													value={`${formatCount(edge.summary.inputTokens)} / ${formatCount(edge.summary.outputTokens)}`}
												/>
												<Stat href="#edge-recent" label={m.TRAFFIC_EDGE_COST} value={formatCost(edge.summary.cost)} />
											</>
										) : null}
									</div>

									{edge.spanNames.length ? (
										<section>
											<SectionTitle>{m.TRAFFIC_EDGE_SPAN_NAMES}</SectionTitle>
											<ul className="flex flex-col gap-1">
												{edge.spanNames.map((s) => (
													<li
														key={s.name}
														className="flex items-center justify-between gap-2 rounded-md border border-stone-200 px-2.5 py-1.5 text-sm dark:border-stone-800"
													>
														<span className="truncate text-stone-700 dark:text-stone-200">{s.name}</span>
														<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">
															{m.TRAFFIC_CALLS(s.calls)}
														</span>
													</li>
												))}
											</ul>
										</section>
									) : null}

									<section id="edge-recent">
										<SectionTitle>{m.TRAFFIC_EDGE_RECENT}</SectionTitle>
										<table className="w-full text-sm">
											<thead>
												<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
													<th className="pb-1 font-normal">{m.TRAFFIC_EDGE_COL_TIME}</th>
													<th className="pb-1 font-normal">{m.TRAFFIC_EDGE_COL_SPAN}</th>
													<th className="pb-1 text-right font-normal">{m.TRAFFIC_EDGE_COL_DURATION}</th>
													<th className="pb-1 text-right font-normal">{m.TRAFFIC_EDGE_COL_STATUS}</th>
													<th className="w-6 pb-1" aria-hidden />
												</tr>
											</thead>
											<tbody>
												{edge.recent.map((span) => (
													<tr
														key={`${span.traceId}-${span.spanId}`}
														className={`border-b border-stone-100 last:border-0 dark:border-stone-900 ${OPENABLE}`}
														{...openable(m.LIVE_NODE_OPEN_DETAIL(span.spanName), () => setOpenSpanId(span.spanId))}
													>
														<td className="py-1.5 pr-2 tabular-nums text-stone-600 dark:text-stone-300" title={formatDateTime(span.timestampMs)}>
															{formatTime(span.timestampMs)}
														</td>
														<td className="max-w-40 truncate py-1.5 pr-2 text-stone-700 dark:text-stone-200" title={span.spanName}>
															{span.spanName}
														</td>
														<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">{formatMs(span.durationMs)}</td>
														<td
															className={`py-1.5 text-right text-xs ${
																span.error ? "text-red-600 dark:text-red-400" : "text-stone-500 dark:text-stone-400"
															}`}
														>
															{span.error ? m.TRAFFIC_EDGE_STATUS_ERROR : m.TRAFFIC_EDGE_STATUS_OK}
														</td>
														<td className="py-1.5 pl-1.5 text-right">
															<NewTabLink spanId={span.spanId} from={from} />
														</td>
													</tr>
												))}
											</tbody>
										</table>
									</section>
								</>
							)}
						</div>

						<SpanDetailSheet
							modal
							spanId={openSpanId}
							navigationRows={edge?.recent.map((span) => ({ spanId: span.spanId, traceId: span.traceId }))}
							onSpanChange={setOpenSpanId}
							onClose={() => setOpenSpanId(null)}
						/>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
