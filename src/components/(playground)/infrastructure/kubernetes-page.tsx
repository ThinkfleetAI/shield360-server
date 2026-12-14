"use client";

/**
 * SHIELD: Telemetry → Kubernetes: the nodes, namespaces, workloads and pods
 * an app runs on, from kubelet metrics (the Shield360 operator's node agent
 * with kubeletStats on, or the example DaemonSet). Tiles switch the list; a
 * namespace or workload narrows the pods; a node or pod opens its detail
 * (Metrics, Logs, Traces, Events).
 */

import { useMemo, useState } from "react";
import { Boxes, ExternalLink, Search, X } from "lucide-react";
import FeaturePageHeader from "@/components/(playground)/feature-page-header";
import { Input } from "@/components/ui/input";
import getMessage from "@/constants/messages";
import { docsPageUrl } from "@/constants/documentation-links";
import { formatDateTime } from "@/utils/date";
import { Empty, Failed, Forbidden, Loading, SELECT_CLASSES, useAlertsData } from "@/components/(playground)/alerts/parts";
import { INFRA_RANGES, type InfraRange, type KubeOverview, type KubePod } from "@/lib/infrastructure/shared";
import EntityDetail, { INFRA_DOCS, formatUnit, useDetailTarget } from "./entity-detail";
// SHIELD: cost behind everything — each workload's compute cost, read once when the workloads view opens.
import CostCell from "@/components/(playground)/cost/cost-cell";
import { useEntityCosts } from "@/components/(playground)/cost/use-entity-costs";
import { ENTITY_COST_API, entityCostQuery } from "@/lib/platform/cost/entity-cost-shared";
import { cn } from "@/lib/utils";

const TONE = "border-sky-200 bg-sky-50 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/40 dark:text-sky-300";
const VIEWS = ["nodes", "namespaces", "workloads", "pods"] as const;
type View = (typeof VIEWS)[number];
type PodFilter = { namespace?: string; workload?: string };

const HEAD = "px-3 py-2 font-medium";
const CELL = "px-3 py-2 text-stone-700 dark:text-stone-300";
const NAME = "px-3 py-2 font-medium text-stone-900 dark:text-stone-100";
const ROW_BUTTON = "text-left text-primary hover:underline";

function Share({ value }: { value: number | null }) {
	if (typeof value !== "number") return <span className="text-stone-400">—</span>;
	const tone = value >= 0.9 ? "bg-red-500" : value >= 0.75 ? "bg-amber-500" : "bg-emerald-500";
	return (
		<span className="flex items-center gap-2">
			<span className="h-1.5 w-16 overflow-hidden rounded-full bg-stone-100 dark:bg-stone-800" aria-hidden>
				<span className={`block h-full ${tone}`} style={{ width: `${Math.min(100, Math.max(0, value * 100))}%` }} />
			</span>
			<span className="tabular-nums">{formatUnit("share", value)}</span>
		</span>
	);
}

function Tile({ label, value, pressed, onClick }: { label: string; value: string; pressed: boolean; onClick: () => void }) {
	return (
		<button
			type="button"
			aria-pressed={pressed}
			onClick={onClick}
			className={`rounded-lg border p-3 text-left transition-colors ${
				pressed ? "border-sky-400 bg-sky-50 dark:border-sky-700 dark:bg-sky-950/40" : "border-stone-200 bg-white hover:border-stone-300 dark:border-stone-800 dark:bg-stone-900"
			}`}
		>
			<span className="block text-xs text-stone-500 dark:text-stone-400">{label}</span>
			<span className="block text-xl font-semibold tabular-nums text-stone-900 dark:text-stone-100">{value}</span>
		</button>
	);
}

function Table({ head, children }: { head: string[]; children: React.ReactNode }) {
	return (
		<div className="overflow-x-auto rounded-lg border border-stone-200 bg-white dark:border-stone-800 dark:bg-stone-900">
			<table className="w-full text-left text-sm">
				<thead className="border-b border-stone-200 text-xs text-stone-500 dark:border-stone-800 dark:text-stone-400">
					<tr>
						{head.map((h) => (
							<th key={h} className={HEAD}>
								{h}
							</th>
						))}
					</tr>
				</thead>
				<tbody className="divide-y divide-stone-100 dark:divide-stone-800">{children}</tbody>
			</table>
		</div>
	);
}

/** Pods narrowed by the namespace or workload chosen and the search text. */
export function filterPods(pods: KubePod[], filter: PodFilter, find: string, cluster: string): KubePod[] {
	const needle = find.trim().toLowerCase();
	return pods.filter(
		(p) =>
			(!cluster || p.cluster === cluster) &&
			(!filter.namespace || p.namespace === filter.namespace) &&
			(!filter.workload || `${p.namespace}/${p.workload?.name || ""}` === filter.workload) &&
			(!needle || p.name.toLowerCase().includes(needle) || p.namespace.toLowerCase().includes(needle) || (p.workload?.name || "").toLowerCase().includes(needle) || p.node.toLowerCase().includes(needle))
	);
}

export default function KubernetesPage() {
	const m = getMessage();
	const { range: urlRange, setRange, open } = useDetailTarget();
	const range: InfraRange = urlRange || "1h";
	const [view, setView] = useState<View>("pods");
	const [find, setFind] = useState("");
	const [cluster, setCluster] = useState("");
	const [filter, setFilter] = useState<PodFilter>({});
	const [load, reload] = useAlertsData<KubeOverview>(`/api/telemetry/infrastructure/kubernetes?range=${range}`);

	const data = load.state === "ready" ? load.data : null;
	const pods = useMemo(() => (data ? filterPods(data.pods, filter, find, cluster) : []), [data, filter, find, cluster]);
	const needle = find.trim().toLowerCase();
	const nodes = (data?.nodes || []).filter((n) => (!cluster || n.cluster === cluster) && (!needle || n.name.toLowerCase().includes(needle)));
	const clusterPods = data ? (cluster ? data.pods.filter((p) => p.cluster === cluster) : data.pods) : [];
	const namespaces = (data?.namespaces || []).filter((n) => (!cluster || clusterPods.some((p) => p.namespace === n.name)) && (!needle || n.name.toLowerCase().includes(needle)));
	const workloads = (data?.workloads || []).filter((w) => (!cluster || clusterPods.some((p) => p.namespace === w.namespace && p.workload?.name === w.name)) && (!needle || w.name.toLowerCase().includes(needle) || w.namespace.toLowerCase().includes(needle)));
	const empty = data && !data.pods.length && !data.nodes.length;
	const workloadIds = view === "workloads" ? (data?.workloads || []).map((w) => `${w.namespace}/${w.name}`) : [];
	const workloadCosts = useEntityCosts(workloadIds.length ? `${ENTITY_COST_API.engineering}?${entityCostQuery({ kind: "workload", ids: workloadIds, range })}` : null);
	const reporting = clusterPods.filter((p) => p.reporting).length;
	const narrow = (f: PodFilter) => {
		setFilter(f);
		setView("pods");
	};
	const docs = (
		<a className="inline-flex items-center gap-1 text-primary underline-offset-2 hover:underline" href={docsPageUrl(INFRA_DOCS, "send-kubernetes-metrics")} target="_blank" rel="noreferrer">
			{m.INFRA_DETAIL_DOCS_LINK}
			<ExternalLink className="h-3 w-3" aria-hidden />
		</a>
	);

	return (
		<div className="flex h-full w-full flex-col overflow-hidden">
			<FeaturePageHeader
				eyebrow={m.SIDEBAR_TELEMETRY}
				title={m.KUBE_TITLE}
				description={m.KUBE_DESCRIPTION}
				icon={<Boxes className="h-4 w-4" />}
				tone={TONE}
				actions={
					<div className="flex flex-wrap gap-2">
						{data && data.clusters.length > 1 ? (
							<select className={cn(SELECT_CLASSES, "w-auto")} value={cluster} onChange={(e) => setCluster(e.target.value)} aria-label={m.KUBE_CLUSTER_FILTER}>
								<option value="">{m.KUBE_ALL_CLUSTERS}</option>
								{data.clusters.map((c) => (
									<option key={c} value={c}>
										{c}
									</option>
								))}
							</select>
						) : null}
						<select className={cn(SELECT_CLASSES, "w-auto")} value={range} onChange={(e) => setRange(e.target.value as InfraRange)} aria-label={m.UPTIME_RANGE_LABEL}>
							{INFRA_RANGES.map((r) => (
								<option key={r} value={r}>
									{m.INFRA_RANGE_LABELS[r]}
								</option>
							))}
						</select>
					</div>
				}
			/>
			<section className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto p-4">
				{load.state === "loading" ? <Loading /> : null}
				{load.state === "forbidden" ? <Forbidden message={load.message} /> : null}
				{load.state === "error" ? <Failed message={load.message} onRetry={reload} /> : null}
				{empty ? <Empty action={docs}>{m.KUBE_EMPTY}</Empty> : null}
				{data && !empty ? (
					<>
						<div className="grid gap-3 sm:grid-cols-4">
							<Tile label={m.KUBE_VIEW_LABELS.nodes} value={String(nodes.length)} pressed={view === "nodes"} onClick={() => setView("nodes")} />
							<Tile label={m.KUBE_VIEW_LABELS.namespaces} value={String(namespaces.length)} pressed={view === "namespaces"} onClick={() => setView("namespaces")} />
							<Tile label={m.KUBE_VIEW_LABELS.workloads} value={String(workloads.length)} pressed={view === "workloads"} onClick={() => setView("workloads")} />
							<Tile label={m.KUBE_VIEW_LABELS.pods} value={m.KUBE_PODS_REPORTING(reporting, clusterPods.length)} pressed={view === "pods"} onClick={() => narrow({})} />
						</div>
						<p className="text-xs text-stone-500 dark:text-stone-400">{m.KUBE_CAPTION(m.INFRA_RANGE_LABELS[range])}</p>
						<div className="flex flex-wrap items-center gap-2">
							<div className="relative w-full max-w-xs">
								<Search className="pointer-events-none absolute left-2 top-2.5 h-4 w-4 text-stone-400" aria-hidden />
								<Input className="pl-8" value={find} onChange={(e) => setFind(e.target.value)} placeholder={m.KUBE_SEARCH} aria-label={m.KUBE_SEARCH} />
							</div>
							{view === "pods" && (filter.namespace || filter.workload) ? (
								<button
									type="button"
									onClick={() => setFilter({})}
									className="inline-flex items-center gap-1 rounded-full border border-stone-300 px-2 py-0.5 text-xs text-stone-700 hover:bg-stone-100 dark:border-stone-700 dark:text-stone-300 dark:hover:bg-stone-800"
									aria-label={m.KUBE_CLEAR_FILTER}
								>
									{filter.workload ? m.KUBE_FILTER_WORKLOAD(filter.workload) : m.KUBE_FILTER_NAMESPACE(filter.namespace || "")}
									<X className="h-3 w-3" aria-hidden />
								</button>
							) : null}
						</div>
						{data.truncated && view === "pods" ? <p className="text-xs text-amber-700 dark:text-amber-300">{m.KUBE_TRUNCATED(data.pods.length)}</p> : null}

						{view === "nodes" ? (
							nodes.length ? (
								<Table head={[m.INFRA_COL_NAME, m.KUBE_COL_CPU_CORES, m.INFRA_COL_MEMORY, m.INFRA_COL_MEMORY_USED, m.INFRA_COL_DISK, m.KUBE_VIEW_LABELS.pods, m.INFRA_COL_LAST_SEEN]}>
									{nodes.map((n) => (
										<tr key={n.name}>
											<td className={NAME}>
												<button type="button" className={ROW_BUTTON} onClick={() => open({ kind: "node", name: n.name })}>
													{n.name}
												</button>
												{!n.reporting ? <span className="ml-2 text-xs text-stone-400">{m.KUBE_NOT_REPORTING}</span> : null}
											</td>
											<td className={`${CELL} tabular-nums`}>{formatUnit("cores", n.cpuCores)}</td>
											<td className={CELL}>
												<Share value={n.memory} />
											</td>
											<td className={`${CELL} tabular-nums`}>{formatUnit("bytes", n.memoryBytes)}</td>
											<td className={CELL}>
												<Share value={n.disk} />
											</td>
											<td className={`${CELL} tabular-nums`}>{n.pods}</td>
											<td className={`${CELL} whitespace-nowrap`}>{n.lastSeen ? formatDateTime(n.lastSeen) : "—"}</td>
										</tr>
									))}
								</Table>
							) : (
								<Empty action={docs}>{m.KUBE_NODES_EMPTY}</Empty>
							)
						) : null}

						{view === "namespaces" ? (
							<Table head={[m.KUBE_COL_NAMESPACE, m.KUBE_VIEW_LABELS.workloads, m.KUBE_VIEW_LABELS.pods, m.KUBE_COL_CPU_CORES, m.INFRA_COL_MEMORY_USED]}>
								{namespaces.map((n) => (
									<tr key={n.name}>
										<td className={NAME}>
											<button type="button" className={ROW_BUTTON} onClick={() => narrow({ namespace: n.name })}>
												{n.name}
											</button>
										</td>
										<td className={`${CELL} tabular-nums`}>{n.workloads}</td>
										<td className={`${CELL} tabular-nums`}>{n.pods}</td>
										<td className={`${CELL} tabular-nums`}>{formatUnit("cores", n.cpuCores)}</td>
										<td className={`${CELL} tabular-nums`}>{formatUnit("bytes", n.memoryBytes)}</td>
									</tr>
								))}
							</Table>
						) : null}

						{view === "workloads" ? (
							workloads.length ? (
								<>
									<Table head={[m.INFRA_COL_NAME, m.KUBE_COL_KIND, m.KUBE_COL_NAMESPACE, m.KUBE_VIEW_LABELS.pods, m.KUBE_COL_CPU_CORES, m.INFRA_COL_MEMORY_USED, m.COST_COLUMN]}>
										{workloads.map((w) => (
											<tr key={`${w.namespace}/${w.kind}/${w.name}`}>
												<td className={NAME}>
													<button type="button" className={ROW_BUTTON} onClick={() => narrow({ workload: `${w.namespace}/${w.name}` })}>
														{w.name}
													</button>
												</td>
												<td className={CELL}>
													{w.kind || m.KUBE_KIND_UNKNOWN}
													{w.inferred ? <span className="ml-1 text-xs text-stone-400">{m.KUBE_INFERRED}</span> : null}
												</td>
												<td className={CELL}>{w.namespace}</td>
												<td className={`${CELL} tabular-nums`}>{w.pods}</td>
												<td className={`${CELL} tabular-nums`}>{formatUnit("cores", w.cpuCores)}</td>
												<td className={`${CELL} tabular-nums`}>{formatUnit("bytes", w.memoryBytes)}</td>
												<td className={CELL}>
													<CostCell state={workloadCosts.state} cost={workloadCosts.report?.costs[`${w.namespace}/${w.name}`]} window={workloadCosts.report?.window} />
												</td>
											</tr>
										))}
									</Table>
									{workloads.some((w) => w.inferred) ? <p className="text-xs text-stone-500 dark:text-stone-400">{m.KUBE_INFERRED_NOTE}</p> : null}
								</>
							) : (
								<Empty>{m.KUBE_WORKLOADS_EMPTY}</Empty>
							)
						) : null}

						{view === "pods" ? (
							pods.length ? (
								<Table head={[m.INFRA_COL_NAME, m.KUBE_COL_NAMESPACE, m.KUBE_COL_WORKLOAD, m.KUBE_COL_NODE, m.KUBE_COL_CPU_CORES, m.INFRA_COL_MEMORY_USED, m.INFRA_COL_LAST_SEEN]}>
									{pods.map((p) => (
										<tr key={p.uid}>
											<td className={NAME}>
												<button type="button" className={ROW_BUTTON} onClick={() => open({ kind: "pod", name: p.name, namespace: p.namespace })}>
													{p.name}
												</button>
												{!p.reporting ? <span className="ml-2 text-xs text-stone-400">{m.KUBE_NOT_REPORTING}</span> : null}
											</td>
											<td className={CELL}>{p.namespace}</td>
											<td className={CELL}>{p.workload ? `${p.workload.kind ? `${p.workload.kind} ` : ""}${p.workload.name}${p.workload.inferred ? ` ${m.KUBE_INFERRED}` : ""}` : "—"}</td>
											<td className={CELL}>
												{p.node ? (
													<button type="button" className={ROW_BUTTON} onClick={() => open({ kind: "node", name: p.node })}>
														{p.node}
													</button>
												) : (
													"—"
												)}
											</td>
											<td className={`${CELL} tabular-nums`}>{formatUnit("cores", p.cpuCores)}</td>
											<td className={`${CELL} tabular-nums`}>{formatUnit("bytes", p.memoryBytes)}</td>
											<td className={`${CELL} whitespace-nowrap`}>{p.lastSeen ? formatDateTime(p.lastSeen) : "—"}</td>
										</tr>
									))}
								</Table>
							) : (
								<Empty>{m.KUBE_NO_MATCH}</Empty>
							)
						) : null}
					</>
				) : null}
			</section>
			<EntityDetail pageRange={range} />
		</div>
	);
}
