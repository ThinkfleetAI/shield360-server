// SHIELD: infrastructure — types the Infrastructure view shares with the server. Safe in the browser.

import type { ResourceSource } from "@/lib/resources/identity";

export const INFRA_RANGES = ["1h", "6h", "24h", "7d"] as const;
export type InfraRange = (typeof INFRA_RANGES)[number];
export const isInfraRange = (value: unknown): value is InfraRange => typeof value === "string" && (INFRA_RANGES as readonly string[]).includes(value);

/** A host, container or process and its latest readings (shares are 0..1). */
export type InfraEntity = {
	name: string;
	services: string[];
	lastSeen: string | null;
	cpu?: number | null;
	memory?: number | null;
	disk?: number | null;
	memoryBytes?: number | null;
	eventLoopSeconds?: number | null;
	receiveBps?: number | null;
	transmitBps?: number | null;
	// SHIELD: resource merging — the same machine under other names, which sources reported it, and a name two machines share.
	aliases?: string[];
	sources?: ResourceSource[];
	sharedName?: boolean;
};

export type InfraOverview = {
	range: InfraRange;
	hosts: InfraEntity[];
	containers: InfraEntity[];
	processes: InfraEntity[];
	top: { cpu: { name: string; value: number }[]; memory: { name: string; value: number }[]; containerMemory: { name: string; value: number }[] };
	services: string[];
};

export type InfraSeries = {
	metric: string;
	range: InfraRange;
	bucketSec: number;
	entities: string[];
	points: { at: number; entity: string; value: number | null }[];
	/** The app's requests on the same axis, when asked for (one service, or a day at most). */
	app: { at: number; requests: number; errorRate: number; p95Ms: number | null }[] | null;
};

// SHIELD: infrastructure — Kubernetes nodes, namespaces, workloads and pods,
// and the detail of one host, node or pod.

export type WorkloadKind = "Deployment" | "StatefulSet" | "DaemonSet" | "Job" | "CronJob";

/** A pod and its latest readings. CPU in cores, memory in bytes. */
export type KubePod = {
	uid: string;
	name: string;
	namespace: string;
	node: string;
	cluster: string;
	/** The workload, from the telemetry's own k8s.*.name attributes; `inferred` when only the pod name suggests it. */
	workload: { kind: WorkloadKind | null; name: string; inferred: boolean } | null;
	cpuCores: number | null;
	memoryBytes: number | null;
	lastSeen: string | null;
	/** It reported in the last five minutes of the range. */
	reporting: boolean;
};

export type KubeNode = {
	name: string;
	cluster: string;
	cpuCores: number | null;
	/** Working set over working set plus available (0..1). */
	memory: number | null;
	memoryBytes: number | null;
	/** Filesystem used over capacity (0..1). */
	disk: number | null;
	pods: number;
	lastSeen: string | null;
	reporting: boolean;
};

export type KubeNamespace = { name: string; pods: number; workloads: number; cpuCores: number; memoryBytes: number };

export type KubeWorkload = { namespace: string; kind: WorkloadKind | null; name: string; inferred: boolean; pods: number; cpuCores: number; memoryBytes: number };

export type KubeOverview = {
	range: InfraRange;
	clusters: string[];
	nodes: KubeNode[];
	namespaces: KubeNamespace[];
	workloads: KubeWorkload[];
	pods: KubePod[];
	/** More pods reported than the list holds. */
	truncated: boolean;
};

export const DETAIL_KINDS = ["host", "node", "pod"] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];
export const isDetailKind = (value: unknown): value is DetailKind => typeof value === "string" && (DETAIL_KINDS as readonly string[]).includes(value);

export const DETAIL_TABS = ["metrics", "logs", "traces", "events", "pods"] as const;
export type DetailTab = (typeof DETAIL_TABS)[number];
export const isDetailTab = (value: unknown): value is DetailTab => typeof value === "string" && (DETAIL_TABS as readonly string[]).includes(value);

/** SHIELD: the tabs a target has: a pod has no pods of its own. */
export const tabsFor = (kind: DetailKind): readonly DetailTab[] => (kind === "pod" ? DETAIL_TABS.filter((t) => t !== "pods") : DETAIL_TABS);

/** The thing a detail is about: a host or node by name, a pod by namespace and name. */
export type DetailTarget = { kind: DetailKind; name: string; namespace?: string | null };

export type DetailChart = {
	key: string;
	unit: "share" | "bytes" | "bytesPerSecond" | "cores" | "load";
	series: string[];
	points: { at: number; series: string; value: number | null }[];
};

export type DetailLog = { at: string | null; severity: string; service: string; body: string; traceId: string };
export type DetailSpan = { at: string | null; traceId: string; spanId: string; service: string; name: string; durationMs: number; error: boolean };
export type DetailEvent = { at: string | null; type: string; reason: string; object: string; message: string; count: number | null };
/** SHIELD: a pod running on a host or node, with its latest CPU and memory. */
export type DetailPod = { name: string; namespace: string; cpuCores: number | null; memoryBytes: number | null; reporting: boolean };

export type InfraDetail = {
	target: DetailTarget;
	tab: DetailTab;
	range: InfraRange;
	/** The window actually read (logs, traces and events read a day at most). */
	since: string;
	until: string;
	bucketSec: number;
	charts?: DetailChart[];
	logs?: DetailLog[];
	spans?: DetailSpan[];
	events?: DetailEvent[];
	pods?: DetailPod[];
	/** SHIELD: services matched by workload name (apps that send no host or pod); every replica's records show. */
	matchedServices?: string[];
	/** A part that could not be read; the others still show. */
	partial?: string[];
};
