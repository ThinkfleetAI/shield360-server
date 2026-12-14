import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import {
	OPENSHELL_ATTRS,
	OPENSHELL_CLASSES,
	OPENSHELL_DECISIONS,
	type OpenShellClass,
	type OpenShellDecision,
} from "@/lib/platform/openshell/attributes";

// SHIELD: NVIDIA OpenShell — reading sandbox decisions back from a data
// source's own otel_traces (the database is the tenant boundary; see
// lib/platform/traces/clickhouse-read.ts). Every value a caller supplies is a
// bound parameter or from a fixed list.

export type OpenShellFilters = {
	decision?: OpenShellDecision;
	cls?: OpenShellClass;
	sandbox?: string;
	destination?: string;
	/** Only policy loads and changes (openshell.config). */
	policy?: boolean;
};

export type OpenShellWindow = { start: Date; end: Date };

export type OpenShellDecisionRow = {
	time: string;
	spanName: string;
	cls: string;
	decision: string;
	severity: string;
	reason: string;
	destinationHost: string;
	destinationPort: number;
	httpMethod: string;
	/** Present only when the tenant keeps paths (content capture "full"). */
	httpPath: string;
	executable: string;
	agent: string;
	policyRule: string;
	policyEngine: string;
	policyHash: string;
	policyChanged: boolean;
	sandboxId: string;
	sandboxName: string;
	hostName: string;
	version: string;
	ocsfVersion: string;
};

export type OpenShellSummary = {
	total: number;
	allowed: number;
	denied: number;
	policyChanges: number;
	sandboxes: number;
	topDenied: { destination: string; count: number }[];
};

const TEXT = /^[^\u0000-\u001f'"\\]{1,128}$/;
const pick = <T extends string>(allowed: readonly T[], value: unknown): T | undefined =>
	typeof value === "string" && (allowed as readonly string[]).includes(value) ? (value as T) : undefined;
const text = (value: unknown): string | undefined => (typeof value === "string" && TEXT.test(value.trim()) ? value.trim() : undefined);

/** Filters from query parameters, keeping only well-formed values. */
export function parseOpenShellFilters(params: URLSearchParams): OpenShellFilters {
	return {
		decision: pick(OPENSHELL_DECISIONS, params.get("decision")),
		cls: pick(OPENSHELL_CLASSES, params.get("class")),
		sandbox: text(params.get("sandbox")),
		destination: text(params.get("destination")),
		policy: params.get("policy") === "true" ? true : undefined,
	};
}

/** The window from `start`/`end` (ISO): the last 24 hours by default, at most 90 days. */
export function parseOpenShellWindow(params: URLSearchParams): [string | null, OpenShellWindow | null] {
	const asDate = (v: string | null) => {
		if (!v) return null;
		const d = new Date(v);
		return Number.isNaN(d.getTime()) ? undefined : d;
	};
	const end = asDate(params.get("end"));
	const start = asDate(params.get("start"));
	if (end === undefined || start === undefined) return ["start and end must be dates.", null];
	const e = end ?? new Date();
	const s = start ?? new Date(e.getTime() - 86400000);
	if (s >= e) return ["The time range starts after it ends.", null];
	if (e.getTime() - s.getTime() > 90 * 86400000) return ["The time range cannot be longer than 90 days.", null];
	return [null, { start: s, end: e }];
}

const A = OPENSHELL_ATTRS;
const attr = (key: string) => `SpanAttributes['${key}']`;

/** WHERE and its parameters for a window and filters. */
export function openShellWhere(window: OpenShellWindow, f: OpenShellFilters): { where: string; params: Record<string, unknown> } {
	const params: Record<string, unknown> = {
		start: Math.floor(window.start.getTime() / 1000),
		end: Math.ceil(window.end.getTime() / 1000),
	};
	const parts = [
		"Timestamp >= toDateTime64({start:UInt64}, 9)",
		"Timestamp <= toDateTime64({end:UInt64}, 9)",
		"startsWith(SpanName, 'openshell.')",
		`ServiceName = 'openshell'`,
	];
	if (f.decision) {
		params.decision = f.decision;
		parts.push(`${attr(A.decision)} = {decision:String}`);
	}
	if (f.cls) {
		params.cls = f.cls;
		parts.push(`${attr(A.class)} = {cls:String}`);
	}
	if (f.sandbox) {
		params.sandbox = f.sandbox;
		parts.push(`(${attr(A.sandboxName)} = {sandbox:String} OR ${attr(A.sandboxId)} = {sandbox:String})`);
	}
	if (f.destination) {
		params.destination = f.destination;
		parts.push(`positionCaseInsensitive(${attr(A.destHost)}, {destination:String}) > 0`);
	}
	if (f.policy) parts.push(`SpanName = 'openshell.config'`);
	return { where: parts.join(" AND "), params };
}

const COLUMNS = [
	"toString(Timestamp) AS time",
	"SpanName AS span_name",
	`${attr(A.class)} AS cls`,
	`${attr(A.decision)} AS decision`,
	`${attr(A.severity)} AS severity`,
	`${attr(A.reason)} AS reason`,
	`${attr(A.destHost)} AS destination_host`,
	`${attr(A.destPort)} AS destination_port`,
	`${attr(A.httpMethod)} AS http_method`,
	`${attr(A.httpPath)} AS http_path`,
	`${attr(A.executable)} AS executable`,
	`${attr(A.agent)} AS agent`,
	`${attr(A.policyRule)} AS policy_rule`,
	`${attr(A.policyEngine)} AS policy_engine`,
	`${attr(A.policyHash)} AS policy_hash`,
	`${attr(A.policyChanged)} AS policy_changed`,
	`${attr(A.sandboxId)} AS sandbox_id`,
	`${attr(A.sandboxName)} AS sandbox_name`,
	"ResourceAttributes['host.name'] AS host_name",
	`${attr(A.version)} AS version`,
	`${attr(A.ocsfVersion)} AS ocsf_version`,
].join(", ");

const s = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));

export function toDecisionRow(r: Record<string, unknown>): OpenShellDecisionRow {
	const port = Number(r.destination_port);
	return {
		time: s(r.time),
		spanName: s(r.span_name),
		cls: s(r.cls),
		decision: s(r.decision),
		severity: s(r.severity),
		reason: s(r.reason),
		destinationHost: s(r.destination_host),
		destinationPort: Number.isFinite(port) ? port : 0,
		httpMethod: s(r.http_method),
		httpPath: s(r.http_path),
		executable: s(r.executable),
		agent: s(r.agent),
		policyRule: s(r.policy_rule),
		policyEngine: s(r.policy_engine),
		policyHash: s(r.policy_hash),
		policyChanged: s(r.policy_changed) === "true",
		sandboxId: s(r.sandbox_id),
		sandboxName: s(r.sandbox_name),
		hostName: s(r.host_name),
		version: s(r.version),
		ocsfVersion: s(r.ocsf_version),
	};
}

async function read(databaseConfigId: string, build: (table: string) => string, params: Record<string, unknown>): Promise<Record<string, unknown>[]> {
	const scope = await traceReadScope(databaseConfigId);
	const { data, err } = await queryScopedTracesSql(build(scope.table), scope, databaseConfigId, {
		query_params: params,
		clickhouse_settings: { max_execution_time: 30 },
	});
	if (err) throw new Error(typeof err === "string" ? err : "OpenShell decisions could not be read.");
	return (Array.isArray(data) ? data : []) as Record<string, unknown>[];
}

/** The newest decisions first. */
export async function listOpenShellDecisions(databaseConfigId: string, window: OpenShellWindow, filters: OpenShellFilters, limit = 200): Promise<OpenShellDecisionRow[]> {
	const { where, params } = openShellWhere(window, filters);
	const n = Math.max(1, Math.min(500, Math.floor(limit) || 200));
	const rows = await read(databaseConfigId, (table) => `SELECT ${COLUMNS} FROM ${table} WHERE ${where} ORDER BY Timestamp DESC LIMIT ${n}`, params);
	return rows.map(toDecisionRow);
}

/** Counts for the window and filters, and the most denied destinations. */
export async function openShellSummary(databaseConfigId: string, window: OpenShellWindow, filters: OpenShellFilters): Promise<OpenShellSummary> {
	const { where, params } = openShellWhere(window, filters);
	const [totals, top] = await Promise.all([
		read(
			databaseConfigId,
			(table) => `SELECT count() AS total,
				countIf(${attr(A.decision)} = 'allow') AS allowed,
				countIf(${attr(A.decision)} = 'deny') AS denied,
				countIf(SpanName = 'openshell.config' AND ${attr(A.policyChanged)} = 'true') AS policy_changes,
				uniqExactIf(${attr(A.sandboxId)}, ${attr(A.sandboxId)} != '') AS sandboxes
			FROM ${table} WHERE ${where}`,
			params
		),
		read(
			databaseConfigId,
			(table) => `SELECT concat(${attr(A.destHost)}, if(${attr(A.destPort)} != '', concat(':', ${attr(A.destPort)}), '')) AS destination, count() AS n
			FROM ${table} WHERE ${where} AND ${attr(A.decision)} = 'deny' AND ${attr(A.destHost)} != ''
			GROUP BY destination ORDER BY n DESC LIMIT 5`,
			params
		),
	]);
	const t = totals[0] || {};
	const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
	return {
		total: num(t.total),
		allowed: num(t.allowed),
		denied: num(t.denied),
		policyChanges: num(t.policy_changes),
		sandboxes: num(t.sandboxes),
		topDenied: top.map((r) => ({ destination: s(r.destination), count: num(r.n) })),
	};
}
