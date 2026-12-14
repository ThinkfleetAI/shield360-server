import { ENDPOINTS, GUID, LIMITS, type AzureService } from "./catalog";
import { azureResource, type AzureResourceRow, type CloudResource } from "./entities";
import type { Point, Sample } from "./otlp";
import { Budget, CloudReadError, eachLimited, emptyResult, label, reasonOf, scrub, type CloudReader, type FetchJson, type ReadResult, type Window } from "./reader";

// SHIELD: cloud metrics — Azure Monitor.
//
// A service principal (client id and secret) with Monitoring Reader on each
// subscription. Per subscription and service: the ARM resources list
// (resourceType filter, at most LIMITS.resourcesPerService) and, per
// resource, the Azure Monitor metrics API at PT5M. A resource that refuses
// the metric list as a whole (a SQL database tier without one of them) is
// read one metric at a time. Requests go only to login.microsoftonline.com
// and management.azure.com; a nextLink elsewhere is not followed.

export type AzureConfig = { tenantId: string; clientId: string; clientSecret: string; subscriptions: string[]; services: AzureService[] };

export type AzureDeps = { fetchJson: FetchJson; budget: Budget };

const RESOURCES_API = "2021-04-01";
const METRICS_API = "2023-10-01";
const TENANT = /^([0-9a-fA-F-]{36}|[a-z0-9][a-z0-9-]{0,62}\.onmicrosoft\.com)$/;
/** A resource id the metrics URL may be built from: one subscription's, no traversal, no query. */
const RESOURCE_ID = /^\/subscriptions\/[0-9a-fA-F-]{36}\/resourceGroups\/[A-Za-z0-9._()-]{1,90}\/providers\/[A-Za-z0-9.]+\/[A-Za-z0-9._\/-]+$/;

type MetricsResponse = {
	value?: { name?: { value?: string }; timeseries?: { data?: Record<string, unknown>[] }[] }[];
};

export const azureStatKey = (stat: string) => stat.toLowerCase();

export function azureReader(config: AzureConfig, deps: AzureDeps): CloudReader {
	if (!TENANT.test(config.tenantId) || !GUID.test(config.clientId) || !config.clientSecret) throw new CloudReadError("Set the tenant id, client id and client secret.");
	const subscriptions = config.subscriptions.filter((s) => GUID.test(s)).slice(0, LIMITS.subscriptions);
	if (!subscriptions.length) throw new CloudReadError("Name at least one Azure subscription id.");
	const secrets = [config.clientSecret];
	let token: Promise<string> | null = null;

	const signIn = () =>
		(token ??= deps
			.fetchJson<{ access_token?: string }>(`${ENDPOINTS.azureLogin}/${encodeURIComponent(config.tenantId)}/oauth2/v2.0/token`, {
				method: "POST",
				headers: { "Content-Type": "application/x-www-form-urlencoded" },
				body: new URLSearchParams({ grant_type: "client_credentials", client_id: config.clientId, client_secret: config.clientSecret, scope: `${ENDPOINTS.azureManagement}/.default` }).toString(),
			})
			.then((res) => {
				if (!res.access_token) throw new Error("no access token returned");
				return res.access_token;
			})
			.catch((error) => {
				token = null;
				throw new CloudReadError(`Azure sign-in failed: ${scrub(reasonOf(error), secrets)}`);
			}));

	const get = async <T>(url: string): Promise<T> => {
		if (!url.startsWith(`${ENDPOINTS.azureManagement}/`)) throw new CloudReadError("Azure answered with a link Shield360 does not follow.");
		return deps.fetchJson<T>(url, { method: "GET", headers: { Authorization: `Bearer ${await signIn()}` } });
	};

	async function listResources(subscription: string, service: AzureService, top: number = LIMITS.resourcesPerService): Promise<CloudResource[]> {
		const out: CloudResource[] = [];
		const filter = `resourceType eq '${service.resourceType}'`;
		let url: string | undefined = `${ENDPOINTS.azureManagement}/subscriptions/${subscription}/resources?${new URLSearchParams({ $filter: filter, $top: String(Math.min(top, 1000)), "api-version": RESOURCES_API })}`;
		for (let page = 0; url && page < 10 && out.length < top; page++) {
			const res: { value?: AzureResourceRow[]; nextLink?: string } = await get(url);
			for (const row of res.value || []) {
				// The master database is the server's, not the application's.
				if (service.id === "sql" && /\/databases\/master$/i.test(String(row.id || ""))) continue;
				const r = azureResource(service, subscription, row);
				if (r && RESOURCE_ID.test(r.id) && !r.id.includes("..") && out.length < top) out.push(r);
			}
			url = res.nextLink || undefined;
		}
		return out;
	}

	const metricsUrl = (resource: CloudResource, names: string[], window: Window) =>
		`${ENDPOINTS.azureManagement}${resource.id}/providers/Microsoft.Insights/metrics?${new URLSearchParams({
			"api-version": METRICS_API,
			metricnames: names.join(","),
			aggregation: "Average,Total,Maximum",
			interval: "PT5M",
			timespan: `${new Date(window.start).toISOString()}/${new Date(window.end).toISOString()}`,
		})}`;

	function samplesOf(resource: CloudResource, service: AzureService, res: MetricsResponse, window: Window): Sample[] {
		const out: Sample[] = [];
		for (const series of res.value || []) {
			const spec = service.metrics.find((m) => m.source === series.name?.value);
			if (!spec) continue;
			const points: Point[] = [];
			for (const ts of series.timeseries || []) {
				for (const d of ts.data || []) {
					const t = Date.parse(String(d.timeStamp || ""));
					const v = d[azureStatKey(spec.stat)];
					if (!Number.isFinite(t) || typeof v !== "number" || t < window.start || t >= window.end) continue;
					points.push({ t, v });
				}
			}
			if (points.length) out.push({ resource, metric: spec, points });
		}
		return out;
	}

	async function readResource(resource: CloudResource, service: AzureService, window: Window, result: ReadResult) {
		const names = service.metrics.map((m) => m.source);
		let samples: Sample[];
		try {
			samples = samplesOf(resource, service, await get<MetricsResponse>(metricsUrl(resource, names, window)), window);
		} catch (error) {
			if (!/HTTP 400/.test(reasonOf(error))) throw error;
			samples = [];
			for (const name of names) {
				try {
					samples.push(...samplesOf(resource, service, await get<MetricsResponse>(metricsUrl(resource, [name], window)), window));
				} catch {
					// This resource does not have that metric.
				}
			}
		}
		for (const s of samples) {
			deps.budget.points += s.points.length * (s.metric.hostCpu ? 2 : 1);
			result.samples.push(s);
		}
	}

	return {
		async test() {
			await signIn();
			const service = config.services[0];
			const found = service ? await listResources(subscriptions[0], service, 5) : [];
			return `subscription ${subscriptions[0]}: signed in${service ? `, ${found.length}${found.length === 5 ? "+" : ""} ${service.resourceType}` : ""}`;
		},
		async discover() {
			const counts: Record<string, number> = {};
			const errors: string[] = [];
			for (const subscription of subscriptions) {
				for (const service of config.services) {
					if (deps.budget.expired) return { counts, errors };
					try {
						counts[service.id] = (counts[service.id] || 0) + (await listResources(subscription, service)).length;
					} catch (error) {
						errors.push(`${label(service, subscription)}: ${scrub(reasonOf(error), secrets)}`);
					}
				}
			}
			return { counts, errors };
		},
		async read(window) {
			const result = emptyResult();
			try {
				await signIn();
			} catch (error) {
				result.errors.push(scrub(reasonOf(error), secrets));
				return result;
			}
			for (const subscription of subscriptions) {
				for (const service of config.services) {
					if (deps.budget.done) {
						result.truncated = true;
						return result;
					}
					try {
						const resources = await listResources(subscription, service);
						result.resources[service.id] = (result.resources[service.id] || 0) + resources.length;
						if (resources.length >= LIMITS.resourcesPerService) result.truncated = true;
						let failed = 0;
						let reason = "";
						await eachLimited(resources, 4, async (resource) => {
							if (deps.budget.done) {
								result.truncated = true;
								return;
							}
							try {
								await readResource(resource, service, window, result);
							} catch (error) {
								failed++;
								reason ||= reasonOf(error);
							}
						});
						if (failed) result.errors.push(`${label(service, subscription)}: ${failed} of ${resources.length} resources: ${scrub(reason, secrets)}`);
					} catch (error) {
						result.errors.push(`${label(service, subscription)}: ${scrub(reasonOf(error), secrets)}`);
					}
				}
			}
			return result;
		},
	};
}
