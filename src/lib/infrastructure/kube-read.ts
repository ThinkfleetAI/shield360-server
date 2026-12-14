import { isMissingTable } from "@/lib/platform/clickhouse/errors";
import { RANGES, QUERY_SECONDS, num, read, timeOf, windowOf } from "@/lib/infrastructure/read";
import { buildSeriesQuery, type Window } from "@/lib/infrastructure/sql";
import {
	HOST_LOAD_METRICS,
	HOST_NETWORK_METRIC,
	MAX_PODS,
	NODE_METRICS,
	POD_METRICS,
	DETAIL_WINDOW_MS,
	buildDetailEventsQuery,
	buildDetailLogsQuery,
	buildDetailSpansQuery,
	buildGaugeSeriesQuery,
	buildNetworkSeriesQuery,
	buildNodePodsQuery,
	buildNodesQuery,
	buildPodsQuery,
	buildWorkloadLookupQuery,
	clamp,
	type Query,
} from "@/lib/infrastructure/kube-sql";
import type {
	DetailChart,
	DetailPod,
	DetailTab,
	DetailTarget,
	InfraDetail,
	InfraRange,
	KubeNamespace,
	KubeNode,
	KubeOverview,
	KubePod,
	KubeWorkload,
	WorkloadKind,
} from "@/lib/infrastructure/shared";

// SHIELD: infrastructure — reads for the Kubernetes tab and the host, node
// and pod details, from the project's own ClickHouse (the config the caller
// is in). A database no metric or log has reached yet reads as empty.

type Row = Record<string, unknown>;
type Workload = NonNullable<KubePod["workload"]>;

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const bool = (v: unknown) => v === true || v === 1 || v === "1" || v === "true";

/** The workload a row's k8s.*.name attributes name, most specific owner first. */
export function workloadOf(row: Row): Workload | null {
	const pairs: [WorkloadKind, string][] = [
		["Deployment", str(row.deployment)],
		["StatefulSet", str(row.statefulset)],
		["DaemonSet", str(row.daemonset)],
		["CronJob", str(row.cronjob)],
		["Job", str(row.job)],
	];
	const hit = pairs.find(([, name]) => name);
	return hit ? { kind: hit[0], name: hit[1], inferred: false } : null;
}

/**
 * The workload a pod's generated name suggests, when nothing named it:
 * Kubernetes names a Deployment's pods <name>-<template hash>-<5>, a CronJob's
 * <name>-<schedule time>-<5>, a StatefulSet's <name>-<ordinal>, and a
 * DaemonSet's or Job's <name>-<5> (which of the two it cannot tell).
 */
export function inferWorkload(pod: string): Workload | null {
	let m = /^(.+)-\d{8,}-[a-z0-9]{5}$/.exec(pod);
	if (m) return { kind: "CronJob", name: m[1], inferred: true };
	m = /^(.+)-[a-z0-9]{6,10}-[a-z0-9]{5}$/.exec(pod);
	if (m) return { kind: "Deployment", name: m[1], inferred: true };
	m = /^(.+)-\d{1,5}$/.exec(pod);
	if (m) return { kind: "StatefulSet", name: m[1], inferred: true };
	m = /^(.+)-[a-z0-9]{5}$/.exec(pod);
	if (m) return { kind: null, name: m[1], inferred: true };
	return null;
}

function toPod(r: Row): KubePod {
	return {
		uid: str(r.uid),
		name: str(r.pod),
		namespace: str(r.namespace),
		node: str(r.node),
		cluster: str(r.cluster),
		workload: workloadOf(r),
		cpuCores: num(r.cpuCores),
		memoryBytes: num(r.memoryBytes),
		lastSeen: timeOf(r.lastSeen),
		reporting: bool(r.reporting),
	};
}

function toNode(r: Row): KubeNode {
	const ws = num(r.memoryBytes);
	const available = num(r.memoryAvailable);
	const disk = num(r.diskBytes);
	const capacity = num(r.diskCapacity);
	return {
		name: str(r.node),
		cluster: str(r.cluster),
		cpuCores: num(r.cpuCores),
		memoryBytes: ws,
		memory: ws !== null && available !== null && ws + available > 0 ? ws / (ws + available) : null,
		disk: disk !== null && capacity ? disk / capacity : null,
		pods: 0,
		lastSeen: timeOf(r.lastSeen),
		reporting: bool(r.reporting),
	};
}

/** Namespaces and workloads, summed over their pods (the ones still reporting count toward CPU and memory). */
export function rollUp(pods: KubePod[]): { namespaces: KubeNamespace[]; workloads: KubeWorkload[] } {
	const namespaces = new Map<string, KubeNamespace & { names: Set<string> }>();
	const workloads = new Map<string, KubeWorkload>();
	for (const pod of pods) {
		const ns = namespaces.get(pod.namespace) || { name: pod.namespace, pods: 0, workloads: 0, cpuCores: 0, memoryBytes: 0, names: new Set<string>() };
		ns.pods += 1;
		if (pod.reporting) {
			ns.cpuCores += pod.cpuCores || 0;
			ns.memoryBytes += pod.memoryBytes || 0;
		}
		if (pod.workload) {
			const key = `${pod.namespace}\u0000${pod.workload.kind || ""}\u0000${pod.workload.name}`;
			ns.names.add(key);
			const w = workloads.get(key) || { namespace: pod.namespace, kind: pod.workload.kind, name: pod.workload.name, inferred: pod.workload.inferred, pods: 0, cpuCores: 0, memoryBytes: 0 };
			w.pods += 1;
			w.inferred = w.inferred && pod.workload.inferred;
			if (pod.reporting) {
				w.cpuCores += pod.cpuCores || 0;
				w.memoryBytes += pod.memoryBytes || 0;
			}
			workloads.set(key, w);
		}
		namespaces.set(pod.namespace, ns);
	}
	return {
		namespaces: Array.from(namespaces.values())
			.map(({ names, ...ns }) => ({ ...ns, workloads: names.size }))
			.sort((a, b) => b.memoryBytes - a.memoryBytes || a.name.localeCompare(b.name)),
		workloads: Array.from(workloads.values()).sort((a, b) => b.memoryBytes - a.memoryBytes || a.name.localeCompare(b.name)),
	};
}

/** Nodes, namespaces, workloads and pods that reported in the range. */
export async function kubeOverview(tenantId: string, range: InfraRange, now = new Date()): Promise<KubeOverview> {
	const w = windowOf(range, now);
	const [podRows, nodeRows] = await Promise.all([read(tenantId, buildPodsQuery(w)), read(tenantId, buildNodesQuery(w))]);
	const truncated = podRows.length > MAX_PODS;
	const pods = podRows.slice(0, MAX_PODS).map(toPod);

	// Pods whose metrics name no workload: look in their container logs, then at the name.
	const unnamed = pods.filter((p) => !p.workload);
	if (unnamed.length) {
		const found = new Map<string, Workload>();
		try {
			for (const r of await read(tenantId, buildWorkloadLookupQuery(w, Array.from(new Set(unnamed.map((p) => p.name)))))) {
				const wl = workloadOf(r);
				if (wl) found.set(`${str(r.namespace)}/${str(r.pod)}`, wl);
			}
		} catch {
			// The lookup is a refinement; the names still suggest a workload.
		}
		for (const pod of unnamed) pod.workload = found.get(`${pod.namespace}/${pod.name}`) || inferWorkload(pod.name);
	}

	const nodes = nodeRows.map(toNode);
	const byNode = new Map<string, number>();
	for (const pod of pods) if (pod.node && pod.reporting) byNode.set(pod.node, (byNode.get(pod.node) || 0) + 1);
	for (const node of nodes) node.pods = byNode.get(node.name) || 0;
	// A node that only its pods name (node metrics not sent) still lists.
	for (const [name, count] of Array.from(byNode.entries())) {
		if (!nodes.some((n) => n.name === name)) nodes.push({ name, cluster: pods.find((p) => p.node === name)?.cluster || "", cpuCores: null, memory: null, memoryBytes: null, disk: null, pods: count, lastSeen: null, reporting: true });
	}

	const { namespaces, workloads } = rollUp(pods);
	const clusters = Array.from(new Set([...nodes.map((n) => n.cluster), ...pods.map((p) => p.cluster)].filter(Boolean))).sort();
	return { range, clusters, nodes, namespaces, workloads, pods, truncated };
}

// ── One host, node or pod ────────────────────────────────────────────────

type ChartSpec = { key: string; unit: DetailChart["unit"]; query: Query; labels?: Record<string, string> };

function chartSpecs(t: DetailTarget, w: Window, bucketSec: number): ChartSpec[] {
	const target = { kind: t.kind, name: t.name, namespace: t.namespace };
	if (t.kind === "pod") {
		return [
			{ key: "cpu", unit: "cores", query: buildGaugeSeriesQuery(target, [POD_METRICS.cpu], w, bucketSec), labels: { [POD_METRICS.cpu]: "cpu" } },
			{ key: "memory", unit: "bytes", query: buildGaugeSeriesQuery(target, [POD_METRICS.memory], w, bucketSec), labels: { [POD_METRICS.memory]: "memory" } },
			{ key: "network", unit: "bytesPerSecond", query: buildNetworkSeriesQuery(target, POD_METRICS.network, w, bucketSec) },
		];
	}
	if (t.kind === "node") {
		return [
			{ key: "cpu", unit: "cores", query: buildGaugeSeriesQuery(target, [NODE_METRICS.cpu], w, bucketSec), labels: { [NODE_METRICS.cpu]: "cpu" } },
			{ key: "memory", unit: "bytes", query: buildGaugeSeriesQuery(target, [NODE_METRICS.memory], w, bucketSec), labels: { [NODE_METRICS.memory]: "memory" } },
			{ key: "network", unit: "bytesPerSecond", query: buildNetworkSeriesQuery(target, NODE_METRICS.network, w, bucketSec) },
		];
	}
	// A host: the Infrastructure list's own CPU, memory and disk readings, then load and network.
	const entity = (metric: "cpu" | "memory" | "disk") => {
		const q = buildSeriesQuery(metric, w, bucketSec, [t.name]);
		return { key: metric, unit: "share" as const, query: q, labels: { [t.name]: metric } };
	};
	return [
		entity("cpu"),
		entity("memory"),
		entity("disk"),
		{ key: "load", unit: "load", query: buildGaugeSeriesQuery(target, HOST_LOAD_METRICS, w, bucketSec), labels: { "system.cpu.load_average.1m": "1m", "system.cpu.load_average.5m": "5m", "system.cpu.load_average.15m": "15m" } },
		{ key: "network", unit: "bytesPerSecond", query: buildNetworkSeriesQuery(target, HOST_NETWORK_METRIC, w, bucketSec) },
	];
}

const SPAN_SECONDS = QUERY_SECONDS;

/**
 * SHIELD: the pods that ran on a host or node in the window. A host is the
 * node of the same name when it is one (EKS names both by instance id).
 */
async function podsOn(tenantId: string, t: DetailTarget, w: Window): Promise<DetailPod[]> {
	if (t.kind === "pod") return [];
	const rows = await read(tenantId, buildNodePodsQuery(t.name, w));
	return rows.map((r) => ({ name: str(r.name), namespace: str(r.namespace), cpuCores: num(r.cpuCores), memoryBytes: num(r.memoryBytes), reporting: bool(r.reporting) }));
}

/** SHIELD: the workload names of these pods, for apps that send nothing but their service name. */
export function workloadServices(pods: string[]): string[] {
	return Array.from(new Set(pods.map((pod) => inferWorkload(pod)?.name).filter((n): n is string => Boolean(n)))).sort();
}

async function readSpans(tenantId: string, t: DetailTarget, w: Window, pods: string[] = [], services: string[] = []): Promise<Row[]> {
	const { traceReadScope, queryScopedTracesSql } = await import("@/lib/platform/traces/clickhouse-read");
	const scope = await traceReadScope(tenantId);
	const q = buildDetailSpansQuery(scope.table, { kind: t.kind, name: t.name, namespace: t.namespace }, w, pods, services);
	const { err, data } = await queryScopedTracesSql(q.sql, scope, tenantId, { query_params: q.params, clickhouse_settings: { max_execution_time: SPAN_SECONDS } });
	if (err && isMissingTable(err)) return [];
	if (err) throw new Error(typeof err === "string" ? err.slice(0, 200) : "Traces could not be read.");
	return Array.isArray(data) ? (data as Row[]) : [];
}

/** One tab of a host's, node's or pod's detail over the range (logs, traces and events read a day at most). */
export async function infraDetail(tenantId: string, target: DetailTarget, tab: DetailTab, range: InfraRange, now = new Date()): Promise<InfraDetail> {
	const full = windowOf(range, now);
	const w = tab === "metrics" ? full : clamp(full, DETAIL_WINDOW_MS);
	const bucketSec = RANGES[range].bucketSec;
	const base: InfraDetail = { target, tab, range, since: w.since.toISOString(), until: w.until.toISOString(), bucketSec };
	const t = { kind: target.kind, name: target.name, namespace: target.namespace };

	if (tab === "metrics") {
		const specs = chartSpecs(target, w, bucketSec);
		const partial: string[] = [];
		const charts = await Promise.all(
			specs.map(async (spec): Promise<DetailChart> => {
				let rows: Row[] = [];
				try {
					rows = await read(tenantId, spec.query);
				} catch {
					partial.push(spec.key);
				}
				const points = rows.map((r) => {
					const raw = str(r.series ?? r.entity);
					return { at: Number(r.at), series: spec.labels?.[raw] || raw, value: num(r.value) };
				});
				return { key: spec.key, unit: spec.unit, series: Array.from(new Set(points.map((p) => p.series))), points };
			})
		);
		return { ...base, charts, ...(partial.length ? { partial } : {}) };
	}
	if (tab === "pods") return { ...base, pods: await podsOn(tenantId, target, w) };
	// SHIELD: a host's or node's logs and requests include its pods' own.
	const podNames = tab === "logs" || tab === "traces" ? (await podsOn(tenantId, target, w).catch(() => [])).map((p) => p.name) : [];
	const services = tab === "logs" || tab === "traces" ? workloadServices(target.kind === "pod" ? [target.name] : podNames) : [];
	const matched = services.length ? { matchedServices: services } : {};
	if (tab === "logs") {
		const rows = await read(tenantId, buildDetailLogsQuery(t, w, podNames, services));
		return { ...base, ...matched, logs: rows.map((r) => ({ at: timeOf(r.at), severity: str(r.severity), service: str(r.service), body: str(r.body), traceId: str(r.traceId) })) };
	}
	if (tab === "traces") {
		const rows = await readSpans(tenantId, target, w, podNames, services);
		return {
			...base,
			...matched,
			spans: rows.map((r) => ({ at: timeOf(r.at), traceId: str(r.traceId), spanId: str(r.spanId), service: str(r.service), name: str(r.name), durationMs: num(r.durationMs) ?? 0, error: bool(r.error) })),
		};
	}
	const rows = await read(tenantId, buildDetailEventsQuery(t, w));
	return { ...base, events: rows.map((r) => ({ at: timeOf(r.at), type: str(r.type), reason: str(r.reason), object: str(r.object), message: str(r.message), count: num(r.count) })) };
}
