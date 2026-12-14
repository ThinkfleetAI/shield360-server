// SHIELD: migration — Datadog metric and tag names, and what each reads in
// Shield360.
//
// Three kinds of target:
//
//   otel    an OpenTelemetry metric the collector's receivers send under its
//           semantic-convention name (hostmetrics, kubeletstats, k8s_cluster),
//           with fixed attribute matchers (system.cpu.user is
//           system.cpu.utilization{state="user"}) and a scale (Datadog CPU is
//           a percentage, OpenTelemetry's a ratio);
//   apm     Datadog's trace.<operation>.<measure> metrics, which Shield360
//           reads from the spans themselves (spans_total, span_duration_*);
//   custom  any other name: a custom metric, kept as it is (DogStatsD names
//           sent through the collector keep their names and tags).
//
// Where OpenTelemetry measures something close to, but not exactly, what
// Datadog does, the entry is marked approximate and the item becomes "review".
// Pure.

export type OtelReceiver = "hostmetrics" | "kubeletstats" | "k8s_cluster" | "docker_stats" | "jvm";

export type OtelTarget = {
	kind: "otel";
	metric: string;
	matchers?: Readonly<Record<string, string>>;
	/** gauge: read as sampled; counter: a running total, read with rate(). */
	type: "gauge" | "counter";
	scale?: number;
	/** Several OTel series (states) make one Datadog value per host: summed per host first. */
	sumPerHost?: boolean;
	approximate?: boolean;
	receiver: OtelReceiver;
};

export type ApmMeasure = "hits" | "errors" | "duration" | "quantile" | "apdex";
export type ApmTarget = { kind: "apm"; operation: string; measure: ApmMeasure; quantile?: number; byStatus?: boolean };
export type CustomTarget = { kind: "custom"; metric: string };
export type MetricTarget = OtelTarget | ApmTarget | CustomTarget;

const cpu = (state: string): OtelTarget => ({ kind: "otel", metric: "system.cpu.utilization", matchers: { state }, type: "gauge", scale: 100, receiver: "hostmetrics" });
const mem = (state: string, approximate = false): OtelTarget => ({ kind: "otel", metric: "system.memory.usage", matchers: { state }, type: "gauge", receiver: "hostmetrics", approximate });
const net = (metric: string, direction: string, scale?: number): OtelTarget => ({ kind: "otel", metric, matchers: { direction }, type: "counter", receiver: "hostmetrics", ...(scale ? { scale } : {}) });

/** Datadog agent metrics with an OpenTelemetry equivalent. */
export const DATADOG_METRICS: Readonly<Record<string, OtelTarget>> = Object.freeze({
	"system.cpu.user": cpu("user"),
	"system.cpu.system": cpu("system"),
	"system.cpu.idle": cpu("idle"),
	"system.cpu.iowait": cpu("wait"),
	"system.cpu.stolen": cpu("steal"),
	"system.cpu.nice": cpu("nice"),
	"system.cpu.interrupt": cpu("interrupt"),
	"system.cpu.softirq": cpu("softirq"),
	"system.load.1": { kind: "otel", metric: "system.cpu.load_average.1m", type: "gauge", receiver: "hostmetrics" },
	"system.load.5": { kind: "otel", metric: "system.cpu.load_average.5m", type: "gauge", receiver: "hostmetrics" },
	"system.load.15": { kind: "otel", metric: "system.cpu.load_average.15m", type: "gauge", receiver: "hostmetrics" },
	"system.mem.used": mem("used"),
	"system.mem.free": mem("free"),
	"system.mem.cached": mem("cached"),
	"system.mem.buffered": mem("buffered"),
	"system.mem.usable": mem("free", true),
	"system.mem.total": { kind: "otel", metric: "system.memory.usage", type: "gauge", sumPerHost: true, receiver: "hostmetrics" },
	"system.mem.pct_usable": { kind: "otel", metric: "system.memory.utilization", matchers: { state: "free" }, type: "gauge", approximate: true, receiver: "hostmetrics" },
	"system.swap.used": { kind: "otel", metric: "system.paging.usage", matchers: { state: "used" }, type: "gauge", receiver: "hostmetrics" },
	"system.swap.free": { kind: "otel", metric: "system.paging.usage", matchers: { state: "free" }, type: "gauge", receiver: "hostmetrics" },
	"system.disk.in_use": { kind: "otel", metric: "system.filesystem.utilization", type: "gauge", receiver: "hostmetrics" },
	"system.disk.used": { kind: "otel", metric: "system.filesystem.usage", matchers: { state: "used" }, type: "gauge", receiver: "hostmetrics" },
	"system.disk.free": { kind: "otel", metric: "system.filesystem.usage", matchers: { state: "free" }, type: "gauge", receiver: "hostmetrics" },
	"system.disk.total": { kind: "otel", metric: "system.filesystem.usage", type: "gauge", sumPerHost: true, receiver: "hostmetrics" },
	"system.net.bytes_rcvd": net("system.network.io", "receive"),
	"system.net.bytes_sent": net("system.network.io", "transmit"),
	"system.net.packets_in.count": net("system.network.packets", "receive"),
	"system.net.packets_out.count": net("system.network.packets", "transmit"),
	"system.net.packets_in.error": net("system.network.errors", "receive"),
	"system.net.packets_out.error": net("system.network.errors", "transmit"),
	"system.io.r_s": net("system.disk.operations", "read"),
	"system.io.w_s": net("system.disk.operations", "write"),
	"system.io.rkb_s": net("system.disk.io", "read", 1 / 1024),
	"system.io.wkb_s": net("system.disk.io", "write", 1 / 1024),
	"system.processes.number": { kind: "otel", metric: "system.processes.count", type: "gauge", receiver: "hostmetrics" },
	"system.uptime": { kind: "otel", metric: "system.uptime", type: "gauge", receiver: "hostmetrics" },
	// Containers (the docker_stats receiver).
	"docker.cpu.usage": { kind: "otel", metric: "container.cpu.utilization", type: "gauge", approximate: true, receiver: "docker_stats" },
	"docker.mem.rss": { kind: "otel", metric: "container.memory.rss", type: "gauge", receiver: "docker_stats" },
	"docker.mem.limit": { kind: "otel", metric: "container.memory.usage.limit", type: "gauge", receiver: "docker_stats" },
	"container.cpu.usage": { kind: "otel", metric: "container.cpu.usage.total", type: "counter", scale: 1e9, approximate: true, receiver: "docker_stats" },
	"container.memory.usage": { kind: "otel", metric: "container.memory.usage.total", type: "gauge", receiver: "docker_stats" },
	// Kubernetes (kubeletstats and k8s_cluster).
	"kubernetes.cpu.usage.total": { kind: "otel", metric: "k8s.pod.cpu.usage", type: "gauge", scale: 1e9, approximate: true, receiver: "kubeletstats" },
	"kubernetes.memory.usage": { kind: "otel", metric: "k8s.pod.memory.usage", type: "gauge", receiver: "kubeletstats" },
	"kubernetes.memory.rss": { kind: "otel", metric: "k8s.pod.memory.rss", type: "gauge", receiver: "kubeletstats" },
	"kubernetes.network.rx_bytes": { kind: "otel", metric: "k8s.pod.network.io", matchers: { direction: "receive" }, type: "counter", receiver: "kubeletstats" },
	"kubernetes.network.tx_bytes": { kind: "otel", metric: "k8s.pod.network.io", matchers: { direction: "transmit" }, type: "counter", receiver: "kubeletstats" },
	"kubernetes.containers.restarts": { kind: "otel", metric: "k8s.container.restarts", type: "gauge", receiver: "k8s_cluster" },
	"kubernetes_state.deployment.replicas_available": { kind: "otel", metric: "k8s.deployment.available", type: "gauge", receiver: "k8s_cluster" },
	"kubernetes_state.deployment.replicas_desired": { kind: "otel", metric: "k8s.deployment.desired", type: "gauge", receiver: "k8s_cluster" },
	"kubernetes_state.node.count": { kind: "otel", metric: "k8s.node.condition_ready", type: "gauge", approximate: true, receiver: "k8s_cluster" },
	// JVM runtime metrics (the OpenTelemetry Java agent's names).
	"jvm.heap_memory": { kind: "otel", metric: "jvm.memory.used", matchers: { "jvm.memory.type": "heap" }, type: "gauge", receiver: "jvm" },
	"jvm.non_heap_memory": { kind: "otel", metric: "jvm.memory.used", matchers: { "jvm.memory.type": "non_heap" }, type: "gauge", receiver: "jvm" },
	"jvm.thread_count": { kind: "otel", metric: "jvm.thread.count", type: "gauge", receiver: "jvm" },
	"jvm.gc.major_collection_count": { kind: "otel", metric: "jvm.gc.duration_count", type: "counter", approximate: true, receiver: "jvm" },
});

/** Datadog tag → OpenTelemetry attribute, for OTel and custom metrics. Other tags keep their name. */
export const DATADOG_TAGS: Readonly<Record<string, string>> = Object.freeze({
	host: "host.name",
	env: "deployment.environment",
	service: "service.name",
	version: "service.version",
	region: "cloud.region",
	"availability-zone": "cloud.availability_zone",
	availability_zone: "cloud.availability_zone",
	kube_namespace: "k8s.namespace.name",
	kube_cluster_name: "k8s.cluster.name",
	kube_deployment: "k8s.deployment.name",
	kube_node: "k8s.node.name",
	pod_name: "k8s.pod.name",
	kube_container_name: "k8s.container.name",
	container_name: "container.name",
	container_id: "container.id",
	image_name: "container.image.name",
});

/** Datadog APM tags → the labels of the span sources (lib/query/sources.ts). */
export const APM_TAGS: Readonly<Record<string, string>> = Object.freeze({
	service: "service",
	env: "environment",
	resource_name: "operation",
	resource: "operation",
	"span.kind": "kind",
	span_kind: "kind",
});

/** Datadog log facets → the labels of log_records_total. */
export const LOG_TAGS: Readonly<Record<string, string>> = Object.freeze({ service: "service", status: "severity", env: "environment" });

/** Datadog log statuses → the lower-case severity text log_records_total reads. */
export const LOG_STATUS: Readonly<Record<string, string>> = Object.freeze({
	emergency: "fatal",
	alert: "fatal",
	critical: "fatal",
	error: "error",
	warn: "warn",
	warning: "warn",
	notice: "info",
	info: "info",
	ok: "info",
	debug: "debug",
	trace: "trace",
});

const APM = /^trace\.(.+?)\.(hits|errors|duration|apdex)(\.by_http_status)?(?:\.by\.(?:resource_)?service\.(\d{1,2})p)?$/;

/** Prefixes of Datadog integrations, for the collector config's notes. */
export const INTEGRATION_PREFIXES = ["postgresql", "mysql", "redis", "nginx", "apache", "mongodb", "elasticsearch", "kafka", "rabbitmq", "haproxy", "memcache", "aws", "azure", "gcp"] as const;

/** What a Datadog metric name reads in Shield360. */
export function resolveDatadogMetric(name: string): MetricTarget {
	const known = DATADOG_METRICS[name];
	if (known) return known;
	const apm = APM.exec(name);
	if (apm) {
		const [, operation, measure, byStatus, percentile] = apm;
		if (percentile) return { kind: "apm", operation, measure: "quantile", quantile: Number(percentile) / 100 };
		return { kind: "apm", operation, measure: measure as ApmMeasure, ...(byStatus ? { byStatus: true } : {}) };
	}
	return { kind: "custom", metric: name };
}

/** The receiver-level picture of a metric name, for the collector config. */
export function metricFamily(name: string): "host" | "container" | "kubernetes" | "apm" | "custom" | "integration" {
	if (name.startsWith("system.")) return "host";
	if (name.startsWith("docker.") || name.startsWith("container.")) return "container";
	if (name.startsWith("kubernetes") ) return "kubernetes";
	if (name.startsWith("trace.")) return "apm";
	if (INTEGRATION_PREFIXES.some((p) => name.startsWith(`${p}.`))) return "integration";
	return "custom";
}
