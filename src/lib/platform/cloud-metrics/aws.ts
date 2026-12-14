import { createHash, createHmac } from "crypto";
import { AWS_SERVICES, ENDPOINTS, LIMITS, PERIOD_SECONDS, isAwsRegion, type AwsService } from "./catalog";
import { accountOfRoleArn, awsResource, type CloudResource } from "./entities";
import type { Sample } from "./otlp";
import { Budget, CloudReadError, emptyResult, label, reasonOf, scrub, type CloudReader, type FetchJson, type ReadResult, type Window } from "./reader";

// SHIELD: cloud metrics — Amazon CloudWatch.
//
// Shield360 assumes a role in the customer's account (sts:AssumeRole with the
// external ID Shield360 chose for the connection), from its own identity or,
// on a self-hosted server without one, from an access key that may only
// assume that role. The role needs cloudwatch:ListMetrics,
// cloudwatch:GetMetricData and, for EC2 names, tag:GetResources.
//
// Per region and service: ListMetrics (recently active only) finds the
// resources with the service's exact dimension set, at most
// LIMITS.resourcesPerService; GetMetricData reads every metric of those at
// the 5-minute period, 500 queries a call. Requests go only to
// monitoring.<region>.amazonaws.com and tagging.<region>.amazonaws.com for a
// region in the allowlist.

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

export type AwsConfig = {
	roleArn: string;
	externalId: string;
	regions: string[];
	services: AwsService[];
	/** A key that may assume the role, for a server with no AWS identity of its own. */
	accessKeyId?: string;
	secretAccessKey?: string;
};

const sha256 = (data: string) => createHash("sha256").update(data).digest("hex");
const hmac = (key: Buffer | string, data: string) => createHmac("sha256", key).update(data).digest();

/** Signature Version 4 headers for an AWS JSON-protocol POST to `/`. */
export function signJson(
	c: AwsCredentials,
	req: { host: string; region: string; service: string; target: string; body: string; contentType: string },
	now = new Date()
): Record<string, string> {
	const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, "");
	const date = amzDate.slice(0, 8);
	const headers: Record<string, string> = {
		"content-type": req.contentType,
		host: req.host,
		"x-amz-date": amzDate,
		"x-amz-target": req.target,
		...(c.sessionToken ? { "x-amz-security-token": c.sessionToken } : {}),
	};
	const names = Object.keys(headers).sort();
	const canonical = ["POST", "/", "", ...names.map((n) => `${n}:${headers[n]}`), "", names.join(";"), sha256(req.body)].join("\n");
	const scope = `${date}/${req.region}/${req.service}/aws4_request`;
	const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, sha256(canonical)].join("\n");
	const key = hmac(hmac(hmac(hmac(`AWS4${c.secretAccessKey}`, date), req.region), req.service), "aws4_request");
	const signature = createHmac("sha256", key).update(toSign).digest("hex");
	return { ...headers, authorization: `AWS4-HMAC-SHA256 Credential=${c.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` };
}

/** Temporary credentials for the customer's role. */
export async function assumeRole(config: AwsConfig): Promise<AwsCredentials> {
	const { fromTemporaryCredentials } = await import("@aws-sdk/credential-providers");
	const region = config.regions[0] || "us-east-1";
	const provider = fromTemporaryCredentials({
		...(config.accessKeyId && config.secretAccessKey ? { masterCredentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } } : {}),
		params: { RoleArn: config.roleArn, ExternalId: config.externalId, RoleSessionName: "shield360-cloud-metrics", DurationSeconds: 900 },
		clientConfig: { region },
	});
	const c = await provider();
	return { accessKeyId: c.accessKeyId, secretAccessKey: c.secretAccessKey, sessionToken: c.sessionToken };
}

type Dimension = { Name?: string; Value?: string };
type ListMetricsResult = { Metrics?: { Namespace?: string; MetricName?: string; Dimensions?: Dimension[] }[]; NextToken?: string };
type MetricDataResult = { MetricDataResults?: { Id?: string; Timestamps?: number[]; Values?: number[]; StatusCode?: string }[]; NextToken?: string };
type TagMappings = { ResourceTagMappingList?: { ResourceARN?: string; Tags?: { Key?: string; Value?: string }[] }[]; PaginationToken?: string };

export type AwsDeps = {
	fetchJson: FetchJson;
	credentials?: (config: AwsConfig) => Promise<AwsCredentials>;
	budget: Budget;
	now?: () => Date;
};

const MAX_LIST_PAGES = 10;
const QUERIES_PER_CALL = 500;
const MAX_DATA_PAGES = 10;

export function awsReader(config: AwsConfig, deps: AwsDeps): CloudReader {
	if (!/^arn:aws:iam::\d{12}:role\//.test(config.roleArn)) throw new CloudReadError("Set the role ARN Shield360 assumes.");
	const regions = config.regions.filter(isAwsRegion).slice(0, LIMITS.regions);
	if (!regions.length) throw new CloudReadError("Choose at least one AWS region.");
	const account = accountOfRoleArn(config.roleArn);
	const secrets = [config.secretAccessKey || "", config.externalId];
	let creds: Promise<AwsCredentials> | null = null;
	const credentials = () =>
		(creds ??= (deps.credentials || assumeRole)(config).catch((error) => {
			creds = null;
			throw new CloudReadError(`Assuming ${config.roleArn} failed: ${scrub(reasonOf(error), secrets)}`);
		}));

	async function call<T>(region: string, kind: "monitoring" | "tagging", target: string, payload: Record<string, unknown>): Promise<T> {
		if (!isAwsRegion(region)) throw new CloudReadError("That region is not one Shield360 reads.");
		const url = kind === "monitoring" ? ENDPOINTS.awsMonitoring(region) : ENDPOINTS.awsTagging(region);
		const body = JSON.stringify(payload);
		const headers = signJson(
			await credentials(),
			{
				host: new URL(url).host,
				region,
				service: kind === "monitoring" ? "monitoring" : "tagging",
				target,
				body,
				contentType: kind === "monitoring" ? "application/x-amz-json-1.0" : "application/x-amz-json-1.1",
			},
			deps.now?.()
		);
		return deps.fetchJson<T>(url, { method: "POST", headers, body });
	}

	/** Resources of one service in one region: the dimension sets with recent data. */
	async function listResources(region: string, service: AwsService): Promise<Record<string, string>[]> {
		const seen = new Map<string, Record<string, string>>();
		let token: string | undefined;
		for (let page = 0; page < MAX_LIST_PAGES && seen.size < LIMITS.resourcesPerService; page++) {
			const res = await call<ListMetricsResult>(region, "monitoring", "GraniteServiceVersion20100801.ListMetrics", {
				Namespace: service.namespace,
				MetricName: service.metrics[0].source,
				RecentlyActive: "PT3H",
				...(token ? { NextToken: token } : {}),
			});
			for (const m of res.Metrics || []) {
				const dims = m.Dimensions || [];
				if (dims.length !== service.dimensions.length) continue;
				const map: Record<string, string> = {};
				for (const d of dims) if (d.Name && typeof d.Value === "string") map[d.Name] = d.Value;
				if (!service.dimensions.every((name) => map[name])) continue;
				const key = service.dimensions.map((name) => map[name]).join("\u0000");
				if (!seen.has(key) && seen.size < LIMITS.resourcesPerService) seen.set(key, map);
			}
			token = res.NextToken;
			if (!token) break;
		}
		return Array.from(seen.values());
	}

	/** EC2 Name tags, where the role may read them. */
	async function ec2Names(region: string): Promise<Map<string, string>> {
		const names = new Map<string, string>();
		let token = "";
		try {
			for (let page = 0; page < 5; page++) {
				const res = await call<TagMappings>(region, "tagging", "ResourceGroupsTaggingAPI_20170126.GetResources", {
					ResourceTypeFilters: ["ec2:instance"],
					TagFilters: [{ Key: "Name" }],
					ResourcesPerPage: 100,
					...(token ? { PaginationToken: token } : {}),
				});
				for (const item of res.ResourceTagMappingList || []) {
					const name = (item.Tags || []).find((t) => t.Key === "Name")?.Value;
					if (item.ResourceARN && name) names.set(item.ResourceARN, name);
				}
				token = res.PaginationToken || "";
				if (!token) break;
			}
		} catch {
			// Names are a nicety: without tag:GetResources instances go by their ids.
		}
		return names;
	}

	async function readRegion(region: string, window: Window, result: ReadResult): Promise<void> {
		const names = config.services.some((s) => s.id === "ec2") ? await ec2Names(region) : new Map<string, string>();
		for (const service of config.services) {
			if (deps.budget.done) {
				result.truncated = true;
				return;
			}
			try {
				const dims = await listResources(region, service);
				result.resources[service.id] = (result.resources[service.id] || 0) + dims.length;
				if (dims.length >= LIMITS.resourcesPerService) result.truncated = true;
				const resources = dims.map((d) => awsResource(service, region, account, d, names)).filter((r): r is CloudResource => !!r);
				await readData(region, service, resources, dims, window, result);
			} catch (error) {
				result.errors.push(`${label(service, region)}: ${scrub(reasonOf(error), secrets)}`);
			}
		}
	}

	async function readData(region: string, service: AwsService, resources: CloudResource[], dims: Record<string, string>[], window: Window, result: ReadResult) {
		type Q = { id: string; resource: CloudResource; metric: AwsService["metrics"][number]; dims: Record<string, string> };
		const queries: Q[] = [];
		resources.forEach((resource, i) => {
			for (const metric of service.metrics) queries.push({ id: `m${queries.length}`, resource, metric, dims: dims[i] });
		});
		for (let at = 0; at < queries.length; at += QUERIES_PER_CALL) {
			if (deps.budget.done) {
				result.truncated = true;
				return;
			}
			const batch = queries.slice(at, at + QUERIES_PER_CALL);
			const byId = new Map(batch.map((q) => [q.id, q]));
			const samples = new Map<string, Sample>();
			let token: string | undefined;
			for (let page = 0; page < MAX_DATA_PAGES; page++) {
				const res = await call<MetricDataResult>(region, "monitoring", "GraniteServiceVersion20100801.GetMetricData", {
					MetricDataQueries: batch.map((q) => ({
						Id: q.id,
						MetricStat: {
							Metric: { Namespace: service.namespace, MetricName: q.metric.source, Dimensions: service.dimensions.map((name) => ({ Name: name, Value: q.dims[name] })) },
							Period: PERIOD_SECONDS,
							Stat: q.metric.stat,
						},
						ReturnData: true,
					})),
					StartTime: Math.floor(window.start / 1000),
					EndTime: Math.floor(window.end / 1000),
					ScanBy: "TimestampAscending",
					...(token ? { NextToken: token } : {}),
				});
				for (const r of res.MetricDataResults || []) {
					const q = r.Id ? byId.get(r.Id) : undefined;
					if (!q) continue;
					const times = r.Timestamps || [];
					const values = r.Values || [];
					let sample = samples.get(q.id);
					if (!sample) {
						sample = { resource: q.resource, metric: q.metric, points: [] };
						samples.set(q.id, sample);
					}
					for (let i = 0; i < times.length && i < values.length; i++) {
						const t = Number(times[i]) * 1000;
						if (t < window.start || t >= window.end) continue;
						sample.points.push({ t, v: Number(values[i]) });
						deps.budget.points += sample.metric.hostCpu ? 2 : 1;
					}
				}
				token = res.NextToken;
				if (!token) break;
			}
			for (const s of Array.from(samples.values())) if (s.points.length) result.samples.push(s);
		}
	}

	return {
		async test() {
			const region = regions[0];
			const service = config.services[0] || AWS_SERVICES[0];
			const res = await call<ListMetricsResult>(region, "monitoring", "GraniteServiceVersion20100801.ListMetrics", { Namespace: service.namespace, RecentlyActive: "PT3H" }).catch((error) => {
				if (error instanceof CloudReadError) throw error;
				throw new CloudReadError(`CloudWatch refused ListMetrics in ${region}: ${scrub(reasonOf(error), secrets)}`);
			});
			return `account ${account}, ${region}: ${(res.Metrics || []).length}${res.NextToken ? "+" : ""} ${service.namespace} metrics`;
		},
		async discover() {
			const counts: Record<string, number> = {};
			const errors: string[] = [];
			for (const region of regions) {
				for (const service of config.services) {
					if (deps.budget.expired) return { counts, errors };
					try {
						counts[service.id] = Math.min(LIMITS.resourcesPerService * regions.length, (counts[service.id] || 0) + (await listResources(region, service)).length);
					} catch (error) {
						errors.push(`${label(service, region)}: ${scrub(reasonOf(error), secrets)}`);
					}
				}
			}
			return { counts, errors };
		},
		async read(window) {
			const result = emptyResult();
			try {
				await credentials();
			} catch (error) {
				result.errors.push(scrub(reasonOf(error), secrets));
				return result;
			}
			for (const region of regions) {
				if (deps.budget.done) {
					result.truncated = true;
					break;
				}
				await readRegion(region, window, result);
			}
			return result;
		},
	};
}
