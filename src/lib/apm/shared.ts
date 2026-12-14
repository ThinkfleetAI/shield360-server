// SHIELD: APM — types the Services views share with the server. Safe in the browser.

export const APM_RANGES = ["15m", "1h", "6h", "24h", "7d"] as const;
export type ApmRange = (typeof APM_RANGES)[number];
export const isApmRange = (value: unknown): value is ApmRange => typeof value === "string" && (APM_RANGES as readonly string[]).includes(value);

/** The ranges the list offers: a day at most, since it reads every service. */
export const LIST_RANGES: readonly ApmRange[] = ["15m", "1h", "6h", "24h"];

export const RANGE_MS: Record<ApmRange, number> = { "15m": 900_000, "1h": 3_600_000, "6h": 21_600_000, "24h": 86_400_000, "7d": 604_800_000 };
export const RANGE_BUCKET_SEC: Record<ApmRange, number> = { "15m": 30, "1h": 60, "6h": 300, "24h": 900, "7d": 3_600 };

export type Latency = { p50: number | null; p95: number | null; p99: number | null };

export type ServiceRow = Latency & {
	service: string;
	environment: string;
	/** The app page's key (agents/<key>). */
	agentKey: string;
	requests: number;
	perSecond: number;
	errorRate: number;
	apdex: number | null;
	lastSeen: number | null;
	/** SHIELD: where the requests came from: an SDK, eBPF (OBI, no SDK), or both. */
	telemetrySource?: "sdk" | "ebpf" | "both";
	/** eBPF services: the runtime OBI saw, for the SDK setup link. */
	runtime?: string;
};

/** A service's telemetry source from its eBPF share of requests. */
export function telemetrySourceOf(requests: number, ebpfRequests: number): "sdk" | "ebpf" | "both" {
	if (ebpfRequests <= 0) return "sdk";
	return ebpfRequests >= requests ? "ebpf" : "both";
}

export type ServicesOverview = { range: ApmRange; services: ServiceRow[] };

export type SeriesPoint = Latency & { at: number; requests: number; errorRate: number };

export type OperationRow = Latency & { operation: string; requests: number; perSecond: number; errorRate: number; timeShare: number; apdex: number | null };

export type DependencyRow = Latency & { target: string; operation: string; calls: number; errorRate: number; timeShare: number };

export type ServiceDetail = {
	service: string;
	range: ApmRange;
	bucketSec: number;
	series: SeriesPoint[];
	operations: OperationRow[];
	databases: DependencyRow[];
	externals: DependencyRow[];
	// SHIELD: APM — errors grouped, the latency spread and deploy markers.
	errors: ErrorGroup[];
	histogram: HistogramBucket[];
	deploys: Deploy[];
	/** Parts that did not answer (the rest still shows). */
	partial: string[];
};

/** Error spans with the same operation, exception type and message. */
export type ErrorGroup = { operation: string; type: string; message: string; count: number; lastSeen: number | null; traceId: string; spanId: string };
/** Requests whose latency falls in [fromMs, toMs). */
export type HistogramBucket = { fromMs: number; toMs: number; requests: number; errors: number };
/** A version first seen inside the window. */
export type Deploy = { version: string; at: number; revision: string };

/** Apdex from its counts, or null with no requests. */
export function apdexOf(satisfied: number, tolerating: number, total: number): number | null {
	return total > 0 ? (satisfied + tolerating / 2) / total : null;
}

// SHIELD: APM — the service map.
export const MAP_RANGES: readonly ApmRange[] = ["15m", "1h", "6h"];

// SHIELD: problems — AI providers and MCP servers are nodes of their own.
export type MapNodeKind = "service" | "database" | "external" | "ai" | "mcp";
export const MAP_NODE_KINDS: readonly MapNodeKind[] = ["service", "database", "external", "ai", "mcp"];

export type MapNode = {
	id: string;
	kind: MapNodeKind;
	label: string;
	/** Services only: the app page's key. */
	agentKey?: string;
	perSecond: number | null;
	errorRate: number | null;
	p95: number | null;
	/** SHIELD: problems — requests in the window (services: their own; dependencies: the calls they received). */
	requests?: number;
	/** SHIELD: service map from the host — where the node came from: traces, the controller's connections (ebpf), or both. */
	sources?: MapSource[];
	/** Services seen by a controller: the language runtime it guessed. */
	runtime?: string;
	/** Services seen by a controller: "sdk" when it already sends telemetry, "none" when it does not. */
	telemetry?: "sdk" | "none";
	/** External nodes: an internet destination, labelled by its port only. */
	public?: boolean;
};

export type MapSource = "traces" | "ebpf";

export type MapEdge = {
	source: string;
	target: string;
	/** SHIELD: problems — calls in the window. */
	requests?: number;
	perSecond: number;
	errorRate: number;
	p95: number | null;
	sources?: MapSource[];
	/** eBPF edges: the most connections open at once in the window. */
	connections?: number;
	/** eBPF edges: the protocol guessed from the port or the server. */
	protocol?: string;
};

export type ServiceMap = { range: ApmRange; nodes: MapNode[]; edges: MapEdge[] };

export const nodeId = (kind: MapNodeKind, name: string) => `${kind}:${name}`;

/** A host as named in a span ("orders:8080", "orders.shop.svc.cluster.local") matched to a service name. */
export function hostMatchesService(host: string, services: ReadonlySet<string>): boolean {
	const bare = host.toLowerCase().split(":")[0];
	return services.has(bare) || services.has(bare.split(".")[0]);
}

export type Placed = { id: string; x: number; y: number; layer: number };

/**
 * A layered layout: callers left of what they call. Each service's layer is
 * its longest call path from a service nothing calls (cycles are cut where
 * found); databases and other hosts take the last layer. Within a layer, by
 * name.
 */
export function layoutMap(nodes: MapNode[], edges: MapEdge[], colWidth = 240, rowHeight = 88): Placed[] {
	const kinds = new Map(nodes.map((n) => [n.id, n.kind]));
	const out = new Map<string, string[]>();
	const indeg = new Map<string, number>();
	for (const n of nodes) if (n.kind === "service") indeg.set(n.id, 0);
	for (const e of edges) {
		if (kinds.get(e.source) !== "service" || kinds.get(e.target) !== "service" || e.source === e.target) continue;
		(out.get(e.source) || out.set(e.source, []).get(e.source)!).push(e.target);
		indeg.set(e.target, (indeg.get(e.target) || 0) + 1);
	}
	const layer = new Map<string, number>();
	// Longest path from the roots; a node first reached on a cycle keeps the layer it got.
	const roots = [...indeg.keys()].filter((id) => !indeg.get(id));
	const queue = (roots.length ? roots : [...indeg.keys()].slice(0, 1)).map((id) => ({ id, depth: 0, path: new Set([id]) }));
	for (const r of queue) layer.set(r.id, 0);
	while (queue.length) {
		const { id, depth, path } = queue.shift()!;
		for (const next of out.get(id) || []) {
			if (path.has(next)) continue;
			if ((layer.get(next) ?? -1) < depth + 1 && depth + 1 < nodes.length) {
				layer.set(next, depth + 1);
				queue.push({ id: next, depth: depth + 1, path: new Set([...path, next]) });
			}
		}
	}
	for (const id of indeg.keys()) if (!layer.has(id)) layer.set(id, 0);
	const last = Math.max(0, ...[...layer.values()]) + 1;
	for (const n of nodes) if (n.kind !== "service") layer.set(n.id, last);
	const byLayer = new Map<number, MapNode[]>();
	for (const n of nodes) (byLayer.get(layer.get(n.id)!) || byLayer.set(layer.get(n.id)!, []).get(layer.get(n.id)!)!).push(n);
	const placed: Placed[] = [];
	for (const [l, list] of byLayer) {
		list.sort((a, b) => a.label.localeCompare(b.label));
		list.forEach((n, i) => placed.push({ id: n.id, layer: l, x: l * colWidth, y: i * rowHeight }));
	}
	return placed;
}
