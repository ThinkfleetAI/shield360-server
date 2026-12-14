// SHIELD: cloud metrics — what Shield360 reads from AWS CloudWatch, Azure
// Monitor and Google Cloud Monitoring, per service, and the fixed endpoints it
// reads them from. Pure and client-safe: the setup page, the puller and the
// tests all read this one table.
//
// Why a puller on the server, not the collector's cloud receivers: the
// Shield360 collector distribution (src/otel-collector/builder-config.yaml)
// builds none of awscloudwatch, azuremonitor or googlecloudmonitoring, and a
// managed collector per connection would need the customer's cloud
// credentials handed to a collector. The scheduled connector framework
// (connectors/pull) already stores credentials encrypted, runs each connector
// on one pod under a lease, and the platform's OTLP write path (otlp/write.ts)
// already writes a tenant's metrics exactly as the collector would. A pull is
// bounded (LIMITS) and reads one 5-minute resolution.
//
// Metric names are ours, `<cloud>.<service>.<metric>` (aws.ec2.cpu_utilization),
// written as OTel gauges, so PromQL reads them as aws_ec2_cpu_utilization.
// Every point carries the PromQL-friendly labels in POINT_LABELS; the
// resource carries OpenTelemetry's cloud.*, host.*, faas.* and k8s.*
// attributes (entities.ts), so virtual machines show on Infrastructure.

export const CLOUDS = ["aws", "azure", "gcp"] as const;
export type Cloud = (typeof CLOUDS)[number];

export const isCloud = (value: unknown): value is Cloud => typeof value === "string" && (CLOUDS as readonly string[]).includes(value);

/** The connector category these connections are stored under (ConnectorInstance.category). */
export const CLOUD_METRICS_CATEGORY = "cloud-metrics";
/** Connector ids start with this. */
export const CLOUD_METRICS_PREFIX = "cloud-metrics:";

export const CONNECTOR_TYPE: Record<Cloud, string> = { aws: "aws_cloudwatch", azure: "azure_monitor", gcp: "gcp_cloud_monitoring" };
export const CLOUD_OF_TYPE: Record<string, Cloud> = { aws_cloudwatch: "aws", azure_monitor: "azure", gcp_cloud_monitoring: "gcp" };
export const CONNECTOR_TYPES = Object.values(CONNECTOR_TYPE);

/** The resolution every metric is read at. */
export const PERIOD_SECONDS = 300;
/** How often a connection is pulled, in minutes; the default first. */
export const SYNC_MINUTES = [15, 5, 60] as const;
export const DEFAULT_SYNC_MINUTES = 15;

/** Every pull is bounded by these. */
export const LIMITS = Object.freeze({
	regions: 10,
	subscriptions: 10,
	projects: 10,
	/** Resources read per service and region (or subscription, or project). */
	resourcesPerService: 200,
	/** Data points written per pull; past it the pull stops and says so. */
	pointsPerPull: 100_000,
	/** The longest window one pull reads: a connection that was off catches up three hours, not more. */
	windowHours: 3,
	/** Clouds publish a period a few minutes after it ends; the newest period read ends this long ago. */
	lagMinutes: 10,
	/** The whole pull's time budget. */
	pullMs: 4 * 60_000,
});

/** Labels on every point, named for PromQL (no dots). */
export const POINT_LABELS = ["cloud", "cloud_service", "resource", "resource_id", "region", "account"] as const;

/** The resource attribute that marks a resource as written by this puller. */
export const SOURCE_MARKER = { key: "shield360.source", value: "cloud-metrics" } as const;
export const SERVICE_NAME: Record<Cloud, string> = { aws: "aws-cloudwatch", azure: "azure-monitor", gcp: "gcp-cloud-monitoring" };

/** What kind of thing a service's resources are, for the entity mapping. */
export type EntityKind = "host" | "function" | "cluster" | "node" | "resource";

export type MetricSpec = {
	/** Our metric name. */
	name: string;
	/** The cloud's own metric name (CloudWatch MetricName, Azure metric name, GCP metric type). */
	source: string;
	unit: string;
	/** CloudWatch statistic, Azure aggregation, or GCP per-series aligner. */
	stat: string;
	/** GCP only: the cross-series reducer, over the service's identity labels. */
	reducer?: string;
	/** GCP only: a further filter term (metric.label.response_code_class = 500). */
	filter?: string;
	/** Also written as system.cpu.utilization (a 0..1 share) for Infrastructure; the factor that makes it one. */
	hostCpu?: number;
};

export type AwsService = {
	cloud: "aws";
	id: string;
	namespace: string;
	/** The exact dimension set a resource's metrics carry (ListMetrics); the first names the resource. */
	dimensions: readonly string[];
	kind: EntityKind;
	platform: string;
	metrics: readonly MetricSpec[];
	/** On by default for a new connection. */
	default: boolean;
	/** Only present when the customer turned something on (S3 request metrics, Container Insights). */
	optIn?: boolean;
};

export type AzureService = {
	cloud: "azure";
	id: string;
	resourceType: string;
	kind: EntityKind;
	platform: string;
	metrics: readonly MetricSpec[];
	default: boolean;
	optIn?: boolean;
};

export type GcpService = {
	cloud: "gcp";
	id: string;
	/** The monitored resource type. */
	resourceType: string;
	/** Labels that name one resource, kept by the cross-series reducer. */
	identity: readonly string[];
	kind: EntityKind;
	platform: string;
	metrics: readonly MetricSpec[];
	default: boolean;
	optIn?: boolean;
};

export type CloudService = AwsService | AzureService | GcpService;

const aws = (s: Omit<AwsService, "cloud">): AwsService => ({ cloud: "aws", ...s });
const azure = (s: Omit<AzureService, "cloud">): AzureService => ({ cloud: "azure", ...s });
const gcp = (s: Omit<GcpService, "cloud">): GcpService => ({ cloud: "gcp", ...s });
const metric = (name: string, source: string, stat: string, unit: string, extra: Partial<MetricSpec> = {}): MetricSpec => ({ name, source, stat, unit, ...extra });

export const AWS_SERVICES: readonly AwsService[] = Object.freeze([
	aws({
		id: "ec2",
		namespace: "AWS/EC2",
		dimensions: ["InstanceId"],
		kind: "host",
		platform: "aws_ec2",
		default: true,
		metrics: [
			metric("aws.ec2.cpu_utilization", "CPUUtilization", "Average", "%", { hostCpu: 0.01 }),
			metric("aws.ec2.network_in", "NetworkIn", "Sum", "By"),
			metric("aws.ec2.network_out", "NetworkOut", "Sum", "By"),
			metric("aws.ec2.status_check_failed", "StatusCheckFailed", "Maximum", "1"),
		],
	}),
	aws({
		id: "rds",
		namespace: "AWS/RDS",
		dimensions: ["DBInstanceIdentifier"],
		kind: "resource",
		platform: "aws_rds",
		default: true,
		metrics: [
			metric("aws.rds.cpu_utilization", "CPUUtilization", "Average", "%"),
			metric("aws.rds.database_connections", "DatabaseConnections", "Average", "1"),
			metric("aws.rds.freeable_memory", "FreeableMemory", "Average", "By"),
			metric("aws.rds.free_storage_space", "FreeStorageSpace", "Average", "By"),
			metric("aws.rds.read_latency", "ReadLatency", "Average", "s"),
			metric("aws.rds.write_latency", "WriteLatency", "Average", "s"),
		],
	}),
	aws({
		id: "lambda",
		namespace: "AWS/Lambda",
		dimensions: ["FunctionName"],
		kind: "function",
		platform: "aws_lambda",
		default: true,
		metrics: [
			metric("aws.lambda.invocations", "Invocations", "Sum", "1"),
			metric("aws.lambda.errors", "Errors", "Sum", "1"),
			metric("aws.lambda.throttles", "Throttles", "Sum", "1"),
			metric("aws.lambda.duration", "Duration", "Average", "ms"),
			metric("aws.lambda.concurrent_executions", "ConcurrentExecutions", "Maximum", "1"),
		],
	}),
	aws({
		id: "alb",
		namespace: "AWS/ApplicationELB",
		dimensions: ["LoadBalancer"],
		kind: "resource",
		platform: "aws_elb",
		default: true,
		metrics: [
			metric("aws.alb.request_count", "RequestCount", "Sum", "1"),
			metric("aws.alb.target_response_time", "TargetResponseTime", "Average", "s"),
			metric("aws.alb.target_5xx_count", "HTTPCode_Target_5XX_Count", "Sum", "1"),
			metric("aws.alb.elb_5xx_count", "HTTPCode_ELB_5XX_Count", "Sum", "1"),
			metric("aws.alb.active_connection_count", "ActiveConnectionCount", "Sum", "1"),
		],
	}),
	aws({
		id: "nlb",
		namespace: "AWS/NetworkELB",
		dimensions: ["LoadBalancer"],
		kind: "resource",
		platform: "aws_elb",
		default: false,
		metrics: [
			metric("aws.nlb.active_flow_count", "ActiveFlowCount", "Average", "1"),
			metric("aws.nlb.new_flow_count", "NewFlowCount", "Sum", "1"),
			metric("aws.nlb.processed_bytes", "ProcessedBytes", "Sum", "By"),
			metric("aws.nlb.tcp_target_reset_count", "TCP_Target_Reset_Count", "Sum", "1"),
		],
	}),
	aws({
		id: "sqs",
		namespace: "AWS/SQS",
		dimensions: ["QueueName"],
		kind: "resource",
		platform: "aws_sqs",
		default: true,
		metrics: [
			metric("aws.sqs.messages_visible", "ApproximateNumberOfMessagesVisible", "Maximum", "1"),
			metric("aws.sqs.oldest_message_age", "ApproximateAgeOfOldestMessage", "Maximum", "s"),
			metric("aws.sqs.messages_sent", "NumberOfMessagesSent", "Sum", "1"),
			metric("aws.sqs.messages_deleted", "NumberOfMessagesDeleted", "Sum", "1"),
		],
	}),
	aws({
		id: "dynamodb",
		namespace: "AWS/DynamoDB",
		dimensions: ["TableName"],
		kind: "resource",
		platform: "aws_dynamodb",
		default: true,
		metrics: [
			metric("aws.dynamodb.consumed_read_capacity", "ConsumedReadCapacityUnits", "Sum", "1"),
			metric("aws.dynamodb.consumed_write_capacity", "ConsumedWriteCapacityUnits", "Sum", "1"),
			metric("aws.dynamodb.read_throttle_events", "ReadThrottleEvents", "Sum", "1"),
			metric("aws.dynamodb.write_throttle_events", "WriteThrottleEvents", "Sum", "1"),
		],
	}),
	aws({
		id: "s3",
		namespace: "AWS/S3",
		// Request metrics only: they exist once a bucket has a request-metrics filter.
		dimensions: ["BucketName", "FilterId"],
		kind: "resource",
		platform: "aws_s3",
		default: false,
		optIn: true,
		metrics: [
			metric("aws.s3.all_requests", "AllRequests", "Sum", "1"),
			metric("aws.s3.4xx_errors", "4xxErrors", "Sum", "1"),
			metric("aws.s3.5xx_errors", "5xxErrors", "Sum", "1"),
			metric("aws.s3.first_byte_latency", "FirstByteLatency", "Average", "ms"),
		],
	}),
	aws({
		id: "ecs",
		namespace: "AWS/ECS",
		dimensions: ["ClusterName", "ServiceName"],
		kind: "resource",
		platform: "aws_ecs",
		default: false,
		metrics: [metric("aws.ecs.cpu_utilization", "CPUUtilization", "Average", "%"), metric("aws.ecs.memory_utilization", "MemoryUtilization", "Average", "%")],
	}),
	aws({
		id: "eks",
		namespace: "ContainerInsights",
		// Container Insights: present only once it is turned on for the cluster.
		dimensions: ["ClusterName"],
		kind: "cluster",
		platform: "aws_eks",
		default: false,
		optIn: true,
		metrics: [
			metric("aws.eks.node_cpu_utilization", "node_cpu_utilization", "Average", "%"),
			metric("aws.eks.node_memory_utilization", "node_memory_utilization", "Average", "%"),
			metric("aws.eks.cluster_node_count", "cluster_node_count", "Average", "1"),
			metric("aws.eks.cluster_failed_node_count", "cluster_failed_node_count", "Average", "1"),
		],
	}),
]);

export const AZURE_SERVICES: readonly AzureService[] = Object.freeze([
	azure({
		id: "vm",
		resourceType: "Microsoft.Compute/virtualMachines",
		kind: "host",
		platform: "azure_vm",
		default: true,
		metrics: [
			metric("azure.vm.cpu_percentage", "Percentage CPU", "Average", "%", { hostCpu: 0.01 }),
			metric("azure.vm.available_memory", "Available Memory Bytes", "Average", "By"),
			metric("azure.vm.network_in", "Network In Total", "Total", "By"),
			metric("azure.vm.network_out", "Network Out Total", "Total", "By"),
			metric("azure.vm.disk_read_bytes", "Disk Read Bytes", "Total", "By"),
			metric("azure.vm.disk_write_bytes", "Disk Write Bytes", "Total", "By"),
		],
	}),
	azure({
		id: "appservice",
		resourceType: "Microsoft.Web/sites",
		kind: "resource",
		platform: "azure_app_service",
		default: true,
		metrics: [
			metric("azure.appservice.requests", "Requests", "Total", "1"),
			metric("azure.appservice.http_5xx", "Http5xx", "Total", "1"),
			metric("azure.appservice.response_time", "HttpResponseTime", "Average", "s"),
			metric("azure.appservice.cpu_time", "CpuTime", "Total", "s"),
			metric("azure.appservice.memory_working_set", "MemoryWorkingSet", "Average", "By"),
		],
	}),
	azure({
		id: "sql",
		resourceType: "Microsoft.Sql/servers/databases",
		kind: "resource",
		platform: "azure_sql",
		default: true,
		metrics: [
			metric("azure.sql.cpu_percent", "cpu_percent", "Average", "%"),
			metric("azure.sql.storage_percent", "storage_percent", "Maximum", "%"),
			metric("azure.sql.connection_successful", "connection_successful", "Total", "1"),
			metric("azure.sql.connection_failed", "connection_failed", "Total", "1"),
			metric("azure.sql.deadlock", "deadlock", "Total", "1"),
		],
	}),
	azure({
		id: "storage",
		resourceType: "Microsoft.Storage/storageAccounts",
		kind: "resource",
		platform: "azure_storage",
		default: true,
		metrics: [
			metric("azure.storage.transactions", "Transactions", "Total", "1"),
			metric("azure.storage.ingress", "Ingress", "Total", "By"),
			metric("azure.storage.egress", "Egress", "Total", "By"),
			metric("azure.storage.e2e_latency", "SuccessE2ELatency", "Average", "ms"),
			metric("azure.storage.availability", "Availability", "Average", "%"),
		],
	}),
	azure({
		id: "aks",
		resourceType: "Microsoft.ContainerService/managedClusters",
		kind: "cluster",
		platform: "azure_aks",
		default: false,
		metrics: [
			metric("azure.aks.node_cpu_percentage", "node_cpu_usage_percentage", "Average", "%"),
			metric("azure.aks.node_memory_percentage", "node_memory_working_set_percentage", "Average", "%"),
			metric("azure.aks.node_disk_percentage", "node_disk_usage_percentage", "Average", "%"),
		],
	}),
]);

const COMPUTE_ID = ["resource.label.instance_id", "resource.label.zone", "metric.label.instance_name"];
const RUN_ID = ["resource.label.service_name", "resource.label.location"];
const SQL_ID = ["resource.label.database_id", "resource.label.region"];
const NODE_ID = ["resource.label.cluster_name", "resource.label.node_name", "resource.label.location"];
const LB_ID = ["resource.label.url_map_name", "resource.label.forwarding_rule_name", "resource.label.region"];

export const GCP_SERVICES: readonly GcpService[] = Object.freeze([
	gcp({
		id: "compute",
		resourceType: "gce_instance",
		identity: COMPUTE_ID,
		kind: "host",
		platform: "gcp_compute_engine",
		default: true,
		metrics: [
			metric("gcp.compute.cpu_utilization", "compute.googleapis.com/instance/cpu/utilization", "ALIGN_MEAN", "1", { reducer: "REDUCE_MEAN", hostCpu: 1 }),
			metric("gcp.compute.network_received_bytes", "compute.googleapis.com/instance/network/received_bytes_count", "ALIGN_SUM", "By", { reducer: "REDUCE_SUM" }),
			metric("gcp.compute.network_sent_bytes", "compute.googleapis.com/instance/network/sent_bytes_count", "ALIGN_SUM", "By", { reducer: "REDUCE_SUM" }),
			metric("gcp.compute.disk_read_bytes", "compute.googleapis.com/instance/disk/read_bytes_count", "ALIGN_SUM", "By", { reducer: "REDUCE_SUM" }),
			metric("gcp.compute.disk_write_bytes", "compute.googleapis.com/instance/disk/write_bytes_count", "ALIGN_SUM", "By", { reducer: "REDUCE_SUM" }),
		],
	}),
	gcp({
		id: "cloudrun",
		resourceType: "cloud_run_revision",
		identity: RUN_ID,
		kind: "function",
		platform: "gcp_cloud_run",
		default: true,
		metrics: [
			metric("gcp.cloudrun.request_count", "run.googleapis.com/request_count", "ALIGN_SUM", "1", { reducer: "REDUCE_SUM" }),
			metric("gcp.cloudrun.request_latency_p95", "run.googleapis.com/request_latencies", "ALIGN_DELTA", "ms", { reducer: "REDUCE_PERCENTILE_95" }),
			metric("gcp.cloudrun.instance_count", "run.googleapis.com/container/instance_count", "ALIGN_MEAN", "1", { reducer: "REDUCE_SUM" }),
			metric("gcp.cloudrun.cpu_utilization_p95", "run.googleapis.com/container/cpu/utilizations", "ALIGN_DELTA", "1", { reducer: "REDUCE_PERCENTILE_95" }),
			metric("gcp.cloudrun.memory_utilization_p95", "run.googleapis.com/container/memory/utilizations", "ALIGN_DELTA", "1", { reducer: "REDUCE_PERCENTILE_95" }),
		],
	}),
	gcp({
		id: "cloudsql",
		resourceType: "cloudsql_database",
		identity: SQL_ID,
		kind: "resource",
		platform: "gcp_cloud_sql",
		default: true,
		metrics: [
			metric("gcp.cloudsql.cpu_utilization", "cloudsql.googleapis.com/database/cpu/utilization", "ALIGN_MEAN", "1", { reducer: "REDUCE_MEAN" }),
			metric("gcp.cloudsql.memory_utilization", "cloudsql.googleapis.com/database/memory/utilization", "ALIGN_MEAN", "1", { reducer: "REDUCE_MEAN" }),
			metric("gcp.cloudsql.disk_utilization", "cloudsql.googleapis.com/database/disk/utilization", "ALIGN_MEAN", "1", { reducer: "REDUCE_MEAN" }),
			metric("gcp.cloudsql.connections", "cloudsql.googleapis.com/database/network/connections", "ALIGN_MEAN", "1", { reducer: "REDUCE_SUM" }),
		],
	}),
	gcp({
		id: "gke",
		resourceType: "k8s_node",
		identity: NODE_ID,
		kind: "node",
		platform: "gcp_kubernetes_engine",
		default: false,
		metrics: [
			metric("gcp.gke.node_cpu_allocatable_utilization", "kubernetes.io/node/cpu/allocatable_utilization", "ALIGN_MEAN", "1", { reducer: "REDUCE_MEAN" }),
			metric("gcp.gke.node_memory_allocatable_utilization", "kubernetes.io/node/memory/allocatable_utilization", "ALIGN_MEAN", "1", { reducer: "REDUCE_SUM" }),
			metric("gcp.gke.node_network_received_bytes", "kubernetes.io/node/network/received_bytes_count", "ALIGN_SUM", "By", { reducer: "REDUCE_SUM" }),
		],
	}),
	gcp({
		id: "loadbalancing",
		resourceType: "https_lb_rule",
		identity: LB_ID,
		kind: "resource",
		platform: "gcp_load_balancing",
		default: true,
		metrics: [
			metric("gcp.loadbalancing.request_count", "loadbalancing.googleapis.com/https/request_count", "ALIGN_SUM", "1", { reducer: "REDUCE_SUM" }),
			metric("gcp.loadbalancing.request_5xx_count", "loadbalancing.googleapis.com/https/request_count", "ALIGN_SUM", "1", {
				reducer: "REDUCE_SUM",
				filter: "metric.label.response_code_class = 500",
			}),
			metric("gcp.loadbalancing.total_latency_p95", "loadbalancing.googleapis.com/https/total_latencies", "ALIGN_DELTA", "ms", { reducer: "REDUCE_PERCENTILE_95" }),
		],
	}),
]);

export const SERVICES: Record<Cloud, readonly CloudService[]> = { aws: AWS_SERVICES, azure: AZURE_SERVICES, gcp: GCP_SERVICES };

export function serviceOf(cloud: Cloud, id: string): CloudService | null {
	return SERVICES[cloud].find((s) => s.id === id) ?? null;
}

export const defaultServices = (cloud: Cloud) => SERVICES[cloud].filter((s) => s.default).map((s) => s.id);

/**
 * AWS commercial regions Shield360 may call. Endpoints are built only from
 * these (monitoring.<region>.amazonaws.com), so a setting can never point a
 * request anywhere else.
 */
export const AWS_REGIONS = Object.freeze([
	"us-east-1",
	"us-east-2",
	"us-west-1",
	"us-west-2",
	"af-south-1",
	"ap-east-1",
	"ap-south-1",
	"ap-south-2",
	"ap-southeast-1",
	"ap-southeast-2",
	"ap-southeast-3",
	"ap-southeast-4",
	"ap-northeast-1",
	"ap-northeast-2",
	"ap-northeast-3",
	"ca-central-1",
	"ca-west-1",
	"eu-central-1",
	"eu-central-2",
	"eu-west-1",
	"eu-west-2",
	"eu-west-3",
	"eu-north-1",
	"eu-south-1",
	"eu-south-2",
	"il-central-1",
	"me-central-1",
	"me-south-1",
	"mx-central-1",
	"sa-east-1",
]);

export const isAwsRegion = (value: string) => (AWS_REGIONS as readonly string[]).includes(value);

/** The only hosts each cloud's requests go to. */
export const ENDPOINTS = Object.freeze({
	awsMonitoring: (region: string) => `https://monitoring.${region}.amazonaws.com/`,
	awsTagging: (region: string) => `https://tagging.${region}.amazonaws.com/`,
	// SHIELD: Investigate an issue — CloudWatch Logs, read live and bounded during an investigation.
	awsLogs: (region: string) => `https://logs.${region}.amazonaws.com/`,
	azureLogin: "https://login.microsoftonline.com",
	azureManagement: "https://management.azure.com",
	gcpMonitoring: "https://monitoring.googleapis.com",
});

export const ROLE_ARN = /^arn:aws:iam::(\d{12}):role\/[A-Za-z0-9+=,.@_\/-]{1,512}$/;
export const ACCESS_KEY_ID = /^(AKIA|ASIA)[A-Z0-9]{12,124}$/;
export const GUID = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
export const GCP_PROJECT = /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/;
export const EXTERNAL_ID = /^shield360-[A-Za-z0-9_-]{1,24}-[0-9a-f]{24}$/;

/** A comma-separated setting as a clean list. */
export const listOf = (raw: unknown): string[] =>
	Array.from(
		new Set(
			String(raw ?? "")
				.split(",")
				.map((s) => s.trim())
				.filter(Boolean)
		)
	);

/** The services a connection reads: the ones it names that exist, else the defaults. */
export function selectedServices(cloud: Cloud, raw: unknown): CloudService[] {
	const ids = listOf(raw);
	const chosen = SERVICES[cloud].filter((s) => ids.includes(s.id));
	return chosen.length || ids.length ? chosen : SERVICES[cloud].filter((s) => s.default);
}

/** Data points a month for this many resources of a service, every period, plus the host CPU copy. */
export function pointsPerMonth(service: CloudService, resources: number): number {
	const perResource = service.metrics.length + service.metrics.filter((m) => m.hostCpu).length;
	return resources * perResource * (30 * 86_400) / PERIOD_SECONDS;
}

/** Roughly what a stored point costs in ClickHouse, compressed, with its labels. */
export const BYTES_PER_POINT = 60;

export type Estimate = {
	services: { id: string; resources: number; metrics: number; pointsPerMonth: number }[];
	resources: number;
	pointsPerMonth: number;
	bytesPerMonth: number;
	/** Metric reads the cloud is asked for a month (CloudWatch and Azure bill these). */
	apiReadsPerMonth: number;
	/** A service's resource count stopped at the per-pull limit. */
	capped: boolean;
};

export function estimate(cloud: Cloud, counts: Record<string, number>, syncMinutes: number): Estimate {
	const pulls = (30 * 24 * 60) / (SYNC_MINUTES.includes(syncMinutes as never) ? syncMinutes : DEFAULT_SYNC_MINUTES);
	const services = Object.entries(counts)
		.map(([id, n]) => {
			const service = serviceOf(cloud, id);
			if (!service) return null;
			const resources = Math.max(0, Math.floor(n));
			return { id, resources, metrics: service.metrics.length, pointsPerMonth: Math.round(pointsPerMonth(service, resources)) };
		})
		.filter((s): s is NonNullable<typeof s> => !!s);
	const points = services.reduce((sum, s) => sum + s.pointsPerMonth, 0);
	return {
		services,
		resources: services.reduce((sum, s) => sum + s.resources, 0),
		pointsPerMonth: points,
		bytesPerMonth: points * BYTES_PER_POINT,
		apiReadsPerMonth: Math.round(services.reduce((sum, s) => sum + s.resources * s.metrics, 0) * pulls),
		capped: services.some((s) => s.resources >= LIMITS.resourcesPerService),
	};
}

/** The PromQL name of one of our metrics. */
export const promNameOf = (name: string) => name.replace(/[^a-zA-Z0-9_:]/g, "_");
