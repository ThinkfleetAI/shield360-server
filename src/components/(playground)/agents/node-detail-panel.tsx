"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowDownLeft, ArrowUpRight, ListFilter, Loader2 } from "lucide-react";
import {
	Sheet,
	SheetContent,
	SheetDescription,
	SheetHeader,
	SheetTitle,
} from "@/components/ui/sheet";
import getMessage from "@/constants/messages";
import { getData } from "@/utils/api";
import { formatDateTime } from "@/utils/date";
import { useRootStore } from "@/store";
import { getFilterDetails } from "@/selectors/filter";
import { formatCompactNumber } from "@/components/(playground)/manage-dashboard/board-creator/utils/formatters";
// Types only: these modules run on the server.
import type {
	AggregateGraph,
	AggregateNode,
} from "@/lib/platform/agents/aggregate-graph";
import type {
	NodeDetail,
	NodeDetailSpan,
} from "@/lib/platform/agents/node-detail";
import {
	buildMonitoringHref,
	formatNodeCost,
	formatNodeLatency,
	traceDetailHref,
} from "./node-detail-links";
import { useWorkspaceHref } from "@/components/(playground)/workspaces/use-workspace-href";

// One node of the call graph, opened: how often it ran, how fast, how often
// it failed, where it sits in the graph, what it cost, and a way into the
// spans behind it.

interface NodeDetailPanelProps {
	agentKey: string;
	node: AggregateNode | null;
	graph: AggregateGraph | null;
	onSelectNode: (id: string) => void;
	onClose: () => void;
}

function Tile({ label, value }: { label: string; value: string }) {
	return (
		<div className="rounded-md border border-stone-200 px-3 py-2 dark:border-stone-800">
			<div className="text-xs text-stone-500 dark:text-stone-400">{label}</div>
			<div className="mt-0.5 font-semibold tabular-nums text-stone-900 dark:text-stone-100">
				{value}
			</div>
		</div>
	);
}

function SectionTitle({ children }: { children: React.ReactNode }) {
	return (
		<h3 className="mb-1 text-xs uppercase tracking-wide text-stone-400">{children}</h3>
	);
}

function percent(rate: number): string {
	return `${((Number.isFinite(rate) ? rate : 0) * 100).toFixed(1)}%`;
}

function EdgeList({
	title,
	icon,
	edges,
	nodesById,
	onSelectNode,
}: {
	title: string;
	icon: React.ReactNode;
	edges: Array<{ id: string; count: number }>;
	nodesById: Map<string, AggregateNode>;
	onSelectNode: (id: string) => void;
}) {
	const m = getMessage();
	return (
		<section>
			<SectionTitle>{title}</SectionTitle>
			{edges.length === 0 ? (
				<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENTS_NODE_NO_EDGES}</p>
			) : (
				<ul className="flex flex-col gap-1">
					{edges.map((edge) => {
						const target = nodesById.get(edge.id);
						const label = target?.spanName || edge.id;
						return (
							<li key={edge.id}>
								<button
									type="button"
									onClick={() => onSelectNode(edge.id)}
									aria-label={m.AGENTS_NODE_SELECT_EDGE(label)}
									className="flex w-full items-center justify-between gap-2 rounded-md border border-stone-200 px-2.5 py-1.5 text-left text-sm text-stone-700 transition hover:bg-stone-50 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-stone-800 dark:text-stone-200 dark:hover:bg-stone-900"
								>
									<span className="flex min-w-0 items-center gap-1.5">
										{icon}
										<span className="truncate">{label}</span>
										{target?.kind === "tool" ? (
											<span className="shrink-0 rounded-sm border border-orange-200 px-1 text-[10px] text-orange-700 dark:border-orange-900 dark:text-orange-400">
												{m.AGENTS_NODE_KIND_TOOL}
											</span>
										) : null}
									</span>
									<span className="shrink-0 text-xs tabular-nums text-stone-500 dark:text-stone-400">
										{m.AGENTS_NODE_EDGE_COUNT(edge.count)}
									</span>
								</button>
							</li>
						);
					})}
				</ul>
			)}
		</section>
	);
}

function SpanTable({
	title,
	spans,
	from,
}: {
	title: string;
	spans: NodeDetailSpan[];
	from: string;
}) {
	// SHIELD: workspace isolation — links to another workspace's pages go through the gate.
	const inWorkspace = useWorkspaceHref();
	const m = getMessage();
	if (spans.length === 0) return null;
	return (
		<section>
			<SectionTitle>{title}</SectionTitle>
			<table className="w-full text-sm">
				<thead>
					<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
						<th className="py-1 font-normal">{m.AGENTS_NODE_COL_TIME}</th>
						<th className="py-1 text-right font-normal">{m.AGENTS_NODE_COL_DURATION}</th>
						<th className="py-1 pl-3 text-right font-normal">{m.AGENTS_NODE_COL_STATUS}</th>
					</tr>
				</thead>
				<tbody>
					{spans.map((span) => (
						<tr
							key={`${span.traceId}-${span.spanId}`}
							className="border-b border-stone-100 last:border-0 dark:border-stone-900"
						>
							<td className="py-1.5">
								<Link
									href={traceDetailHref(span.spanId, from, inWorkspace) ?? ""}
									aria-label={m.AGENTS_NODE_OPEN_TRACE(span.spanId)}
									className="text-emerald-700 underline-offset-2 hover:underline focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:text-emerald-400"
								>
									{formatDateTime(span.timestampMs, {
										dateStyle: "short",
										timeStyle: "medium",
									})}
								</Link>
							</td>
							<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">
								{formatNodeLatency(span.durationMs)}
							</td>
							<td className="py-1.5 pl-3 text-right">
								<span
									className={
										span.error
											? "text-red-600 dark:text-red-400"
											: "text-stone-500 dark:text-stone-400"
									}
								>
									{span.error ? m.AGENTS_NODE_STATUS_ERROR : m.AGENTS_NODE_STATUS_OK}
								</span>
							</td>
						</tr>
					))}
				</tbody>
			</table>
		</section>
	);
}

export default function NodeDetailPanel({
	agentKey,
	node,
	graph,
	onSelectNode,
	onClose,
}: NodeDetailPanelProps) {
	const m = getMessage();
	const pathname = usePathname();
	const searchParams = useSearchParams();
	const filter = useRootStore(getFilterDetails);
	const timeLimit = filter.timeLimit;
	const startIso = timeLimit?.start ? new Date(timeLimit.start).toISOString() : "";
	const endIso = timeLimit?.end ? new Date(timeLimit.end).toISOString() : "";
	// The version the rest of the page is filtered to, if any.
	const versionHash = filter.selectedConfig?.versionFilter?.versionHash || "";

	const [detail, setDetail] = useState<NodeDetail | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const nodeName = node?.spanName || "";
	const nodeKind = node?.kind || "span";

	useEffect(() => {
		if (!nodeName) return;
		let cancelled = false;
		setLoading(true);
		setError(null);
		setDetail(null);
		const params = new URLSearchParams({ name: nodeName, kind: nodeKind });
		if (startIso && endIso) {
			params.set("start", startIso);
			params.set("end", endIso);
		}
		if (versionHash) params.set("versionHash", versionHash);
		(async () => {
			try {
				const body = (await getData({
					url: `/api/agents/${encodeURIComponent(agentKey)}/graph/node?${params.toString()}`,
					method: "GET",
				})) as { data?: NodeDetail; err?: string; error?: string } | null;
				if (cancelled) return;
				if (!body || body.err || body.error || !body.data) {
					setError(String(body?.err || body?.error || m.AGENTS_NODE_ERROR_LOAD_FAILED));
					return;
				}
				setDetail(body.data);
			} catch {
				if (!cancelled) setError(m.AGENTS_NODE_ERROR_LOAD_FAILED);
			} finally {
				if (!cancelled) setLoading(false);
			}
		})();
		return () => {
			cancelled = true;
		};
		// m is a static module.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [agentKey, nodeName, nodeKind, startIso, endIso, versionHash]);

	const nodesById = useMemo(() => {
		const map = new Map<string, AggregateNode>();
		for (const n of graph?.nodes || []) map.set(n.id, n);
		return map;
	}, [graph]);

	const { incoming, outgoing } = useMemo(() => {
		const edges = graph?.edges || [];
		if (!node) return { incoming: [], outgoing: [] };
		return {
			incoming: edges
				.filter((e) => e.to === node.id && e.from !== node.id)
				.map((e) => ({ id: e.from, count: e.count }))
				.sort((a, b) => b.count - a.count),
			outgoing: edges
				.filter((e) => e.from === node.id && e.to !== node.id)
				.map((e) => ({ id: e.to, count: e.count }))
				.sort((a, b) => b.count - a.count),
		};
	}, [graph, node]);

	const isTool = nodeKind === "tool";
	const search = searchParams?.toString() ?? "";
	const from = `${pathname}${search ? `?${search}` : ""}`;
	const monitoringHref = node
		? buildMonitoringHref({
				pathname,
				search,
				node: { name: node.spanName, kind: node.kind },
				timeLimit: { type: timeLimit?.type, start: timeLimit?.start, end: timeLimit?.end },
			})
		: "";

	const windowLabel =
		startIso && endIso
			? m.AGENTS_NODE_WINDOW(formatDateTime(startIso), formatDateTime(endIso))
			: "";

	return (
		<Sheet open={Boolean(node)} onOpenChange={(open) => !open && onClose()}>
			<SheetContent className="w-full overflow-y-auto sm:max-w-lg">
				{node ? (
					<>
						<SheetHeader>
							<SheetTitle className="break-all pr-6">{node.spanName}</SheetTitle>
							<SheetDescription>
								{isTool ? m.AGENTS_NODE_KIND_TOOL : m.AGENTS_NODE_KIND_SPAN}
								{windowLabel ? ` · ${windowLabel}` : ""}
							</SheetDescription>
						</SheetHeader>

						<div className="mt-4 flex flex-col gap-5">
							{loading ? (
								<div className="flex items-center gap-2 text-sm text-stone-500 dark:text-stone-400">
									<Loader2 className="h-4 w-4 animate-spin" />
									{m.AGENTS_NODE_LOADING}
								</div>
							) : error ? (
								<div
									role="alert"
									className="rounded-md border border-red-200 p-3 text-sm text-red-600 dark:border-red-900 dark:text-red-400"
								>
									{error}
								</div>
							) : detail && detail.summary.calls === 0 ? (
								<p className="text-sm text-stone-500 dark:text-stone-400">{m.AGENTS_NODE_EMPTY}</p>
							) : detail ? (
								<div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
									<Tile
										label={isTool ? m.AGENTS_NODE_INVOCATIONS : m.AGENTS_NODE_CALLS}
										value={formatCompactNumber(detail.summary.calls)}
									/>
									<Tile label={m.AGENTS_NODE_P50} value={formatNodeLatency(detail.summary.p50Ms)} />
									<Tile label={m.AGENTS_NODE_P95} value={formatNodeLatency(detail.summary.p95Ms)} />
									<Tile
										label={isTool ? m.AGENTS_NODE_FAILURE_RATE : m.AGENTS_NODE_ERROR_RATE}
										value={percent(detail.summary.errorRate)}
									/>
								</div>
							) : null}

							<EdgeList
								title={m.AGENTS_NODE_INCOMING}
								icon={<ArrowDownLeft className="h-3.5 w-3.5 shrink-0 text-stone-400" />}
								edges={incoming}
								nodesById={nodesById}
								onSelectNode={onSelectNode}
							/>
							<EdgeList
								title={m.AGENTS_NODE_OUTGOING}
								icon={<ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-stone-400" />}
								edges={outgoing}
								nodesById={nodesById}
								onSelectNode={onSelectNode}
							/>

							{detail && detail.models.length > 0 ? (
								<section>
									<SectionTitle>{m.AGENTS_NODE_MODELS}</SectionTitle>
									<table className="w-full text-sm">
										<thead>
											<tr className="text-left text-xs text-stone-500 dark:text-stone-400">
												<th className="py-1 font-normal">{m.AGENTS_NODE_MODEL}</th>
												<th className="py-1 text-right font-normal">{m.AGENTS_NODE_CALLS}</th>
												<th className="py-1 text-right font-normal">{m.AGENTS_NODE_INPUT_TOKENS}</th>
												<th className="py-1 text-right font-normal">{m.AGENTS_NODE_OUTPUT_TOKENS}</th>
												<th className="py-1 text-right font-normal">{m.AGENTS_NODE_COST}</th>
											</tr>
										</thead>
										<tbody>
											{detail.models.map((model) => (
												<tr
													key={model.model}
													className="border-b border-stone-100 last:border-0 dark:border-stone-900"
												>
													<td className="max-w-40 truncate py-1.5 text-stone-700 dark:text-stone-200" title={model.model}>
														{model.model}
													</td>
													<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">
														{formatCompactNumber(model.calls)}
													</td>
													<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">
														{formatCompactNumber(model.inputTokens)}
													</td>
													<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">
														{formatCompactNumber(model.outputTokens)}
													</td>
													<td className="py-1.5 text-right tabular-nums text-stone-600 dark:text-stone-300">
														{formatNodeCost(model.cost)}
													</td>
												</tr>
											))}
										</tbody>
									</table>
								</section>
							) : null}

							{detail && isTool ? (
								<SpanTable title={m.AGENTS_NODE_SLOWEST} spans={detail.slowest} from={from} />
							) : null}
							{detail ? (
								<SpanTable title={m.AGENTS_NODE_RECENT} spans={detail.examples} from={from} />
							) : null}

							<div>
								<Link
									href={monitoringHref}
									onClick={onClose}
									className="inline-flex items-center gap-2 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-sm font-medium text-emerald-700 transition hover:bg-emerald-100 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-400 dark:hover:bg-emerald-950"
								>
									<ListFilter className="h-4 w-4" />
									{m.AGENTS_NODE_VIEW_SPANS}
								</Link>
							</div>
						</div>
					</>
				) : null}
			</SheetContent>
		</Sheet>
	);
}
