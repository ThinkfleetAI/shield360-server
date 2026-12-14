// SHIELD: compute cost — types, rates and pure helpers that Costs → Compute,
// its route and its tests share. Nothing here reaches a database, the network
// or a secret, so it is safe in the browser.
//
// What a Kubernetes app costs to run, split the way OpenCost and Kubecost
// split it (the method, not their code): a pod is charged for the larger of
// what it reserved (requests) and what it used, CPU and memory each, at the
// cluster's rate per core-hour and per GiB-hour. Capacity no pod reserved or
// used is the cluster's Idle line, never spread over the apps silently.
//
// The rate is the cloud's bill when a bill project matches the cluster
// (basis "billed": the cluster's billed compute per hour over its capacity),
// and otherwise public on-demand averages (basis "list"). Every figure is an
// estimate of a share and says which basis it stands on.

/** Public on-demand averages per core-hour and per GiB-hour (OpenCost's defaults, AWS us-east-1). */
export const LIST_RATES = { cpuCoreHour: 0.031611, memGiBHour: 0.004237 } as const;

/** The key a cluster no reading named is grouped under; the page shows its own words for it. */
export const UNNAMED_CLUSTER = "(unnamed)";
/** The rate key for machines outside Kubernetes (the host collector's hosts). */
export const SERVERS_KEY = "(servers)";

/** A rate a person may set: above zero, at most this per core-hour or GiB-hour. */
export const MAX_RATE = 100;
/** Longest cluster name or bill project accepted. */
export const MAX_RATE_NAME = 256;

export const GIB = 1024 ** 3;
/** Hours in an average month, for the monthly projection. */
export const HOURS_PER_MONTH = 730;

/** The longest window the compute read covers; a longer one is clamped to its last seven days. */
export const MAX_COMPUTE_WINDOW_MS = 7 * 86_400_000;

/** Headroom over measured use before a smaller request is suggested. */
export const CPU_HEADROOM = 1.2;
export const MEMORY_HEADROOM = 1.15;
/** Smallest request ever suggested. */
export const MIN_CPU_REQUEST = 0.01;
export const MIN_MEMORY_REQUEST = 32 * 1024 * 1024;
/** A request this many times the suggestion, saving at least MIN_SAVING a month, is "over-requested". */
export const OVER_FACTOR = 1.5;
export const MIN_MONTHLY_SAVING = 1;
/** Peak memory this many times the typical (median) is "spiky": something periodic sets the pod's size. */
export const SPIKY_FACTOR = 3;
/** Pods one peak lookup reads, and the highest minutes it takes from each. */
export const MAX_PEAK_PODS = 20;
export const PEAKS_PER_POD = 3;

/** Where a rate came from: set by the project, the cloud bill, or list price. */
export type ComputeBasis = "set" | "billed" | "list";
/** Where an app's name came from: the pod's own traces, its workload, or its pod name. */
export type AppSource = "traces" | "workload" | "pod";
export type SizingFlag = "over" | "under" | "spiky";

export type Rates = { cpuCoreHour: number; memGiBHour: number };

/** What a project set for one cluster (or SERVERS_KEY). */
export type RateOverride = { cluster: string; cpuCoreHour: number | null; memGiBHour: number | null; billProject: string | null };

export type ClusterCost = {
	cluster: string;
	basis: ComputeBasis;
	rates: Rates;
	/** The bill project matched to the cluster, when the basis is billed. */
	billProject: string | null;
	/** Nodes' allocatable CPU and memory reached Shield360 (k8s_cluster receiver). */
	capacityKnown: boolean;
	/** Pods' requests reached Shield360 (k8s_cluster receiver). */
	requestsKnown: boolean;
	/** What the cluster's capacity cost in the window; null without capacity. */
	capacity: number | null;
	/** What its pods were charged. */
	allocated: number;
	/** capacity − allocated, never below zero; null without capacity. */
	idle: number | null;
	/** The cluster's own share of the bill that is not node compute (control plane, volumes, load balancers): shared by its apps. */
	overhead: number;
	nodes: number;
	pods: number;
};

export type AppComputeCost = {
	app: string;
	source: AppSource;
	clusters: string[];
	namespaces: string[];
	pods: number;
	/** compute + services + servers. */
	cost: number;
	/** Pod CPU and memory. */
	cpuCost: number;
	memoryCost: number;
	/** Managed services whose bill project names the app (databases, storage, queues). */
	servicesCost: number;
	/** Machines outside Kubernetes the app runs on: billed by project, or the host collector's at the servers rate. */
	serversCost: number;
	/** cost projected to a month at the window's pace. */
	monthly: number;
	/** What the app's pods used as a share of what they were charged for (0..1); null when no pod was charged. */
	efficiency: number | null;
	/** The bill's managed services for the app, largest first. */
	services: { service: string; amount: number }[];
};

/** A machine outside Kubernetes, or a bill project's machines, and who it was charged to. */
export type ServerCost = {
	name: string;
	/** "bill": the bill's machines for a project named after an app; "host": a host the host collector reports. */
	kind: "bill" | "host";
	basis: ComputeBasis;
	apps: string[];
	cost: number;
	/** Host only. */
	cores: number | null;
	memoryBytes: number | null;
	/** Host only: its app also has billed machines, so it is shown but not charged again. */
	inBill: boolean;
};

/** A bill project no app or cluster is named after. */
export type UnassignedCost = { project: string; amount: number; services: { service: string; amount: number }[] };

export type SizingRow = {
	/** namespace/workload. */
	key: string;
	workload: string;
	namespace: string;
	cluster: string;
	app: string;
	pods: number;
	/** The workload's pod names, at most MAX_PEAK_PODS: what "What runs at the peak" looks at. */
	podNames: string[];
	/** Per pod, cores. */
	cpuRequest: number | null;
	cpuP95: number | null;
	cpuSuggested: number | null;
	/** Per pod, bytes. */
	memoryRequest: number | null;
	memoryTypical: number | null;
	memoryPeak: number | null;
	memorySuggested: number | null;
	/** What the suggested requests would save a month; 0 when they would not. */
	monthlySaving: number;
	flags: SizingFlag[];
};

/** SHIELD: cost behind everything — one workload's pods and what they were charged in the window. */
export type WorkloadCost = {
	/** cluster/namespace/workload, as SizingRow keys it. */
	key: string;
	cluster: string;
	namespace: string;
	workload: string;
	app: string;
	pods: number;
	cost: number;
	basis: ComputeBasis;
};

/** An app's cost on one route: the route's share of the app's server time. */
export type RouteCost = {
	app: string;
	route: string;
	requests: number;
	/** Share of the app's server time (0..1). */
	share: number;
	cost: number;
	monthly: number;
	/** cost per thousand requests; null with none. */
	perThousand: number | null;
};

/** What a customer's requests cost to serve, over every app. */
export type CustomerComputeCost = {
	/** The tenant id as stored; "" is the untagged requests. */
	customer: string;
	/** The customer's name from a billing connector, when one matched. */
	name: string | null;
	requests: number;
	cost: number;
	monthly: number;
	apps: { app: string; cost: number }[];
};

export type RequestSplitReport = {
	routes: RouteCost[];
	customers: CustomerComputeCost[];
	/** The untagged requests' share, kept apart from the customers. */
	untagged: CustomerComputeCost | null;
	/** Apps with a cost but no request in their traces: their cost is not split. */
	unsplitApps: string[];
};

export type ComputeCostReport = {
	window: { start: string; end: string };
	/** Hours the window covers, after clamping. */
	hours: number;
	currency: "USD";
	clusters: ClusterCost[];
	apps: AppComputeCost[];
	sizing: SizingRow[];
	/** SHIELD: cost behind everything — every workload's cost, largest first; absent from reports made before it. */
	workloads?: WorkloadCost[];
	servers: ServerCost[];
	/** Largest first; not in the totals, since it may be spend that has nothing to do with these apps. */
	unassigned: UnassignedCost[];
	totals: { cost: number; idle: number; overhead: number; unassigned: number; monthly: number; monthlySaving: number };
	/** Each app's cost split by its requests' server time; absent before the traces were read. */
	requests?: RequestSplitReport;
	/** No pod metrics reached this project in the window. */
	empty: boolean;
	/** More pods reported than one read returns; the rest are left out. */
	truncated: boolean;
};

const round2 = (v: number) => Math.round(v * 100) / 100;
export const money = round2;

/** Monthly figure at the pace of `hours`. */
export function monthlyOf(amount: number, hours: number): number {
	return hours > 0 ? round2((amount * HOURS_PER_MONTH) / hours) : 0;
}

/** A rate from a request: a finite number above zero and at most MAX_RATE, or null to clear it; undefined when it is neither. */
export function rateOf(value: unknown): number | null | undefined {
	if (value === null || value === "") return null;
	const n = typeof value === "string" ? Number(value) : value;
	if (typeof n !== "number" || !Number.isFinite(n) || n <= 0 || n > MAX_RATE) return undefined;
	return n;
}

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;

/** A cluster name or bill project from a request: trimmed, 1–256 characters, no control characters. */
export function rateNameOf(value: unknown): string | null {
	if (typeof value !== "string") return null;
	const v = value.trim();
	if (!v || v.length > MAX_RATE_NAME || CONTROL.test(v)) return null;
	return v;
}

/**
 * One rate change from a request body, or the name of the first field that is
 * wrong. Both rates are set together or cleared together.
 */
export function parseRateOverride(body: unknown): { ok: true; value: RateOverride } | { ok: false; field: string } {
	if (!body || typeof body !== "object" || Array.isArray(body)) return { ok: false, field: "body" };
	const b = body as Record<string, unknown>;
	const cluster = rateNameOf(b.cluster);
	if (!cluster) return { ok: false, field: "cluster" };
	const cpu = rateOf(b.cpuCoreHour ?? null);
	if (cpu === undefined) return { ok: false, field: "cpuCoreHour" };
	const mem = rateOf(b.memGiBHour ?? null);
	if (mem === undefined) return { ok: false, field: "memGiBHour" };
	if ((cpu === null) !== (mem === null)) return { ok: false, field: cpu === null ? "cpuCoreHour" : "memGiBHour" };
	const rawProject = b.billProject ?? null;
	const billProject = rawProject === null || rawProject === "" ? null : rateNameOf(rawProject);
	if (rawProject !== null && rawProject !== "" && !billProject) return { ok: false, field: "billProject" };
	if (cluster === SERVERS_KEY && billProject) return { ok: false, field: "billProject" };
	return { ok: true, value: { cluster, cpuCoreHour: cpu, memGiBHour: mem, billProject } };
}
