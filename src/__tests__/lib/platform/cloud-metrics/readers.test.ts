/**
 * @jest-environment node
 *
 * SHIELD: cloud metrics readers — every request goes to a fixed endpoint for
 * an allowlisted region (no SSRF through settings or nextLinks), resources
 * are bounded, data points map back to their resources, and no secret ever
 * appears in an error that is stored or shown.
 */
import { LIMITS, serviceOf, type AwsService, type AzureService, type GcpService } from "@/lib/platform/cloud-metrics/catalog";
import { awsReader, signJson } from "@/lib/platform/cloud-metrics/aws";
import { azureReader } from "@/lib/platform/cloud-metrics/azure";
import { gcpReader, parseKey, seriesQuery } from "@/lib/platform/cloud-metrics/gcp";
import { Budget, scrub } from "@/lib/platform/cloud-metrics/reader";

const SECRET = "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY";
const budget = () => new Budget(Date.now() + 60_000, LIMITS.pointsPerPull);
const window = { start: Date.UTC(2026, 10, 18, 11, 0), end: Date.UTC(2026, 10, 18, 12, 0) };
const svc = <T>(cloud: "aws" | "azure" | "gcp", id: string) => serviceOf(cloud, id) as unknown as T;

type Call = { url: string; init: RequestInit; body: Record<string, unknown> };

function fakeFetch(answer: (call: Call) => unknown) {
	const calls: Call[] = [];
	const fetchJson = jest.fn(async (url: string, init: RequestInit) => {
		const call = { url, init, body: init.body && typeof init.body === "string" && init.body.startsWith("{") ? JSON.parse(init.body) : {} };
		calls.push(call);
		const out = answer(call);
		if (out instanceof Error) throw out;
		return out;
	});
	return { calls, fetchJson: fetchJson as never };
}

describe("AWS CloudWatch", () => {
	const creds = jest.fn(async () => ({ accessKeyId: "ASIATEST000000000000", secretAccessKey: SECRET, sessionToken: "token" }));
	const config = { roleArn: "arn:aws:iam::123456789012:role/Shield360CloudMetrics", externalId: "shield360-p-0123456789abcdef01234567", regions: ["eu-west-1"], services: [svc<AwsService>("aws", "ec2")] };

	it("lists resources with the exact dimension set and reads their data from the regional endpoint", async () => {
		const t = Math.floor(window.start / 1000);
		const { calls, fetchJson } = fakeFetch(({ init }) => {
			const target = (init.headers as Record<string, string>)["x-amz-target"];
			if (target.endsWith("GetResources")) return { ResourceTagMappingList: [{ ResourceARN: "arn:aws:ec2:eu-west-1:123456789012:instance/i-1", Tags: [{ Key: "Name", Value: "web-01" }] }] };
			if (target.endsWith("ListMetrics"))
				return {
					Metrics: [
						{ MetricName: "CPUUtilization", Dimensions: [{ Name: "InstanceId", Value: "i-1" }] },
						{ MetricName: "CPUUtilization", Dimensions: [{ Name: "InstanceId", Value: "i-1" }] },
						// Another dimension set (an Auto Scaling group): not an instance.
						{ MetricName: "CPUUtilization", Dimensions: [{ Name: "AutoScalingGroupName", Value: "asg" }] },
					],
				};
			return { MetricDataResults: [{ Id: "m0", Timestamps: [t, t + 300], Values: [10, 20] }, { Id: "m1", Timestamps: [t], Values: [1000] }] };
		});
		const result = await awsReader(config, { fetchJson, credentials: creds, budget: budget() }).read(window);
		expect(result.errors).toEqual([]);
		expect(result.resources).toEqual({ ec2: 1 });
		expect(calls.every((c) => c.url.startsWith("https://monitoring.eu-west-1.amazonaws.com/") || c.url.startsWith("https://tagging.eu-west-1.amazonaws.com/"))).toBe(true);
		const data = calls.find((c) => (c.init.headers as Record<string, string>)["x-amz-target"].endsWith("GetMetricData"))!;
		expect(data.body.MetricDataQueries).toHaveLength(4);
		expect((data.body.MetricDataQueries as { MetricStat: { Period: number } }[])[0].MetricStat.Period).toBe(300);
		const cpu = result.samples.find((s) => s.metric.name === "aws.ec2.cpu_utilization")!;
		expect(cpu.resource.name).toBe("web-01");
		expect(cpu.points).toEqual([{ t: window.start, v: 10 }, { t: window.start + 300_000, v: 20 }]);
		expect((data.init.headers as Record<string, string>).authorization).toMatch(/^AWS4-HMAC-SHA256 Credential=ASIATEST000000000000\/\d{8}\/eu-west-1\/monitoring\/aws4_request/);
	});

	it("stops at the per-service resource limit", async () => {
		const many = Array.from({ length: LIMITS.resourcesPerService + 50 }, (_, i) => ({ MetricName: "CPUUtilization", Dimensions: [{ Name: "InstanceId", Value: `i-${i}` }] }));
		const { fetchJson } = fakeFetch(({ init }) => ((init.headers as Record<string, string>)["x-amz-target"].endsWith("ListMetrics") ? { Metrics: many, NextToken: "more" } : {}));
		const found = await awsReader(config, { fetchJson, credentials: creds, budget: budget() }).discover();
		expect(found.counts.ec2).toBe(LIMITS.resourcesPerService);
	});

	it("refuses regions outside the allowlist and roles that are not IAM role ARNs", () => {
		const { fetchJson } = fakeFetch(() => ({}));
		expect(() => awsReader({ ...config, regions: ["evil.example.com#"] }, { fetchJson, credentials: creds, budget: budget() })).toThrow(/region/);
		expect(() => awsReader({ ...config, roleArn: "arn:aws:iam::123:user/x" }, { fetchJson, credentials: creds, budget: budget() })).toThrow(/role/);
	});

	it("keeps the secret key and the external ID out of failure messages", async () => {
		const { fetchJson } = fakeFetch(() => new Error(`HTTP 403: denied for ${SECRET} with ${config.externalId}`));
		const result = await awsReader({ ...config, secretAccessKey: SECRET }, { fetchJson, credentials: creds, budget: budget() }).read(window);
		expect(result.errors.length).toBeGreaterThan(0);
		expect(result.errors.join(" ")).not.toContain(SECRET);
		expect(result.errors.join(" ")).not.toContain(config.externalId);
		const failing = jest.fn(async () => {
			throw new Error(`InvalidClientTokenId ${SECRET}`);
		});
		await expect(awsReader({ ...config, secretAccessKey: SECRET }, { fetchJson, credentials: failing, budget: budget() }).test()).rejects.toThrow(/Assuming/);
		await awsReader({ ...config, secretAccessKey: SECRET }, { fetchJson, credentials: failing, budget: budget() })
			.test()
			.catch((e: Error) => expect(e.message).not.toContain(SECRET));
	});

	it("signs deterministically", () => {
		const headers = signJson({ accessKeyId: "AKIAEXAMPLE000000000", secretAccessKey: SECRET }, { host: "monitoring.us-east-1.amazonaws.com", region: "us-east-1", service: "monitoring", target: "T", body: "{}", contentType: "application/x-amz-json-1.0" }, new Date("2026-11-18T00:00:00Z"));
		expect(headers["x-amz-date"]).toBe("20261118T000000Z");
		expect(headers.authorization).not.toContain(SECRET);
	});
});

describe("Azure Monitor", () => {
	const sub = "00000000-0000-0000-0000-000000000001";
	const config = { tenantId: "00000000-0000-0000-0000-0000000000aa", clientId: "00000000-0000-0000-0000-0000000000bb", clientSecret: SECRET, subscriptions: [sub], services: [svc<AzureService>("azure", "sql")] };
	const dbId = `/subscriptions/${sub}/resourceGroups/rg/providers/Microsoft.Sql/servers/srv/databases/orders`;

	it("signs in, lists resources, skips master, does not follow a foreign nextLink, and reads one metric at a time after a 400", async () => {
		const { calls, fetchJson } = fakeFetch(({ url }) => {
			if (url.startsWith("https://login.microsoftonline.com/")) return { access_token: "tok" };
			if (url.includes("/resources?"))
				return { value: [{ id: dbId, name: "srv/orders", location: "eastus" }, { id: `/subscriptions/${sub}/resourceGroups/rg/providers/Microsoft.Sql/servers/srv/databases/master` }], nextLink: "https://attacker.example.com/next" };
			const names = new URL(url).searchParams.get("metricnames") || "";
			if (names.includes(",")) return new Error("HTTP 400: metric not supported");
			if (names === "deadlock") return new Error("HTTP 400: no");
			return { value: [{ name: { value: names }, timeseries: [{ data: [{ timeStamp: new Date(window.start).toISOString(), average: 5, total: 7, maximum: 9 }] }] }] };
		});
		const result = await azureReader(config, { fetchJson, budget: budget() }).read(window);
		expect(calls.some((c) => c.url.includes("attacker"))).toBe(false);
		expect(result.errors.join(" ")).toMatch(/nextLink|link Shield360 does not follow/i);
		expect(result.resources.sql).toBeUndefined();
		// The resource list failed on the foreign link, so nothing was read; the same run without it reads data:
		const second = fakeFetch(({ url }) => {
			if (url.startsWith("https://login.microsoftonline.com/")) return { access_token: "tok" };
			if (url.includes("/resources?")) return { value: [{ id: dbId, name: "srv/orders", location: "eastus" }] };
			const names = new URL(url).searchParams.get("metricnames") || "";
			if (names.includes(",") || names === "deadlock") return new Error("HTTP 400: no");
			return { value: [{ name: { value: names }, timeseries: [{ data: [{ timeStamp: new Date(window.start).toISOString(), average: 5, total: 7, maximum: 9 }] }] }] };
		});
		const ok = await azureReader(config, { fetchJson: second.fetchJson, budget: budget() }).read(window);
		expect(ok.resources.sql).toBe(1);
		expect(ok.samples.map((s) => s.metric.name).sort()).toEqual(["azure.sql.connection_failed", "azure.sql.connection_successful", "azure.sql.cpu_percent", "azure.sql.storage_percent"]);
		expect(ok.samples.find((s) => s.metric.name === "azure.sql.cpu_percent")!.points[0].v).toBe(5);
		expect(ok.samples.find((s) => s.metric.name === "azure.sql.storage_percent")!.points[0].v).toBe(9);
		expect(second.calls.every((c) => c.url.startsWith("https://login.microsoftonline.com/") || c.url.startsWith("https://management.azure.com/"))).toBe(true);
	});

	it("never puts the client secret in a sign-in failure", async () => {
		const { fetchJson } = fakeFetch(() => new Error(`HTTP 401: AADSTS7000215 invalid secret ${SECRET}`));
		await expect(azureReader(config, { fetchJson, budget: budget() }).test()).rejects.toThrow(/sign-in failed/);
		const result = await azureReader(config, { fetchJson, budget: budget() }).read(window);
		expect(JSON.stringify(result.errors)).not.toContain(SECRET);
	});

	it("refuses settings that are not GUIDs", () => {
		const { fetchJson } = fakeFetch(() => ({}));
		expect(() => azureReader({ ...config, subscriptions: ["../../x"] }, { fetchJson, budget: budget() })).toThrow(/subscription/);
		expect(() => azureReader({ ...config, tenantId: "evil.example.com/x" }, { fetchJson, budget: budget() })).toThrow(/tenant/);
	});
});

describe("Google Cloud Monitoring", () => {
	const key = JSON.stringify({ client_email: "shield360-metrics@acme-prod.iam.gserviceaccount.com", private_key: "-----BEGIN PRIVATE KEY-----\nMIIsecretmaterial\n-----END PRIVATE KEY-----\n", project_id: "acme-prod" });
	const config = { serviceAccountJson: key, projects: ["acme-prod"], services: [svc<GcpService>("gcp", "compute")] };

	it("queries one aligned, reduced series per resource and stamps points with their period start", async () => {
		const q = seriesQuery(svc<GcpService>("gcp", "compute"), svc<GcpService>("gcp", "compute").metrics[0], window);
		expect(q.get("filter")).toBe('metric.type = "compute.googleapis.com/instance/cpu/utilization" AND resource.type = "gce_instance"');
		expect(q.get("aggregation.alignmentPeriod")).toBe("300s");
		expect(q.getAll("aggregation.groupByFields")).toContain("resource.label.instance_id");
		const { calls, fetchJson } = fakeFetch(() => ({
			timeSeries: [{ resource: { labels: { instance_id: "1", zone: "us-central1-a" } }, metric: { labels: { instance_name: "api-1" } }, points: [{ interval: { endTime: new Date(window.start + 300_000).toISOString() }, value: { doubleValue: 0.5 } }] }],
		}));
		const result = await gcpReader(config, { fetchJson, budget: budget(), tokenFor: async () => "tok" }).read(window);
		expect(calls.every((c) => c.url.startsWith("https://monitoring.googleapis.com/v3/projects/acme-prod/timeSeries?"))).toBe(true);
		const cpu = result.samples.find((s) => s.metric.name === "gcp.compute.cpu_utilization")!;
		expect(cpu.points).toEqual([{ t: window.start, v: 0.5 }]);
		expect(cpu.resource.name).toBe("api-1");
		expect(result.resources.compute).toBe(1);
	});

	it("never echoes the key", async () => {
		expect(() => parseKey("not json MIIsecretmaterial")).toThrow(/JSON key file/);
		try {
			parseKey("not json MIIsecretmaterial");
		} catch (e) {
			expect((e as Error).message).not.toContain("MIIsecretmaterial");
		}
		const { fetchJson } = fakeFetch(() => ({}));
		const reader = gcpReader(config, {
			fetchJson,
			budget: budget(),
			tokenFor: async () => {
				throw new Error(`invalid_grant for key ${key}`);
			},
		});
		const result = await reader.read(window);
		expect(JSON.stringify(result.errors)).not.toContain("MIIsecretmaterial");
		expect(() => gcpReader({ ...config, projects: ["Bad/Project"] }, { fetchJson, budget: budget() })).toThrow(/project/);
	});
});

describe("scrub", () => {
	it("removes secrets, bearer tokens and signatures", () => {
		expect(scrub(`x ${SECRET} Bearer abc.def Signature=0123456789abcdef0123`, [SECRET])).toBe("x [redacted] Bearer [redacted] Signature=[redacted]");
	});
});
