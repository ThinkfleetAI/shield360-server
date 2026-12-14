import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { NOT_PROXY_HEARTBEAT_SQL } from "@/lib/platform/collector/proxy-setup";
import { consoleLog } from "@/utils/log";
import { readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { accountKey, hostKey } from "./match";
import { DIRECTORY_DEVICES_TABLE, DIRECTORY_PEOPLE_TABLE, DIRECTORY_USER_MAP_TABLE } from "./table-details";

// What the organisation's own systems say about one person or one computer,
// for their detail pages. Every fact carries its source.

export type DirectoryPersonView = {
	source: string;
	displayName: string;
	upn: string;
	email: string;
	department: string;
	jobTitle: string;
	managerName: string;
	office: string;
	employeeId: string;
	enabled: boolean;
	/** How the collector's user name was tied to this person. */
	match: string;
};

export type DirectoryDeviceView = {
	source: string;
	hostName: string;
	serial: string;
	os: string;
	osVersion: string;
	primaryUser: string;
	lastUser: string;
	lastSeen: string | null;
	compliance: string;
	health: string;
	riskLevel: string;
	riskScore: number;
	openAlerts: number;
	criticalVulns: number;
	severeVulns: number;
	apps: string[];
	syncedAt: string;
};

export type DirectoryView = { person: DirectoryPersonView | null; devices: DirectoryDeviceView[]; connected: boolean };

/** Directory reads, refused without their tenant filter — as collector reads are. */
async function read<T>(query: string, tenantId: string): Promise<T[]> {
	if (!query.includes(tenantPredicate(tenantId))) throw new Error("A directory query was about to run without its tenant filter.");
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) {
		// A tenant whose tables do not exist yet simply has nothing to show; anything else should be seen.
		if (!/UNKNOWN_TABLE|doesn't exist/i.test(String(err))) consoleLog(`Directory query failed: ${String(err).slice(0, 300)}`);
		return [];
	}
	return (Array.isArray(data) ? data : []) as T[];
}

const DEVICE_COLUMNS = `source, host_name, serial, os, os_version, primary_user, last_user, toString(last_seen) AS last_seen_text,
	compliance, health, risk_level, risk_score, open_alerts, critical_vulns, severe_vulns, apps, toString(synced_at) AS synced_text`;

type DeviceRow = Record<string, unknown>;

function toDevice(r: DeviceRow): DirectoryDeviceView {
	return {
		source: String(r.source || ""),
		hostName: String(r.host_name || ""),
		serial: String(r.serial || ""),
		os: String(r.os || ""),
		osVersion: String(r.os_version || ""),
		primaryUser: String(r.primary_user || ""),
		lastUser: String(r.last_user || ""),
		lastSeen: r.last_seen_text && r.last_seen_text !== "\\N" ? String(r.last_seen_text) : null,
		compliance: String(r.compliance || ""),
		health: String(r.health || ""),
		riskLevel: String(r.risk_level || ""),
		riskScore: Number(r.risk_score) || 0,
		openAlerts: Number(r.open_alerts) || 0,
		criticalVulns: Number(r.critical_vulns) || 0,
		severeVulns: Number(r.severe_vulns) || 0,
		apps: String(r.apps || "").split(",").filter(Boolean),
		syncedAt: String(r.synced_text || ""),
	};
}

async function connected(tenantId: string): Promise<boolean> {
	const rows = await read<{ n: number }>(
		`SELECT (SELECT count() FROM ${DIRECTORY_PEOPLE_TABLE} WHERE ${tenantPredicate(tenantId)}) + (SELECT count() FROM ${DIRECTORY_DEVICES_TABLE} WHERE ${tenantPredicate(tenantId)}) AS n`,
		tenantId
	);
	return Number(rows[0]?.n) > 0;
}

async function hostsSeen(tenantId: string, column: "user_name" | "host_name", value: string, other: "user_name" | "host_name") {
	const rows = await readCollector<{ v: string }>(
		`SELECT DISTINCT ${other} AS v FROM ${COLLECTOR_TABLES.heartbeats}
		WHERE ${tenantPredicate(tenantId)} AND ${column} = '${esc(value)}' AND ${NOT_PROXY_HEARTBEAT_SQL} AND timestamp >= now() - INTERVAL 90 DAY LIMIT 100`, // SHIELD: not AI proxies
		tenantId
	).catch(() => []);
	return rows.map((r) => r.v).filter(Boolean);
}

export async function directoryForPerson(tenantId: string, userName: string): Promise<DirectoryView> {
	if (!(await connected(tenantId))) return { person: null, devices: [], connected: false };
	const [mapped] = await read<Record<string, string>>(
		`SELECT connector_id, external_id, match_method FROM ${DIRECTORY_USER_MAP_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND user_name = '${esc(userName)}' LIMIT 1`,
		tenantId
	);
	let person: DirectoryPersonView | null = null;
	if (mapped) {
		const [p] = await read<Record<string, unknown>>(
			`SELECT source, display_name, upn, email, department, job_title, manager_name, office, employee_id, enabled
			FROM ${DIRECTORY_PEOPLE_TABLE} FINAL
			WHERE ${tenantPredicate(tenantId)} AND connector_id = '${esc(mapped.connector_id)}' AND external_id = '${esc(mapped.external_id)}' LIMIT 1`,
			tenantId
		);
		if (p) {
			person = {
				source: String(p.source || ""),
				displayName: String(p.display_name || ""),
				upn: String(p.upn || ""),
				email: String(p.email || ""),
				department: String(p.department || ""),
				jobTitle: String(p.job_title || ""),
				managerName: String(p.manager_name || ""),
				office: String(p.office || ""),
				employeeId: String(p.employee_id || ""),
				enabled: Number(p.enabled) !== 0,
				match: String(mapped.match_method || ""),
			};
		}
	}
	// Their computers: where the collector saw them, and what the directory says they own.
	const hostKeys = (await hostsSeen(tenantId, "user_name", userName, "host_name")).map(hostKey);
	const owners = [person?.upn, person?.email].filter(Boolean).map((v) => `'${esc(String(v).toLowerCase())}'`);
	const conditions = [
		hostKeys.length ? `host_key IN (${hostKeys.map((h) => `'${esc(h)}'`).join(", ")})` : "",
		owners.length ? `lower(primary_user) IN (${owners.join(", ")})` : "",
	].filter(Boolean);
	const devices = conditions.length
		? (await read<DeviceRow>(`SELECT ${DEVICE_COLUMNS} FROM ${DIRECTORY_DEVICES_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND (${conditions.join(" OR ")}) LIMIT 50`, tenantId)).map(toDevice)
		: [];
	return { person, devices, connected: true };
}

export async function directoryForComputer(tenantId: string, hostName: string): Promise<DirectoryView & { owner: DirectoryPersonView | null }> {
	if (!(await connected(tenantId))) return { person: null, owner: null, devices: [], connected: false };
	const devices = (
		await read<DeviceRow>(`SELECT ${DEVICE_COLUMNS} FROM ${DIRECTORY_DEVICES_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND host_key = '${esc(hostKey(hostName))}' LIMIT 20`, tenantId)
	).map(toDevice);
	// Its owner, as Intune records them.
	const ownerId = devices.map((d) => d.primaryUser).find(Boolean);
	let owner: DirectoryPersonView | null = null;
	if (ownerId) {
		const key = esc(accountKey(ownerId));
		const [p] = await read<Record<string, unknown>>(
			`SELECT source, display_name, upn, email, department, job_title, manager_name, office, employee_id, enabled
			FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND (lower(upn) = '${key}' OR lower(email) = '${key}') LIMIT 1`,
			tenantId
		);
		if (p) {
			owner = {
				source: String(p.source || ""),
				displayName: String(p.display_name || ""),
				upn: String(p.upn || ""),
				email: String(p.email || ""),
				department: String(p.department || ""),
				jobTitle: String(p.job_title || ""),
				managerName: String(p.manager_name || ""),
				office: String(p.office || ""),
				employeeId: String(p.employee_id || ""),
				enabled: Number(p.enabled) !== 0,
				match: "owner",
			};
		}
	}
	return { person: null, owner, devices, connected: true };
}

/** Department of each collector user the directory knows, for reports. */
/** SHIELD: each mapped user's department and display name, for screens that list people by name. */
export async function directoryByUser(tenantId: string): Promise<Map<string, { department: string; displayName: string; upn?: string }>> {
	const rows = await read<{ user_name: string; department: string; display_name: string; upn?: string }>(
		`SELECT user_name, department, display_name, upn FROM ${DIRECTORY_USER_MAP_TABLE} FINAL WHERE ${tenantPredicate(tenantId)}`,
		tenantId
	);
	// SHIELD: the sign-in name (usually the email) too, so a person named by email elsewhere is the same person.
	return new Map(rows.map((r) => [String(r.user_name), { department: String(r.department || ""), displayName: String(r.display_name || ""), upn: String(r.upn || "") }]));
}

export async function departmentsByUser(tenantId: string): Promise<Map<string, string>> {
	const rows = await read<{ user_name: string; department: string }>(
		`SELECT user_name, department FROM ${DIRECTORY_USER_MAP_TABLE} FINAL WHERE ${tenantPredicate(tenantId)}`,
		tenantId
	);
	return new Map(rows.map((r) => [String(r.user_name), String(r.department || "")]));
}
