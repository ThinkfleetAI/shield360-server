// SHIELD: cloud metrics — which resource a cloud's series belongs to, in
// OpenTelemetry's terms, so Infrastructure and the resource merging
// (lib/resources/identity.ts) see it the way they see a collector's: a virtual
// machine is a host (host.id, host.name, cloud.*), a function is a function
// (faas.name, cloud.resource_id), a cluster is k8s.cluster.name. Every
// resource also says where it came from (shield360.source = cloud-metrics) and
// carries the PromQL-friendly point labels. Pure.

import { POINT_LABELS, SERVICE_NAME, SOURCE_MARKER, type AwsService, type AzureService, type Cloud, type CloudService, type GcpService } from "./catalog";

export type CloudResource = {
	cloud: Cloud;
	service: CloudService;
	/** The cloud's own id for it: an ARN, an Azure resource id, a GCP resource name. */
	id: string;
	/** What people call it. */
	name: string;
	region: string;
	/** AWS account, Azure subscription, GCP project. */
	account: string;
	/** OpenTelemetry resource attributes beyond the common ones. */
	attrs: Record<string, string>;
};

const clean = (value: unknown, max = 512) =>
	String(value ?? "")
		.replace(/[\u0000-\u001f\u007f]/g, "")
		.trim()
		.slice(0, max);

/** The resource attributes written with every series of a resource. */
export function resourceAttributes(r: CloudResource): Record<string, string> {
	const out: Record<string, string> = {
		"service.name": SERVICE_NAME[r.cloud],
		[SOURCE_MARKER.key]: SOURCE_MARKER.value,
		"shield360.cloud.service": r.service.id,
		"shield360.cloud.resource_name": clean(r.name),
		"cloud.provider": r.cloud,
		"cloud.platform": r.service.platform,
		"cloud.account.id": clean(r.account, 128),
		"cloud.resource_id": clean(r.id, 1024),
	};
	if (r.region) out["cloud.region"] = clean(r.region, 64);
	for (const [key, value] of Object.entries(r.attrs)) {
		const v = clean(value);
		if (v) out[key] = v;
	}
	return out;
}

/** The labels every point carries (POINT_LABELS), for PromQL. */
export function pointLabels(r: CloudResource): Record<(typeof POINT_LABELS)[number], string> {
	return {
		cloud: r.cloud,
		cloud_service: r.service.id,
		resource: clean(r.name, 256),
		resource_id: clean(r.id, 1024),
		region: clean(r.region, 64),
		account: clean(r.account, 128),
	};
}

// ---------------------------------------------------------------- AWS

/** The account a role ARN belongs to. */
export const accountOfRoleArn = (arn: string) => arn.split(":")[4] || "";

/**
 * A CloudWatch resource from one metric's dimensions. `names` maps an ARN to
 * its Name tag, where the tagging API was allowed to say.
 */
export function awsResource(service: AwsService, region: string, account: string, dims: Record<string, string>, names: ReadonlyMap<string, string> = new Map()): CloudResource | null {
	const primary = clean(dims[service.dimensions[0]], 512);
	if (!primary) return null;
	const arn = (rest: string) => `arn:aws:${rest}`;
	let id = primary;
	let name = primary;
	const attrs: Record<string, string> = {};
	switch (service.id) {
		case "ec2":
			id = arn(`ec2:${region}:${account}:instance/${primary}`);
			name = names.get(id) || primary;
			attrs["host.id"] = primary;
			attrs["host.name"] = name;
			break;
		case "rds":
			id = arn(`rds:${region}:${account}:db:${primary}`);
			break;
		case "lambda":
			id = arn(`lambda:${region}:${account}:function:${primary}`);
			attrs["faas.name"] = primary;
			break;
		case "alb":
		case "nlb": {
			// app/<name>/<id> or net/<name>/<id>
			id = arn(`elasticloadbalancing:${region}:${account}:loadbalancer/${primary}`);
			name = primary.split("/")[1] || primary;
			break;
		}
		case "sqs":
			id = arn(`sqs:${region}:${account}:${primary}`);
			break;
		case "dynamodb":
			id = arn(`dynamodb:${region}:${account}:table/${primary}`);
			break;
		case "s3": {
			const filter = clean(dims.FilterId, 128);
			id = arn(`s3:::${primary}`);
			name = filter ? `${primary} (${filter})` : primary;
			break;
		}
		case "ecs": {
			const svc = clean(dims.ServiceName, 255);
			if (!svc) return null;
			id = arn(`ecs:${region}:${account}:service/${primary}/${svc}`);
			name = `${primary}/${svc}`;
			attrs["aws.ecs.cluster.arn"] = arn(`ecs:${region}:${account}:cluster/${primary}`);
			break;
		}
		case "eks":
			id = arn(`eks:${region}:${account}:cluster/${primary}`);
			attrs["k8s.cluster.name"] = primary;
			break;
		default:
			return null;
	}
	return { cloud: "aws", service, id, name, region, account, attrs };
}

// ---------------------------------------------------------------- Azure

export type AzureResourceRow = { id?: string; name?: string; location?: string; type?: string };

/** An Azure resource from an ARM resources list row. */
export function azureResource(service: AzureService, subscription: string, row: AzureResourceRow): CloudResource | null {
	const id = clean(row.id, 1024);
	if (!id.toLowerCase().startsWith(`/subscriptions/${subscription.toLowerCase()}/`)) return null;
	const parts = id.split("/");
	const groupAt = parts.findIndex((p) => p.toLowerCase() === "resourcegroups");
	const group = groupAt >= 0 ? parts[groupAt + 1] || "" : "";
	// A SQL database is named server/database.
	const name = service.id === "sql" ? `${parts[parts.length - 3] || ""}/${parts[parts.length - 1] || ""}` : clean(row.name, 256) || parts[parts.length - 1] || id;
	const attrs: Record<string, string> = { "azure.resource_group": group };
	if (service.kind === "host") attrs["host.name"] = name;
	if (service.kind === "cluster") attrs["k8s.cluster.name"] = name;
	return { cloud: "azure", service, id, name, region: clean(row.location, 64), account: subscription, attrs };
}

// ---------------------------------------------------------------- GCP

/** A zone's region: us-central1-a → us-central1. */
export const regionOfZone = (zone: string) => (/^[a-z]+-[a-z]+\d+-[a-z]$/.test(zone) ? zone.slice(0, zone.lastIndexOf("-")) : zone);

/** A Cloud Monitoring series' resource, from its resource and metric labels. */
export function gcpResource(service: GcpService, project: string, resourceLabels: Record<string, string>, metricLabels: Record<string, string>): CloudResource | null {
	const r = (k: string) => clean(resourceLabels[k], 256);
	const attrs: Record<string, string> = {};
	let id = "";
	let name = "";
	let region = "";
	switch (service.id) {
		case "compute": {
			const instance = r("instance_id");
			if (!instance) return null;
			const zone = r("zone");
			name = clean(metricLabels.instance_name, 256) || instance;
			id = `//compute.googleapis.com/projects/${project}/zones/${zone}/instances/${instance}`;
			region = regionOfZone(zone);
			attrs["host.id"] = instance;
			attrs["host.name"] = name;
			if (zone) attrs["cloud.availability_zone"] = zone;
			break;
		}
		case "cloudrun": {
			name = r("service_name");
			if (!name) return null;
			region = r("location");
			id = `//run.googleapis.com/projects/${project}/locations/${region}/services/${name}`;
			attrs["faas.name"] = name;
			break;
		}
		case "cloudsql": {
			const database = r("database_id");
			if (!database) return null;
			name = database.includes(":") ? database.slice(database.indexOf(":") + 1) : database;
			region = r("region");
			id = `//cloudsql.googleapis.com/projects/${project}/instances/${name}`;
			break;
		}
		case "gke": {
			const cluster = r("cluster_name");
			const node = r("node_name");
			if (!cluster || !node) return null;
			name = node;
			region = regionOfZone(r("location"));
			id = `//container.googleapis.com/projects/${project}/locations/${r("location")}/clusters/${cluster}/nodes/${node}`;
			attrs["k8s.cluster.name"] = cluster;
			attrs["k8s.node.name"] = node;
			break;
		}
		case "loadbalancing": {
			const urlMap = r("url_map_name");
			const rule = r("forwarding_rule_name");
			name = urlMap || rule;
			if (!name) return null;
			region = r("region");
			id = `//compute.googleapis.com/projects/${project}/global/urlMaps/${urlMap || rule}`;
			break;
		}
		default:
			return null;
	}
	return { cloud: "gcp", service, id, name, region, account: project, attrs };
}
