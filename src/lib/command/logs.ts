import { DEFAULT_LOGS_TABLE } from "@/lib/platform/clickhouse/endpoint";
import { logDetailHref } from "@/lib/platform/logs/links";
import { maskText } from "@/lib/platform/retention/sensitive";
import { redactSecretsForStorage } from "@/lib/platform/retention/content-fields";
import type { TrafficSource } from "@/lib/platform/traffic/organisation";
import { COMMAND_LIMITS, eachProject, may, projectStatus, type CommandProject } from "@/lib/command/projects";
import { readConfig, ReadLimiter, type ReadContext } from "@/lib/command/clickhouse";
import {
	COMMAND_WINDOWS,
	type CommandActivitySection,
	type CommandLogItem,
	type CommandLogs,
	type CommandSeverity,
	type CommandWindow,
} from "@/lib/command/shared";

// SHIELD: Command — the latest log records across the organization, at or
// above a severity, for the projects the caller may read.
//
// One query per environment, read straight from the listed config on its
// reader login (lib/command/clickhouse.ts) — never through the session-pinned
// Logs read path, which resolves only the current project's config. Only
// where the caller's role in that project allows the Logs page (logs.read).
// Each query is bounded by the window and a row limit; the message is cut
// short and kept to one line, after secrets (ingest's own patterns) and
// sensitive values (personal data, keys, cards) are masked: ingest redaction
// does not cover external or older records, and this view reaches further
// than one project's Logs page. A project whose logs live in an external
// telemetry source (not its ClickHouse database) shows none here.

export const LOG_LIMITS = {
	/** Records read per environment. */
	perSource: 25,
	/** Records returned. */
	items: 50,
	/** Characters of the message returned. */
	messageChars: 240,
	/** Characters read and masked before the cut, so a value running past it is masked whole. */
	scanChars: 1024,
} as const;

/** Who may see a project's logs: the Logs page's permission. */
export const LOGS_ACCESS = "logs.read";

export type CommandLogSeverity = CommandLogs["severity"];
export const COMMAND_LOG_SEVERITIES: readonly CommandLogSeverity[] = ["all", "warning", "critical"];
export const isCommandLogSeverity = (value: unknown): value is CommandLogSeverity =>
	typeof value === "string" && (COMMAND_LOG_SEVERITIES as readonly string[]).includes(value);

const LOGS_SECTIONS: CommandActivitySection[] = ["logs"];

// OpenTelemetry severity numbers: WARN 13–16, ERROR 17–20, FATAL 21–24. Logs
// that send only a text level are matched on it.
const CRITICAL_SQL = `(SeverityNumber >= 17 OR upper(SeverityText) IN ('ERROR', 'FATAL', 'CRITICAL', 'ALERT', 'EMERGENCY', 'PANIC'))`;
const WARNING_SQL = `(SeverityNumber >= 13 OR upper(SeverityText) IN ('WARN', 'WARNING', 'ERROR', 'FATAL', 'CRITICAL', 'ALERT', 'EMERGENCY', 'PANIC'))`;

/** One environment's latest records. The severity names one of three fixed predicates; the rest is bound. */
export function recentLogsQuery(severity: CommandLogSeverity): string {
	const level = severity === "critical" ? `AND ${CRITICAL_SQL}` : severity === "warning" ? `AND ${WARNING_SQL}` : "";
	return `
		SELECT
			toString(cityHash64(toString(Timestamp), TraceId, SpanId, SeverityText, Body)) AS row_id,
			toUnixTimestamp64Milli(Timestamp) AS ts_ms,
			ServiceName AS service,
			SeverityText AS level,
			if(${CRITICAL_SQL}, 'critical', if(${WARNING_SQL}, 'warning', 'info')) AS severity,
			TraceId AS trace_id,
			substring(Body, 1, ${LOG_LIMITS.scanChars}) AS message
		FROM ${DEFAULT_LOGS_TABLE}
		WHERE TimestampTime >= toDateTime({since:UInt32}) ${level}
		ORDER BY Timestamp DESC
		LIMIT ${LOG_LIMITS.perSource + 1}
	`;
}

type Row = Record<string, unknown>;
type SourceRows = { source: TrafficSource; rows: Row[] };
const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
/** One line, secrets and sensitive values masked, then cut: masking first means no half value survives the cut. */
export function safeMessage(raw: string): string {
	const line = raw.slice(0, LOG_LIMITS.scanChars).replace(/\s+/g, " ").trim();
	return maskText(redactSecretsForStorage(line)).slice(0, LOG_LIMITS.messageChars);
}

const severityOf = (value: string): CommandSeverity => (value === "critical" || value === "warning" ? value : "info");

async function readProject(project: CommandProject, severity: CommandLogSeverity, since: Date, context: ReadContext): Promise<SourceRows[]> {
	if (!may(project, LOGS_ACCESS)) return [];
	const query = recentLogsQuery(severity);
	const params = { since: Math.floor(since.getTime() / 1000) };
	return Promise.all(project.sources.map(async (source) => ({ source, rows: await readConfig(source, query, context, { params }) })));
}

export function mergeLogs(outcomes: { project: CommandProject; reads: SourceRows[] | null }[]): { items: CommandLogItem[]; truncated: boolean } {
	const items: CommandLogItem[] = [];
	let truncated = false;
	for (const { project, reads } of outcomes) {
		for (const { source, rows } of reads || []) {
			if (rows.length > LOG_LIMITS.perSource) truncated = true;
			for (const row of rows.slice(0, LOG_LIMITS.perSource)) {
				const rowId = str(row.row_id).replace(/[^0-9]/g, "");
				const ms = Number(row.ts_ms);
				if (!rowId || !Number.isFinite(ms) || ms <= 0) continue;
				const at = new Date(ms).toISOString();
				const app = str(row.service);
				const traceId = str(row.trace_id);
				items.push({
					id: `${source.id}/${rowId}`,
					projectId: project.projectId,
					projectName: project.projectName,
					databaseConfigId: source.id,
					environment: source.environment,
					app,
					at,
					severity: severityOf(str(row.severity)),
					level: str(row.level).slice(0, 32),
					message: safeMessage(str(row.message)),
					link: logDetailHref(rowId, { Timestamp: at, ServiceName: app, TraceId: traceId }, "/command"),
				});
			}
		}
	}
	items.sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
	return { items: items.slice(0, LOG_LIMITS.items), truncated: truncated || items.length > LOG_LIMITS.items };
}

export async function getCommandLogs(params: {
	projects: CommandProject[];
	window: CommandWindow;
	severity: CommandLogSeverity;
	now?: Date;
	limits?: { parallel: number; projectTimeoutMs: number };
	limiter?: ReadLimiter;
}): Promise<CommandLogs> {
	const now = params.now ?? new Date();
	const since = new Date(now.getTime() - COMMAND_WINDOWS[params.window]);
	const limiter = params.limiter ?? new ReadLimiter();
	const outcomes = await eachProject(
		params.projects,
		(project, signal) => readProject(project, params.severity, since, { signal, limiter }),
		params.limits ?? COMMAND_LIMITS
	);
	return {
		window: params.window,
		generatedAt: now.toISOString(),
		severity: params.severity,
		...mergeLogs(outcomes.map((o) => ({ project: o.project, reads: o.ok ? o.value : null }))),
		visible: params.projects.some((p) => may(p, LOGS_ACCESS)),
		projects: outcomes.map((o) => projectStatus(o, may(o.project, LOGS_ACCESS) ? [] : LOGS_SECTIONS)),
	};
}
