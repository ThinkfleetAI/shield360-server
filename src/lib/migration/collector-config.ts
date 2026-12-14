import type { Detected } from "@/lib/migration/types";

// SHIELD: migration — an OpenTelemetry Collector configuration to replace the
// Datadog agent, from what the export shows it collected.
//
// It follows the server agent's own files (src/otel-collector/agent): the
// platform's authenticated OTLP entrance as the one exporter, the API key
// read from SHIELD360_API_KEY in the collector's environment (never written
// into the file), a memory limiter and batching. Receivers mirror the export:
//
//   OTLP          always: the SDKs (and tracers moved from ddtrace) send here
//   hostmetrics   system.* metrics, every 15 seconds as the Datadog agent
//                 does, with the utilization metrics Datadog's percentages read
//   filelog       log queries or log monitors; the paths are the ones to set
//   kubeletstats  kubernetes.* metrics, and k8s_cluster for kubernetes_state.*
//
// DogStatsD custom metrics (statsd) and Docker (docker_stats) need receivers
// the Shield360 collector image does not include: they are written commented
// out, for an otelcol-contrib build. Pure.

export type CollectorConfigInput = { detected: Detected; endpoint: string };

const quote = (s: string) => JSON.stringify(s);

/** The deployment's base URL, or a placeholder when it is not a plain https/http URL. */
export function safeEndpoint(raw: string): string {
	try {
		const url = new URL(raw);
		if (url.protocol !== "https:" && url.protocol !== "http:") return "https://YOUR-SHIELD360-HOST";
		return `${url.protocol}//${url.host}`;
	} catch {
		return "https://YOUR-SHIELD360-HOST";
	}
}

export function renderCollectorConfig({ detected, endpoint }: CollectorConfigInput): string {
	const base = safeEndpoint(endpoint);
	const lines: string[] = [
		"# Shield360: an OpenTelemetry Collector configuration to replace the Datadog agent.",
		"# Generated from your Datadog export. Set SHIELD360_API_KEY (and SHIELD360_HOST_NAME)",
		"# in the collector's environment: the key is never written into this file.",
		"extensions:",
		"  health_check:",
		"    endpoint: 127.0.0.1:13133",
		"",
		"receivers:",
		"  # SDKs and OpenTelemetry tracers (moved off ddtrace) send traces, metrics and logs here.",
		"  otlp:",
		"    protocols:",
		"      grpc:",
		"        endpoint: 0.0.0.0:4317",
		"      http:",
		"        endpoint: 0.0.0.0:4318",
	];
	const metrics: string[] = ["otlp"];
	const logs: string[] = ["otlp"];
	if (detected.hostMetrics) {
		lines.push(
			"  # system.* metrics: CPU, memory, disk, file systems, network, load, paging, processes.",
			"  hostmetrics:",
			"    collection_interval: 15s",
			"    scrapers:",
			"      cpu:",
			"        metrics:",
			"          system.cpu.utilization:",
			"            enabled: true",
			"      memory:",
			"        metrics:",
			"          system.memory.utilization:",
			"            enabled: true",
			"      filesystem:",
			"        metrics:",
			"          system.filesystem.utilization:",
			"            enabled: true",
			"      disk: {}",
			"      network: {}",
			"      load: {}",
			"      paging: {}",
			"      processes: {}"
		);
		metrics.push("hostmetrics");
	}
	if (detected.logs) {
		lines.push(
			"  # Logs: list the files your Datadog agent tailed (its conf.d/*/conf.yaml `logs:` sections).",
			"  filelog:",
			"    include:",
			"      - /var/log/*.log",
			"    start_at: end",
			"    include_file_path: true"
		);
		logs.push("filelog");
	}
	if (detected.kubernetes) {
		lines.push(
			"  # kubernetes.* metrics, from each node's kubelet (run the collector as a DaemonSet).",
			"  kubeletstats:",
			"    auth_type: serviceAccount",
			"    endpoint: https://${env:K8S_NODE_NAME}:10250",
			"    insecure_skip_verify: true",
			"    collection_interval: 15s",
			"  # kubernetes_state.* metrics (run one collector per cluster for this receiver).",
			"  k8s_cluster:",
			"    collection_interval: 30s"
		);
		metrics.push("kubeletstats", "k8s_cluster");
	}
	if (detected.customMetrics.length) {
		lines.push(
			`  # DogStatsD custom metrics (${detected.customMetrics.slice(0, 5).map(quote).join(", ")}${detected.customMetrics.length > 5 ? ", …" : ""}).`,
			"  # The statsd receiver is not in the Shield360 collector image; with otelcol-contrib, uncomment:",
			"  # statsd:",
			"  #   endpoint: 0.0.0.0:8125",
			"  #   aggregation_interval: 15s",
			"  #   enable_metric_type: true",
			"  # Or send them with an OpenTelemetry SDK's metrics API to the OTLP receiver above."
		);
	}
	if (detected.containers) {
		lines.push(
			"  # docker.* / container.* metrics: docker_stats is not in the Shield360 collector image; with otelcol-contrib, uncomment:",
			"  # docker_stats:",
			"  #   endpoint: unix:///var/run/docker.sock",
			"  #   collection_interval: 15s"
		);
	}
	if (detected.integrations.length) {
		lines.push(`  # Datadog integrations seen in the export: ${detected.integrations.join(", ")}.`, "  # Their OpenTelemetry receivers (postgresql, redis, nginx, …) are in otelcol-contrib, not the Shield360 image.");
	}
	lines.push(
		"",
		"processors:",
		"  memory_limiter:",
		"    check_interval: 1s",
		"    limit_mib: 512",
		"    spike_limit_mib: 128",
		"  batch:",
		"    send_batch_size: 1000",
		"    timeout: 10s",
		"  resource/host:",
		"    attributes:",
		"      - key: host.name",
		"        value: ${env:SHIELD360_HOST_NAME}",
		"        action: upsert",
		"",
		"exporters:",
		"  # Shield360's authenticated OTLP entrance; the API key picks the environment.",
		"  otlphttp/shield360:",
		`    endpoint: ${quote(`${base}/api/ingest/otlp`)}`,
		"    headers:",
		"      Authorization: Bearer ${env:SHIELD360_API_KEY}",
		"    compression: gzip",
		"    retry_on_failure:",
		"      enabled: true",
		"",
		"service:",
		"  extensions: [health_check]",
		"  pipelines:",
		"    traces:",
		"      receivers: [otlp]",
		"      processors: [memory_limiter, batch]",
		"      exporters: [otlphttp/shield360]",
		"    metrics:",
		`      receivers: [${metrics.join(", ")}]`,
		"      processors: [memory_limiter, resource/host, batch]",
		"      exporters: [otlphttp/shield360]",
		"    logs:",
		`      receivers: [${logs.join(", ")}]`,
		"      processors: [memory_limiter, resource/host, batch]",
		"      exporters: [otlphttp/shield360]",
		""
	);
	return lines.join("\n");
}
