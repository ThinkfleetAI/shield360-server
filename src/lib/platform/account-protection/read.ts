import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { SIGN_IN_EVENTS_TABLE, ACCOUNT_ANOMALIES_TABLE } from "./table-details";
import type { AnomalySeverity, AnomalyStatus, AnomalyType } from "./types";

async function query<T>(sql: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query: sql }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (Array.isArray(data) ? data : []) as T[];
}

async function run(sql: string, tenantId: string) {
	const { err } = await dataCollector({ query: sql }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

export type SignInRow = {
	event_id: string;
	timestamp: string;
	source: string;
	upn: string;
	display_name: string;
	outcome: string;
	failure_reason: string;
	ip_address: string;
	country: string;
	city: string;
	device_name: string;
	os: string;
	browser: string;
	client_app: string;
	is_service_account: number;
	risk_level: string;
};

export async function listSignInEvents(
	tenantId: string,
	opts: {
		upn?: string;
		outcome?: string;
		source?: string;
		since?: Date;
		limit?: number;
		offset?: number;
	},
): Promise<{ events: SignInRow[]; total: number }> {
	const tp = tenantPredicate(tenantId);
	const filters = [tp];
	if (opts.upn) filters.push(`upn = '${esc(opts.upn)}'`);
	if (opts.outcome) filters.push(`outcome = '${esc(opts.outcome)}'`);
	if (opts.source) filters.push(`source = '${esc(opts.source)}'`);
	if (opts.since) filters.push(`timestamp >= '${opts.since.toISOString().replace("T", " ").replace("Z", "")}'`);
	const where = filters.join(" AND ");
	const limit = Math.min(opts.limit || 50, 200);
	const offset = opts.offset || 0;

	const [rows, countRows] = await Promise.all([
		query<SignInRow>(
			`SELECT event_id, timestamp, source, upn, display_name, outcome, failure_reason,
				ip_address, country, city, device_name, os, browser, client_app,
				is_service_account, risk_level
			FROM ${SIGN_IN_EVENTS_TABLE} FINAL
			WHERE ${where}
			ORDER BY timestamp DESC
			LIMIT ${limit} OFFSET ${offset}`,
			tenantId,
		),
		query<{ c: number }>(`SELECT count() AS c FROM ${SIGN_IN_EVENTS_TABLE} FINAL WHERE ${where}`, tenantId),
	]);

	return { events: rows, total: countRows[0]?.c || 0 };
}

export type AnomalyRow = {
	anomaly_id: string;
	detected_at: string;
	upn: string;
	is_service_account: number;
	anomaly_type: string;
	severity: string;
	ip_address: string;
	country: string;
	city: string;
	description: string;
	status: string;
	failed_count: number;
	distance_km: number;
};

export async function listAnomalies(
	tenantId: string,
	opts: {
		upn?: string;
		anomalyType?: AnomalyType;
		severity?: AnomalySeverity;
		status?: AnomalyStatus;
		since?: Date;
		limit?: number;
		offset?: number;
	},
): Promise<{ anomalies: AnomalyRow[]; total: number }> {
	const tp = tenantPredicate(tenantId);
	const filters = [tp];
	if (opts.upn) filters.push(`upn = '${esc(opts.upn)}'`);
	if (opts.anomalyType) filters.push(`anomaly_type = '${esc(opts.anomalyType)}'`);
	if (opts.severity) filters.push(`severity = '${esc(opts.severity)}'`);
	if (opts.status) filters.push(`status = '${esc(opts.status)}'`);
	if (opts.since) filters.push(`detected_at >= '${opts.since.toISOString().replace("T", " ").replace("Z", "")}'`);
	const where = filters.join(" AND ");
	const limit = Math.min(opts.limit || 50, 200);
	const offset = opts.offset || 0;

	const [rows, countRows] = await Promise.all([
		query<AnomalyRow>(
			`SELECT anomaly_id, detected_at, upn, is_service_account, anomaly_type,
				severity, ip_address, country, city, description, status,
				failed_count, distance_km
			FROM ${ACCOUNT_ANOMALIES_TABLE} FINAL
			WHERE ${where}
			ORDER BY detected_at DESC
			LIMIT ${limit} OFFSET ${offset}`,
			tenantId,
		),
		query<{ c: number }>(`SELECT count() AS c FROM ${ACCOUNT_ANOMALIES_TABLE} FINAL WHERE ${where}`, tenantId),
	]);

	return { anomalies: rows, total: countRows[0]?.c || 0 };
}

export type ProtectionSummary = {
	totalAccounts: number;
	serviceAccounts: number;
	activeBaselines: number;
	learningBaselines: number;
	openAnomalies: number;
	criticalAnomalies: number;
	recentSignIns: number;
	recentFailures: number;
	anomaliesByType: { type: string; count: number }[];
	anomaliesBySeverity: { severity: string; count: number }[];
};

export async function getProtectionSummary(tenantId: string): Promise<ProtectionSummary> {
	const tp = tenantPredicate(tenantId);
	const [accounts, baselines, anomalySummary, signIns, byType, bySeverity] = await Promise.all([
		query<{ total: number; service: number }>(
			`SELECT uniq(upn) AS total, uniqIf(upn, is_service_account = 1) AS service
			FROM ${SIGN_IN_EVENTS_TABLE} FINAL WHERE ${tp}`,
			tenantId,
		),
		query<{ status: string; c: number }>(
			`SELECT status, count() AS c FROM ${ACCOUNT_ANOMALIES_TABLE} FINAL WHERE ${tp} GROUP BY status`,
			tenantId,
		).catch(() => [] as { status: string; c: number }[]),
		query<{ open: number; critical: number }>(
			`SELECT countIf(status = 'open') AS open, countIf(severity = 'critical' AND status = 'open') AS critical
			FROM ${ACCOUNT_ANOMALIES_TABLE} FINAL WHERE ${tp}`,
			tenantId,
		),
		query<{ total: number; failed: number }>(
			`SELECT count() AS total, countIf(outcome = 'failure' OR outcome = 'lockout') AS failed
			FROM ${SIGN_IN_EVENTS_TABLE} FINAL
			WHERE ${tp} AND timestamp >= now() - INTERVAL 24 HOUR`,
			tenantId,
		),
		query<{ type: string; count: number }>(
			`SELECT anomaly_type AS type, count() AS count
			FROM ${ACCOUNT_ANOMALIES_TABLE} FINAL WHERE ${tp} AND status = 'open'
			GROUP BY anomaly_type ORDER BY count DESC`,
			tenantId,
		),
		query<{ severity: string; count: number }>(
			`SELECT severity, count() AS count
			FROM ${ACCOUNT_ANOMALIES_TABLE} FINAL WHERE ${tp} AND status = 'open'
			GROUP BY severity ORDER BY count DESC`,
			tenantId,
		),
	]);

	const baselineMap = new Map(baselines.map((b) => [b.status, b.c]));

	return {
		totalAccounts: accounts[0]?.total || 0,
		serviceAccounts: accounts[0]?.service || 0,
		activeBaselines: baselineMap.get("active") || 0,
		learningBaselines: baselineMap.get("learning") || 0,
		openAnomalies: anomalySummary[0]?.open || 0,
		criticalAnomalies: anomalySummary[0]?.critical || 0,
		recentSignIns: signIns[0]?.total || 0,
		recentFailures: signIns[0]?.failed || 0,
		anomaliesByType: byType,
		anomaliesBySeverity: bySeverity,
	};
}

const VALID_RESOLUTION = new Set(["acknowledged", "false_positive", "resolved"]);

export async function resolveAnomaly(
	tenantId: string,
	anomalyId: string,
	status: AnomalyStatus,
	resolvedBy: string,
	note: string,
): Promise<void> {
	if (!VALID_RESOLUTION.has(status)) throw new Error("Invalid resolution status.");
	const now = new Date().toISOString().replace("T", " ").replace("Z", "");
	await run(
		`ALTER TABLE ${ACCOUNT_ANOMALIES_TABLE}
		UPDATE status = '${esc(status)}', resolved_by = '${esc(resolvedBy)}',
			resolved_at = '${now}', resolution_note = '${esc(note.slice(0, 500))}'
		WHERE ${tenantPredicate(tenantId)} AND anomaly_id = '${esc(anomalyId)}'`,
		tenantId,
	);
}
