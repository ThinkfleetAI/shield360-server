import { ENDPOINTS, GCP_PROJECT, LIMITS, PERIOD_SECONDS, type GcpService, type MetricSpec } from "./catalog";
import { gcpResource, type CloudResource } from "./entities";
import type { Sample } from "./otlp";
import { Budget, CloudReadError, emptyResult, label, reasonOf, scrub, type CloudReader, type FetchJson, type ReadResult, type Window } from "./reader";

// SHIELD: cloud metrics — Google Cloud Monitoring.
//
// A service account with Monitoring Viewer (roles/monitoring.viewer) on each
// project, signed in with its key for a monitoring.read token. Per project
// and metric: one timeSeries.list, aligned to 300 s and reduced over the
// service's identity labels, so one series is one resource. Requests go only
// to monitoring.googleapis.com (and Google's token endpoint, through
// google-auth-library).

export type GcpConfig = { serviceAccountJson: string; projects: string[]; services: GcpService[] };

export type GcpDeps = { fetchJson: FetchJson; budget: Budget; tokenFor?: (account: { email: string; key: string }) => Promise<string> };

type Series = {
	metric?: { labels?: Record<string, string> };
	resource?: { labels?: Record<string, string> };
	points?: { interval?: { startTime?: string; endTime?: string }; value?: { doubleValue?: number; int64Value?: string | number } }[];
};
type SeriesPage = { timeSeries?: Series[]; nextPageToken?: string };

const MAX_PAGES = 10;

/** The parts of a key file a sign-in needs. Throws without echoing the key. */
export function parseKey(json: string): { email: string; key: string; projectId: string } {
	let parsed: Record<string, unknown>;
	try {
		parsed = JSON.parse(json);
	} catch {
		throw new CloudReadError("The service account key is not the JSON key file's contents.");
	}
	const email = String(parsed?.client_email || "");
	const key = String(parsed?.private_key || "");
	if (!/^[^@\s]+@[^@\s]+\.iam\.gserviceaccount\.com$/.test(email) || !key.includes("PRIVATE KEY")) throw new CloudReadError("The service account key needs client_email and private_key.");
	return { email, key, projectId: String(parsed.project_id || "") };
}

async function monitoringToken(account: { email: string; key: string }): Promise<string> {
	const { JWT } = await import("google-auth-library");
	const client = new JWT({ email: account.email, key: account.key, scopes: ["https://www.googleapis.com/auth/monitoring.read"] });
	const { token } = await client.getAccessToken();
	if (!token) throw new Error("no token returned");
	return token;
}

/** The timeSeries.list query for one metric of a service over a window. */
export function seriesQuery(service: GcpService, metric: MetricSpec, window: Window, headersOnly = false): URLSearchParams {
	const filter = [`metric.type = "${metric.source}"`, `resource.type = "${service.resourceType}"`, ...(metric.filter ? [metric.filter] : [])].join(" AND ");
	const params = new URLSearchParams({
		filter,
		"interval.startTime": new Date(window.start).toISOString(),
		"interval.endTime": new Date(window.end).toISOString(),
		"aggregation.alignmentPeriod": `${PERIOD_SECONDS}s`,
		"aggregation.perSeriesAligner": metric.stat,
		pageSize: "1000",
	});
	if (metric.reducer) {
		params.set("aggregation.crossSeriesReducer", metric.reducer);
		for (const field of service.identity) params.append("aggregation.groupByFields", field);
	}
	if (headersOnly) params.set("view", "HEADERS");
	return params;
}

export function gcpReader(config: GcpConfig, deps: GcpDeps): CloudReader {
	const account = parseKey(config.serviceAccountJson);
	const projects = config.projects.filter((p) => GCP_PROJECT.test(p)).slice(0, LIMITS.projects);
	if (!projects.length) throw new CloudReadError("Name at least one Google Cloud project id.");
	const secrets = [account.key, config.serviceAccountJson];
	let token: Promise<string> | null = null;
	const signIn = () =>
		(token ??= (deps.tokenFor || monitoringToken)(account).catch((error) => {
			token = null;
			throw new CloudReadError(`Google sign-in failed for ${account.email}: ${scrub(reasonOf(error), secrets)}`);
		}));

	async function* pages(project: string, params: URLSearchParams): AsyncGenerator<Series[]> {
		const base = `${ENDPOINTS.gcpMonitoring}/v3/projects/${encodeURIComponent(project)}/timeSeries`;
		let pageToken = "";
		for (let page = 0; page < MAX_PAGES; page++) {
			const query = new URLSearchParams(params);
			if (pageToken) query.set("pageToken", pageToken);
			const res = await deps.fetchJson<SeriesPage>(`${base}?${query}`, { method: "GET", headers: { Authorization: `Bearer ${await signIn()}` } });
			yield res.timeSeries || [];
			pageToken = res.nextPageToken || "";
			if (!pageToken) return;
		}
	}

	const keyOf = (r: CloudResource) => r.id;

	async function resourcesOf(project: string, service: GcpService, window: Window): Promise<Map<string, CloudResource>> {
		const found = new Map<string, CloudResource>();
		for await (const series of pages(project, seriesQuery(service, service.metrics[0], window, true))) {
			for (const s of series) {
				const r = gcpResource(service, project, s.resource?.labels || {}, s.metric?.labels || {});
				if (r && found.size < LIMITS.resourcesPerService) found.set(keyOf(r), r);
			}
			if (found.size >= LIMITS.resourcesPerService) break;
		}
		return found;
	}

	async function readService(project: string, service: GcpService, window: Window, result: ReadResult) {
		const allowed = new Set<string>();
		for (const metric of service.metrics) {
			if (deps.budget.done) {
				result.truncated = true;
				return;
			}
			for await (const series of pages(project, seriesQuery(service, metric, window))) {
				for (const s of series) {
					const r = gcpResource(service, project, s.resource?.labels || {}, s.metric?.labels || {});
					if (!r) continue;
					// The same resources for every metric, at most the limit.
					if (!allowed.has(keyOf(r))) {
						if (allowed.size >= LIMITS.resourcesPerService) {
							result.truncated = true;
							continue;
						}
						allowed.add(keyOf(r));
					}
					const sample: Sample = { resource: r, metric, points: [] };
					for (const p of s.points || []) {
						const end = Date.parse(String(p.interval?.endTime || ""));
						const raw = p.value?.doubleValue ?? p.value?.int64Value;
						const v = typeof raw === "string" ? Number(raw) : raw;
						// A point is stamped with its period's start, as CloudWatch and Azure stamp theirs.
						const t = end - PERIOD_SECONDS * 1000;
						if (!Number.isFinite(t) || typeof v !== "number" || !Number.isFinite(v) || t < window.start || t >= window.end) continue;
						sample.points.push({ t, v });
					}
					if (sample.points.length) {
						sample.points.sort((a, b) => a.t - b.t);
						deps.budget.points += sample.points.length * (metric.hostCpu ? 2 : 1);
						result.samples.push(sample);
					}
				}
				if (deps.budget.done) {
					result.truncated = true;
					break;
				}
			}
		}
		result.resources[service.id] = (result.resources[service.id] || 0) + allowed.size;
	}

	const recent = (minutes: number): Window => {
		const end = Date.now();
		return { start: end - minutes * 60_000, end };
	};

	return {
		async test() {
			await signIn();
			const service = config.services[0];
			if (!service) return `project ${projects[0]}: signed in as ${account.email}`;
			const found = await resourcesOf(projects[0], service, recent(30));
			return `project ${projects[0]}: signed in as ${account.email}, ${found.size} ${service.resourceType} with recent data`;
		},
		async discover() {
			const counts: Record<string, number> = {};
			const errors: string[] = [];
			for (const project of projects) {
				for (const service of config.services) {
					if (deps.budget.expired) return { counts, errors };
					try {
						counts[service.id] = (counts[service.id] || 0) + (await resourcesOf(project, service, recent(30))).size;
					} catch (error) {
						errors.push(`${label(service, project)}: ${scrub(reasonOf(error), secrets)}`);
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
			for (const project of projects) {
				for (const service of config.services) {
					if (deps.budget.done) {
						result.truncated = true;
						return result;
					}
					try {
						await readService(project, service, window, result);
					} catch (error) {
						result.errors.push(`${label(service, project)}: ${scrub(reasonOf(error), secrets)}`);
					}
				}
			}
			return result;
		},
	};
}
