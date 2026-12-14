import { normalizeLogTemplate } from "@/lib/behavior/templates";
import { assumeRole, signJson, type AwsConfig, type AwsCredentials } from "@/lib/platform/cloud-metrics/aws";
import { CLOUD_METRICS_CATEGORY, ENDPOINTS, isAwsRegion, listOf } from "@/lib/platform/cloud-metrics/catalog";
import { logGroupEntries, parseLogGroup, type LogGroupRef } from "@/lib/platform/cloud-metrics/log-groups";
import type { FetchJson } from "@/lib/platform/cloud-metrics/reader";

// SHIELD: Investigate an issue — CloudWatch Logs, read live and bounded while
// an investigation runs, never bulk-ingested.
//
// Opt-in per AWS cloud metrics connection of the project environment: the
// connection's log groups (log-groups.ts) are the only ones read, through the
// same role Shield360 already assumes with the connection's external ID (the
// role needs logs:FilterLogEvents and logs:StartQuery on those groups, and
// logs:GetQueryResults and logs:StopQuery: setup.ts awsLogsPermissionPolicy).
//
// Two reads, both built here from typed fields, never from model text:
//   filter    FilterLogEvents over at most MAX_GROUPS groups, a window of at
//             most MAX_WINDOW_MS, a quoted phrase as the filter pattern, one
//             page of at most MAX_EVENTS events
//   timeline  a Logs Insights query of fixed shape — the phrase as a string
//             literal, counts by five-minute bin — polled for at most
//             INSIGHTS_WAIT_MS, then stopped
// What comes back to the investigation is masked templates with counts and
// times (behavior/templates.ts normalizeLogTemplate: numbers, ids, emails,
// tokens and secrets become placeholders), never a raw line.

export const MAX_GROUPS = 3;
export const MAX_EVENTS = 200;
export const MAX_WINDOW_MS = 6 * 3_600_000;
export const INSIGHTS_WAIT_MS = 8_000;
export const TEMPLATE_ROWS = 15;
const POLL_MS = 1_000;

export type CloudWatchSource = { connectionId: string; name: string; config: AwsConfig; groups: LogGroupRef[] };

export type CloudWatchLogDeps = {
	fetchJson?: FetchJson;
	credentials?: (config: AwsConfig) => Promise<AwsCredentials>;
	sleep?: (ms: number) => Promise<void>;
	now?: () => Date;
};

type FilterResult = { events?: { timestamp?: number; message?: string; logStreamName?: string }[]; nextToken?: string };
type StartQueryResult = { queryId?: string };
type QueryResults = { status?: string; results?: { field?: string; value?: string }[][] };

/** The project environment's AWS connections that name log groups. */
export async function cloudWatchSources(projectId: string, environment: string): Promise<CloudWatchSource[]> {
	const prisma = (await import("@/lib/prisma")).default;
	const { connectorContext, parseObject } = await import("@/lib/platform/connectors/pull/secrets");
	const rows = await prisma.connectorInstance.findMany({
		where: { projectId, environment, category: CLOUD_METRICS_CATEGORY, type: "aws_cloudwatch" },
		orderBy: { createdAt: "asc" },
		take: 10,
	});
	const out: CloudWatchSource[] = [];
	for (const row of rows) {
		const settings = parseObject(row.settings);
		const groups = logGroupEntries(settings.logGroups)
			.map(parseLogGroup)
			.filter((g): g is LogGroupRef => !!g);
		if (!groups.length) continue;
		const c = connectorContext(row, "");
		const secretAccessKey = c.hasSecret("secretAccessKey") ? await c.secret("secretAccessKey") : "";
		out.push({
			connectionId: row.id,
			name: row.name,
			groups,
			config: {
				roleArn: String(settings.roleArn || ""),
				externalId: String(settings.externalId || ""),
				regions: listOf(settings.regions).length ? listOf(settings.regions) : ["us-east-1"],
				services: [],
				accessKeyId: String(settings.accessKeyId || "") || undefined,
				secretAccessKey: secretAccessKey || undefined,
			},
		});
	}
	return out;
}

/** A CloudWatch filter pattern for a phrase: one quoted term, quotes and backslashes dropped. */
export function filterPatternOf(phrase: string | null): string {
	if (!phrase) return "";
	const clean = phrase.replace(/["\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
	return clean ? `"${clean}"` : "";
}

/** The Logs Insights query: fixed shape, the phrase only as an escaped string literal. */
export function insightsQueryOf(phrase: string | null): string {
	const clean = (phrase ?? "").replace(/["\\]/g, " ").replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, 120);
	const filter = clean ? `| filter @message like "${clean}" ` : "";
	return `fields @timestamp ${filter}| stats count(*) as n by bin(5m) as at | sort at asc | limit 300`;
}

export type CloudWatchTemplate = { template: string; group: string; count: number; first: string; last: string };
export type CloudWatchLogSummary = {
	connection: string;
	groups: string[];
	window: { from: string; to: string };
	events: number;
	truncated: boolean;
	templates: CloudWatchTemplate[];
	timeline: { at: string; n: number }[] | null;
	timelineState: "read" | "timeout" | "failed" | "skipped";
};

/** Raw events grouped into masked templates, most frequent first. */
export function templatesOf(events: { group: string; timestamp: number; message: string }[]): CloudWatchTemplate[] {
	const byKey = new Map<string, CloudWatchTemplate & { firstMs: number; lastMs: number }>();
	for (const e of events) {
		const template = normalizeLogTemplate(e.message);
		if (!template) continue;
		const key = `${e.group}\u0000${template}`;
		const entry = byKey.get(key);
		if (entry) {
			entry.count += 1;
			entry.firstMs = Math.min(entry.firstMs, e.timestamp);
			entry.lastMs = Math.max(entry.lastMs, e.timestamp);
		} else byKey.set(key, { template, group: e.group, count: 1, first: "", last: "", firstMs: e.timestamp, lastMs: e.timestamp });
	}
	return [...byKey.values()]
		.sort((a, b) => b.count - a.count)
		.slice(0, TEMPLATE_ROWS)
		.map(({ firstMs, lastMs, ...t }) => ({ ...t, first: new Date(firstMs).toISOString(), last: new Date(lastMs).toISOString() }));
}

async function defaultFetch<T>(url: string, init: RequestInit): Promise<T> {
	const { defaultFetchJson } = await import("@/lib/platform/cloud-metrics/pull");
	return defaultFetchJson<T>(url, init);
}

export async function searchCloudWatchLogs(
	source: CloudWatchSource,
	request: { groups?: string[]; phrase: string | null; from: number; to: number },
	deps: CloudWatchLogDeps = {}
): Promise<CloudWatchLogSummary> {
	if (!/^arn:aws:iam::\d{12}:role\//.test(source.config.roleArn)) throw new Error("ROLE_NOT_SET");
	const fetchJson = deps.fetchJson ?? defaultFetch;
	const sleep = deps.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
	const now = deps.now ?? (() => new Date());
	const to = Math.min(request.to, now().getTime());
	const from = Math.max(request.from, to - MAX_WINDOW_MS);
	// Only groups the connection names: a name the model gives is matched against them, never used as is.
	const wanted = (request.groups ?? []).map((g) => g.trim()).filter(Boolean);
	const groups = (wanted.length ? source.groups.filter((g) => wanted.includes(g.name)) : source.groups).slice(0, MAX_GROUPS);
	if (!groups.length) throw new Error("NO_SUCH_GROUP");
	const creds = await (deps.credentials ?? assumeRole)(source.config);
	const call = async <T>(region: string, target: string, payload: Record<string, unknown>): Promise<T> => {
		if (!isAwsRegion(region)) throw new Error("REGION_NOT_ALLOWED");
		const url = ENDPOINTS.awsLogs(region);
		const body = JSON.stringify(payload);
		const headers = signJson(creds, { host: new URL(url).host, region, service: "logs", target: `Logs_20140328.${target}`, body, contentType: "application/x-amz-json-1.1" }, now());
		return fetchJson<T>(url, { method: "POST", headers, body });
	};
	const regionOf = (g: LogGroupRef) => g.region || source.config.regions[0] || "us-east-1";
	const pattern = filterPatternOf(request.phrase);

	const events: { group: string; timestamp: number; message: string }[] = [];
	let truncated = false;
	for (const g of groups) {
		const res = await call<FilterResult>(regionOf(g), "FilterLogEvents", {
			logGroupName: g.name,
			startTime: from,
			endTime: to,
			limit: Math.floor(MAX_EVENTS / groups.length),
			...(pattern ? { filterPattern: pattern } : {}),
		});
		if (res.nextToken) truncated = true;
		for (const e of res.events ?? []) events.push({ group: g.name, timestamp: Number(e.timestamp) || from, message: String(e.message ?? "") });
	}

	// The timeline: one Logs Insights query over the same groups (one region: the first group's).
	let timeline: { at: string; n: number }[] | null = null;
	let timelineState: CloudWatchLogSummary["timelineState"] = "skipped";
	const region = regionOf(groups[0]);
	const sameRegion = groups.filter((g) => regionOf(g) === region).map((g) => g.name);
	try {
		const started = await call<StartQueryResult>(region, "StartQuery", {
			logGroupNames: sameRegion,
			startTime: Math.floor(from / 1000),
			endTime: Math.ceil(to / 1000),
			queryString: insightsQueryOf(request.phrase),
			limit: 300,
		});
		if (started.queryId) {
			timelineState = "timeout";
			const deadline = Date.now() + INSIGHTS_WAIT_MS;
			while (Date.now() < deadline) {
				await sleep(POLL_MS);
				const r = await call<QueryResults>(region, "GetQueryResults", { queryId: started.queryId });
				if (r.status === "Complete") {
					timeline = (r.results ?? []).flatMap((row) => {
						const field = (name: string) => row.find((f) => f.field === name)?.value ?? "";
						const at = Date.parse(`${field("at").replace(" ", "T")}Z`);
						return Number.isFinite(at) ? [{ at: new Date(at).toISOString(), n: Number(field("n")) || 0 }] : [];
					});
					timelineState = "read";
					break;
				}
				if (r.status === "Failed" || r.status === "Cancelled" || r.status === "Timeout") {
					timelineState = "failed";
					break;
				}
			}
			if (timelineState === "timeout") await call(region, "StopQuery", { queryId: started.queryId }).catch(() => undefined);
		}
	} catch {
		timelineState = "failed";
	}

	return {
		connection: source.name,
		groups: groups.map((g) => g.name),
		window: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
		events: events.length,
		truncated,
		templates: templatesOf(events),
		timeline,
		timelineState,
	};
}
