import { HAS_LLM_SPAN_SQL } from "@/lib/platform/generation-health/sql";
import { COLLECTOR_SCHEMA } from "@/lib/platform/collector/schema";
import { COLLECTOR_SERVICE_NAME, COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate, isValidTenantId } from "@/lib/platform/collector/tenant";
import { DIRECTORY_USER_MAP_TABLE } from "@/lib/platform/identity/table-details";
import { isProductionEnvironment, type AppSource, type AppSpanRow } from "@/lib/usage/apps";
import type { ActivityObservation, DirectoryLink, IdentitySource } from "@/lib/usage/people";
import { isMissingTable } from "@/lib/platform/clickhouse/errors";

// SHIELD: usage metering — what one organisation's environments say about a
// month: who used AI (for lib/usage/people.ts) and which services made LLM
// calls in which deployment environment (for lib/usage/apps.ts). Names and
// counts only; nothing read here is stored but the counts the job makes of it.
//
// People come from the collector tables that record AI use — AI usage, AI
// app and site activity, AI app spans, interaction records and guard
// decisions (the AI proxy reports there) — not heartbeats or browsing, which
// say a machine is on, not that anyone used AI. A row counts only when it came
// from a device enrolled in that environment or a hosted proxy key: guard
// decisions an application's SDK reports name the application's end users,
// who are not the customer's monitored people.
//
// Every collector read carries its tenant filter (readCollector refuses one
// that does not). Traces have no tenant column: an environment's telemetry is
// its own database, and two environments that point at the same database are
// read once.

/** A reader of one environment's ClickHouse: rows, or an error to be logged. */
export type UsageQuery = <T>(sql: string, tenantId: string) => Promise<T[]>;

export type UsageEnvironment = {
	id: string;
	environment: string;
	host: string;
	port: string;
	database: string;
};

export type UsageDevice = { id: string; databaseConfigId: string; kind: string; username: string; hostname: string };

export type OrganisationMonth = {
	observations: ActivityObservation[];
	links: DirectoryLink[];
	apps: AppSource[];
	/** SHIELD: application logs — bytes of log records the applications sent, across the organisation's databases. */
	logBytes: number;
	/** Environments whose reads failed; their people or apps are missing from the month. */
	failed: string[];
};

/** The collector tables that record someone using AI. */
export const ACTIVITY_TABLES: readonly string[] = Object.freeze([
	COLLECTOR_TABLES.usage,
	COLLECTOR_TABLES.appActivity,
	COLLECTOR_TABLES.siteActivity,
	COLLECTOR_TABLES.appSpans,
	COLLECTOR_TABLES.aiInteractions,
	COLLECTOR_TABLES.guardEvents,
]);

/** Hosted AI proxy decisions are written under this collector id prefix (app/api/internal/hosted-proxy/events). */
export const HOSTED_PROXY_COLLECTOR_PREFIX = "proxykey_";

const MAX_ROWS = 100_000;

/**
 * The default traces table (lib/platform/common.ts OTEL_TRACES_TABLE_NAME; a
 * config with its own tables has the name rewritten on read). Named here so
 * this module, and its tests, do not load the session stack common.ts brings.
 */
const TRACES_TABLE = "otel_traces";

/** A time as ClickHouse reads it: the same form lib/platform/collector/queries.ts `ch` writes. */
const ch = (date: Date) => `parseDateTimeBestEffort('${date.toISOString().slice(0, 19).replace("T", " ")}')`;

function timeColumn(table: string): string {
	const schema = COLLECTOR_SCHEMA.find((s) => s.table === table);
	if (!schema) throw new Error(`Not a collector table: ${table}`);
	return schema.ttl.column;
}

export function activityQuery(table: string, tenantId: string, start: Date, end: Date): string {
	const time = timeColumn(table);
	return `SELECT collector_id, user_name, host_name FROM ${table}
		WHERE ${tenantPredicate(tenantId)} AND ${time} >= ${ch(start)} AND ${time} < ${ch(end)}
		GROUP BY collector_id, user_name, host_name LIMIT ${MAX_ROWS}`;
}

export function directoryQuery(tenantId: string): string {
	return `SELECT user_name, upn FROM ${DIRECTORY_USER_MAP_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND upn != '' LIMIT ${MAX_ROWS}`;
}

/**
 * LLM spans per service and deployment.environment. People's own tools are
 * left out: spans a collector reported (coding agents carry its id) and the
 * collector's own service. Neither marker can come from an API key: the SDK
 * ingest route takes both off (lib/platform/otlp/sdk-resource.ts), so only an
 * enrolled machine's telemetry is left out here.
 */
export function appSpansQuery(start: Date, end: Date): string {
	return `SELECT ServiceName AS service, ResourceAttributes['deployment.environment'] AS environment, count() AS calls
		FROM ${TRACES_TABLE}
		WHERE Timestamp >= ${ch(start)} AND Timestamp < ${ch(end)}
			AND ServiceName != '' AND ServiceName != '${COLLECTOR_SERVICE_NAME}'
			AND ResourceAttributes['shield360.collector.id'] = ''
			AND ${HAS_LLM_SPAN_SQL}
		GROUP BY service, environment
		LIMIT ${MAX_ROWS}`;
}

/** SHIELD: application logs — the default logs table (rewritten on read for a config with its own). */
const LOGS_TABLE = "otel_logs";

/**
 * SHIELD: application logs — the month's log volume in one database: bytes
 * of each record's message and log attributes (keys and values), the part an
 * application chose to send. Resource attributes repeat on every record and
 * are left out, as are Shield360's own collector events (its service, or a
 * collector id on the resource), which are not the customer's logs.
 */
export function logVolumeQuery(start: Date, end: Date): string {
	return `SELECT sum(length(Body) + arraySum(arrayMap(k -> length(k), mapKeys(LogAttributes))) + arraySum(arrayMap(v -> length(v), mapValues(LogAttributes)))) AS bytes
		FROM ${LOGS_TABLE}
		WHERE Timestamp >= ${ch(start)} AND Timestamp < ${ch(end)}
			AND ServiceName != '${COLLECTOR_SERVICE_NAME}'
			AND ResourceAttributes['shield360.collector.id'] = ''`;
}

/** Which source a collector id is: an enrolled device's kind, a hosted proxy key, or nothing we enrolled. */
export function sourceOf(collectorId: string, device: UsageDevice | undefined): IdentitySource | null {
	if (collectorId.startsWith(HOSTED_PROXY_COLLECTOR_PREFIX)) return "gateway";
	if (!device) return null;
	if (device.kind === "browser") return "browser";
	if (device.kind === "proxy") return "gateway";
	return "machine";
}

type ActivityRow = { collector_id: string; user_name: string; host_name: string };

/** Everything the month needs from one organisation's environments. Never throws for one environment's failure. */
export async function collectOrganisationMonth(input: {
	environments: UsageEnvironment[];
	devices: UsageDevice[];
	start: Date;
	end: Date;
	query: UsageQuery;
	onError?: (tenantId: string, err: unknown) => void;
}): Promise<OrganisationMonth> {
	const { start, end, query } = input;
	const devices = new Map(input.devices.map((d) => [d.id, d]));
	const observations: ActivityObservation[] = [];
	const links: DirectoryLink[] = [];
	const failed = new Set<string>();
	const fail = (tenantId: string, err: unknown) => {
		failed.add(tenantId);
		input.onError?.(tenantId, err);
	};

	for (const env of input.environments) {
		if (!isValidTenantId(env.id)) continue;
		for (const table of ACTIVITY_TABLES) {
			try {
				const rows = await query<ActivityRow>(activityQuery(table, env.id, start, end), env.id);
				for (const row of rows) {
					const collectorId = String(row.collector_id || "");
					const device = devices.get(collectorId);
					// A device enrolled elsewhere never speaks for this environment.
					if (device && device.databaseConfigId !== env.id) continue;
					const source = sourceOf(collectorId, device);
					if (!source) continue;
					observations.push({
						tenantId: env.id,
						source,
						deviceId: collectorId,
						// A machine row without a user name falls back to the user it enrolled as.
						userName: String(row.user_name || "") || (source === "machine" ? device?.username || "" : ""),
						hostName: String(row.host_name || "") || device?.hostname || "",
					});
				}
			} catch (err) {
				fail(env.id, err);
			}
		}
		try {
			const rows = await query<{ user_name: string; upn: string }>(directoryQuery(env.id), env.id);
			for (const row of rows) links.push({ tenantId: env.id, userName: String(row.user_name || ""), email: String(row.upn || "") });
		} catch {
			// No identity connector: no directory to match against, which is not a failure.
		}
	}

	// One read per physical database; production only when every environment reading it is.
	const databases = new Map<string, UsageEnvironment[]>();
	for (const env of input.environments) {
		if (!isValidTenantId(env.id)) continue;
		const key = `${env.host.trim().toLowerCase()}:${env.port}/${env.database}`;
		databases.set(key, [...(databases.get(key) ?? []), env]);
	}
	const apps: AppSource[] = [];
	let logBytes = 0;
	for (const envs of Array.from(databases.values())) {
		try {
			const rows = await query<{ service: string; environment: string; calls: number | string }>(appSpansQuery(start, end), envs[0].id);
			apps.push({
				configProduction: envs.every((e) => isProductionEnvironment(e.environment)),
				rows: rows.map((r): AppSpanRow => ({ service: String(r.service || ""), environment: String(r.environment || ""), calls: Number(r.calls) || 0 })),
			});
		} catch (err) {
			fail(envs[0].id, err);
		}
		// SHIELD: application logs — every environment's logs count, production or not.
		try {
			const rows = await query<{ bytes: number | string }>(logVolumeQuery(start, end), envs[0].id);
			const bytes = Number(rows[0]?.bytes);
			if (Number.isFinite(bytes) && bytes > 0) logBytes += Math.floor(bytes);
		} catch (err) {
			// A database no log has reached yet has no logs table: none sent.
			if (!isMissingTable(err)) fail(envs[0].id, err);
		}
	}
	return { observations, links, apps, logBytes, failed: Array.from(failed) };
}
