/**
 * @jest-environment node
 *
 * SHIELD: cloud metrics — each cloud's series becomes the right OpenTelemetry
 * resource (hosts with host.id/host.name and cloud.*, functions, clusters),
 * the OTLP request lands in otel_metrics_gauge as the collector's would (a
 * VM's CPU also as system.cpu.utilization for Infrastructure), the query
 * engine reads the metrics as Engineering's OTel source (metrics.read only),
 * the estimate counts what would be written, and every ready-made dashboard
 * passes the query dashboards' own validator.
 */
jest.mock("@/lib/platform/common", () => ({ connectorReadDataCollector: jest.fn(), dataCollector: jest.fn(), intelligenceDataCollector: jest.fn(), OTEL_TRACES_TABLE_NAME: "otel_traces" }));
jest.mock("@/lib/rbac/permissions", () => {
	const allows = (grants: Iterable<string>, key: string) => new Set(Array.from(grants)).has(key);
	return { allows, allowsOrganisationWide: (p: { permissions: Iterable<string> }, key: string) => allows(p.permissions, key), currentPrincipal: jest.fn() };
});
// The module gate: an organization that does not hold Observability (Engineering) is refused.
jest.mock("@/lib/modules/enforcement", () => ({
	refuseModuleForCaller: jest.fn(async (module: string, principal: { organisationId?: string }) => (principal.organisationId === "org_security_only" && module === "observability" ? { status: 402 } : null)),
}));

import { AWS_SERVICES, AZURE_SERVICES, CLOUDS, GCP_SERVICES, SERVICES, estimate, pointsPerMonth, promNameOf, selectedServices, serviceOf, type AwsService, type AzureService, type GcpService } from "@/lib/platform/cloud-metrics/catalog";
import { awsResource, azureResource, gcpResource, regionOfZone, resourceAttributes, pointLabels } from "@/lib/platform/cloud-metrics/entities";
import { HOST_CPU_METRIC, pointCount, toOtlpRequest } from "@/lib/platform/cloud-metrics/otlp";
import { cloudDashboard } from "@/lib/platform/cloud-metrics/dashboards";
import { metricRows } from "@/lib/platform/otlp/rows";
import { identify } from "@/lib/resources/identity";
import { resolveOtel } from "@/lib/query/catalog";
import { accessOfSource, authorizeAccess } from "@/lib/query/access";
import { validateDefinition } from "@/lib/query-dashboards/validate";

const aws = (id: string) => serviceOf("aws", id) as AwsService;
const az = (id: string) => serviceOf("azure", id) as AzureService;
const gcp = (id: string) => serviceOf("gcp", id) as GcpService;

describe("entity mapping", () => {
	it("maps an EC2 instance to a host with its Name tag and cloud context", () => {
		const arn = "arn:aws:ec2:us-east-1:123456789012:instance/i-0abc";
		const r = awsResource(aws("ec2"), "us-east-1", "123456789012", { InstanceId: "i-0abc" }, new Map([[arn, "web-01"]]))!;
		const attrs = resourceAttributes(r);
		expect(attrs).toMatchObject({
			"host.id": "i-0abc",
			"host.name": "web-01",
			"cloud.provider": "aws",
			"cloud.platform": "aws_ec2",
			"cloud.region": "us-east-1",
			"cloud.account.id": "123456789012",
			"cloud.resource_id": arn,
			"shield360.source": "cloud-metrics",
			"service.name": "aws-cloudwatch",
		});
		// Strong host identity, so it merges with a collector on the same instance.
		expect(identify("host", attrs)?.strong).toContain("host.id=i-0abc");
		expect(pointLabels(r)).toEqual({ cloud: "aws", cloud_service: "ec2", resource: "web-01", resource_id: arn, region: "us-east-1", account: "123456789012" });
	});

	it("maps functions, load balancers, ECS services and EKS clusters", () => {
		const fn = awsResource(aws("lambda"), "eu-west-1", "1", { FunctionName: "checkout" })!;
		expect(resourceAttributes(fn)["faas.name"]).toBe("checkout");
		expect(identify("function", resourceAttributes(fn))?.strong[0]).toContain("arn:aws:lambda:eu-west-1:1:function:checkout");
		expect(awsResource(aws("alb"), "eu-west-1", "1", { LoadBalancer: "app/front/50dc6c495c0c9188" })!.name).toBe("front");
		expect(awsResource(aws("ecs"), "eu-west-1", "1", { ClusterName: "prod" })).toBeNull();
		expect(awsResource(aws("ecs"), "eu-west-1", "1", { ClusterName: "prod", ServiceName: "api" })!.name).toBe("prod/api");
		expect(resourceAttributes(awsResource(aws("eks"), "eu-west-1", "1", { ClusterName: "main" })!)["k8s.cluster.name"]).toBe("main");
		expect(awsResource(aws("ec2"), "eu-west-1", "1", {})).toBeNull();
	});

	it("maps Azure resources, keeping only the subscription's", () => {
		const sub = "00000000-0000-0000-0000-000000000001";
		const vm = azureResource(az("vm"), sub, { id: `/subscriptions/${sub}/resourceGroups/rg1/providers/Microsoft.Compute/virtualMachines/vm1`, name: "vm1", location: "westeurope" })!;
		expect(resourceAttributes(vm)).toMatchObject({ "host.name": "vm1", "cloud.provider": "azure", "cloud.region": "westeurope", "azure.resource_group": "rg1", "cloud.account.id": sub });
		const db = azureResource(az("sql"), sub, { id: `/subscriptions/${sub}/resourceGroups/rg1/providers/Microsoft.Sql/servers/srv/databases/orders`, name: "srv/orders" })!;
		expect(db.name).toBe("srv/orders");
		expect(azureResource(az("vm"), sub, { id: "/subscriptions/other/resourceGroups/rg/providers/Microsoft.Compute/virtualMachines/x" })).toBeNull();
	});

	it("maps Google Cloud series from their resource and metric labels", () => {
		const r = gcpResource(gcp("compute"), "acme-prod", { instance_id: "123", zone: "us-central1-a" }, { instance_name: "api-1" })!;
		expect(resourceAttributes(r)).toMatchObject({ "host.id": "123", "host.name": "api-1", "cloud.region": "us-central1", "cloud.availability_zone": "us-central1-a", "cloud.provider": "gcp" });
		expect(regionOfZone("europe-west4-b")).toBe("europe-west4");
		expect(resourceAttributes(gcpResource(gcp("gke"), "p-123456", { cluster_name: "c", node_name: "n1", location: "us-east1" }, {})!)).toMatchObject({ "k8s.cluster.name": "c", "k8s.node.name": "n1" });
		expect(gcpResource(gcp("cloudsql"), "p-123456", { database_id: "p-123456:orders", region: "us-east1" }, {})!.name).toBe("orders");
		expect(gcpResource(gcp("cloudrun"), "p-123456", {}, {})).toBeNull();
	});
});

describe("OTLP request", () => {
	it("writes gauges with point labels, and a VM's CPU also as a 0..1 system.cpu.utilization", () => {
		const r = awsResource(aws("ec2"), "us-east-1", "123456789012", { InstanceId: "i-1" })!;
		const cpu = aws("ec2").metrics[0];
		const samples = [{ resource: r, metric: cpu, points: [{ t: Date.UTC(2026, 10, 18, 12, 0), v: 42 }, { t: Date.UTC(2026, 10, 18, 12, 5), v: Number.NaN }] }];
		const request = toOtlpRequest(samples);
		const { tables, rejected } = metricRows(request as never, "hex");
		expect(rejected).toBe(0);
		const gauge = tables.find((t) => t.table === "otel_metrics_gauge")!;
		expect(gauge.rows).toHaveLength(2);
		const own = gauge.rows.find((row) => row.MetricName === "aws.ec2.cpu_utilization")!;
		const host = gauge.rows.find((row) => row.MetricName === HOST_CPU_METRIC)!;
		expect(own.Value).toBe(42);
		expect(host.Value).toBeCloseTo(0.42);
		expect(own.ServiceName).toBe("aws-cloudwatch");
		expect((own.ResourceAttributes as Record<string, string>)["host.id"]).toBe("i-1");
		expect((own.Attributes as Record<string, string>).resource).toBe("i-1");
		expect(String(own.TimeUnix)).toBe("2026-11-18 12:00:00.000000000");
		expect(pointCount(samples)).toBe(4);
	});
});

describe("query engine", () => {
	it("reads cloud metrics as Engineering's OTel source by their Prometheus names", () => {
		const resolved = resolveOtel("aws_ec2_cpu_utilization", [{ name: "aws.ec2.cpu_utilization", type: "gauge", monotonic: false }])!;
		expect(resolved).toMatchObject({ type: "otel", workspace: "engineering", module: "observability", permission: "metrics.read", kind: "gauge" });
		for (const s of [...AWS_SERVICES, ...AZURE_SERVICES, ...GCP_SERVICES]) for (const m of s.metrics) expect(promNameOf(m.name)).toMatch(/^[a-zA-Z_][a-zA-Z0-9_]*$/);
	});

	it("refuses a caller without metrics.read and lets an Engineering reader through", async () => {
		const source = accessOfSource(resolveOtel("azure_vm_cpu_percentage", [{ name: "azure.vm.cpu_percentage", type: "gauge", monotonic: false }])!);
		await expect(authorizeAccess({ permissions: ["compliance.dataprotection.view"] }, [source])).rejects.toMatchObject({ status: 403 });
		await expect(authorizeAccess({ permissions: ["metrics.read"], organisationId: "org_eng" }, [source])).resolves.toBeUndefined();
		// Holding the permission is not enough without the Engineering module.
		await expect(authorizeAccess({ permissions: ["metrics.read"], organisationId: "org_security_only" }, [source])).rejects.toMatchObject({ status: 402 });
	});

	it("has unique metric names across every cloud", () => {
		const names = CLOUDS.flatMap((c) => SERVICES[c].flatMap((s) => s.metrics.map((m) => m.name)));
		expect(new Set(names).size).toBe(names.length);
	});
});

describe("estimate and selection", () => {
	it("counts points a month per resource, including the host CPU copy", () => {
		// EC2: 4 metrics + 1 host CPU, 8640 periods a month.
		expect(pointsPerMonth(aws("ec2"), 10)).toBe(10 * 5 * 8640);
		const e = estimate("aws", { ec2: 10, lambda: 2, unknown: 5 }, 15);
		expect(e.resources).toBe(12);
		expect(e.services.map((s) => s.id)).toEqual(["ec2", "lambda"]);
		expect(e.pointsPerMonth).toBe(10 * 5 * 8640 + 2 * 5 * 8640);
		expect(e.apiReadsPerMonth).toBe((10 * 4 + 2 * 5) * 2880);
		expect(e.capped).toBe(false);
		expect(estimate("aws", { ec2: 200 }, 15).capped).toBe(true);
	});

	it("defaults to the default services and ignores unknown ids", () => {
		expect(selectedServices("aws", "").map((s) => s.id)).toEqual(AWS_SERVICES.filter((s) => s.default).map((s) => s.id));
		expect(selectedServices("gcp", "cloudsql,nope").map((s) => s.id)).toEqual(["cloudsql"]);
		expect(selectedServices("gcp", "nope")).toEqual([]);
	});
});

describe("dashboards", () => {
	it("builds a valid query dashboard for every service, on demand", () => {
		for (const cloud of CLOUDS) {
			for (const service of SERVICES[cloud]) {
				const board = cloudDashboard(cloud, service.id)!;
				expect(board.definition.panels).toHaveLength(service.metrics.length);
				expect(() => validateDefinition(board.definition)).not.toThrow();
			}
		}
		expect(cloudDashboard("aws", "nope")).toBeNull();
	});
});
