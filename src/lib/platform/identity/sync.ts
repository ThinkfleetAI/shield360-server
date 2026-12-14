import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { NOT_PROXY_HEARTBEAT_SQL } from "@/lib/platform/collector/proxy-setup";
import { connectorContext } from "@/lib/platform/connectors/pull/secrets";
import { SyncOutcome, tenantsOf } from "@/lib/platform/connectors/pull/schedule";
import { readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { hostKey, matchUsers } from "./match";
import { syncDatadog } from "./sources/datadog";
import { syncDefender, syncEntra } from "./sources/microsoft";
import { syncFalcon } from "./sources/crowdstrike";
import { syncRapid7 } from "./sources/rapid7";
import { syncGoogleWorkspace } from "./sources/google-workspace";
import { syncJamf, syncKandji, syncSentinelOne } from "./sources/mdm";
import { syncOkta } from "./sources/okta";
import { DIRECTORY_DEVICES_TABLE, DIRECTORY_PEOPLE_TABLE, DIRECTORY_USER_MAP_TABLE } from "./table-details";
import { IdentitySourceError, SyncResult } from "./types";

// Pulling identity and security connectors into each tenant's ClickHouse.
//
// A connector belongs to a project and environment; it writes to every tenant
// (database config) of that pair and no other. Each run replaces the
// connector's rows, then works out again which directory person each
// collector user is. Runs on a schedule (per connector: hourly, 6-hourly or
// daily) and on demand from the Connectors page.

export type IdentityRow = {
	id: string;
	type: string;
	name: string;
	projectId: string | null;
	environment: string;
	settings: string;
	secretRef: string | null;
	metadata: string;
};

const CONNECTOR_ID = /^identity:[A-Za-z0-9-]{1,64}$/;

/** Reads the source. Vault references resolve in `vaultTenant`. */
export async function fetchSource(row: IdentityRow, vaultTenant: string): Promise<SyncResult> {
	const c = connectorContext(row, vaultTenant);
	const s = c.settings;
	const text = c.text;
	const secretOf = c.secret;
	const network = c.network;
	const microsoft = async () => ({
		tenantId: String(s.tenantId || ""),
		clientId: String(s.clientId || ""),
		clientSecret: await secretOf("clientSecret"),
	});
	switch (row.type) {
		case "entra_id":
			return syncEntra(await microsoft(), {
				graphBase: text("graphBase"),
				authorityBase: text("authorityBase"),
				includeIntune: s.includeIntune !== false,
				...network,
			});
		case "defender_endpoint":
			return syncDefender(await microsoft(), { defenderBase: text("defenderBase"), authorityBase: text("authorityBase"), ...network });
		case "crowdstrike":
			return syncFalcon(
				{ clientId: String(s.clientId || ""), clientSecret: await secretOf("clientSecret") },
				{ cloud: text("cloud"), apiBase: text("apiBase"), ...network }
			);
		case "rapid7_insightvm":
			return syncRapid7(await secretOf("apiKey"), { region: text("region"), apiBase: text("apiBase"), ...network });
		case "datadog":
			return syncDatadog(
				{ apiKey: await secretOf("apiKey"), appKey: await secretOf("appKey") },
				{ site: text("site"), apiBase: text("apiBase"), ...network }
			);
		case "okta":
			return syncOkta(String(s.orgUrl || ""), await secretOf("apiToken"), network);
		case "google_workspace":
			return syncGoogleWorkspace(await secretOf("serviceAccountJson"), String(s.adminEmail || ""), { apiBase: text("apiBase"), ...network });
		case "jamf":
			return syncJamf(String(s.instanceUrl || ""), String(s.clientId || ""), await secretOf("clientSecret"), network);
		case "kandji":
			return syncKandji(String(s.apiUrl || ""), await secretOf("apiToken"), network);
		case "sentinelone":
			return syncSentinelOne(String(s.consoleUrl || ""), await secretOf("apiToken"), network);
		default:
			throw new IdentitySourceError(`Unknown connector type ${row.type}.`);
	}
}

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

function toChTime(value: string | null): string | null {
	if (!value) return null;
	const date = new Date(value);
	return Number.isNaN(date.getTime()) ? null : chTime(date);
}

async function run(query: string, tenantId: string) {
	const { err } = await dataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(table: string, values: Record<string, unknown>[], tenantId: string) {
	if (!values.length) return;
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector({ table, values: values.slice(i, i + 5000) }, "insert", tenantId);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

/** Replaces a connector's people and devices in one tenant. */
async function writeTenant(tenantId: string, row: IdentityRow, result: SyncResult, syncedAt: Date) {
	const at = chTime(syncedAt);
	await insert(
		DIRECTORY_PEOPLE_TABLE,
		result.people.map((p) => ({
			database_config_id: tenantId,
			connector_id: row.id,
			source: row.type,
			external_id: p.externalId,
			upn: p.upn,
			email: p.email,
			account_name: p.accountName,
			display_name: p.displayName,
			department: p.department,
			job_title: p.jobTitle,
			manager_name: p.managerName,
			manager_upn: p.managerUpn,
			office: p.office,
			employee_id: p.employeeId,
			enabled: p.enabled ? 1 : 0,
			synced_at: at,
		})),
		tenantId
	);
	await insert(
		DIRECTORY_DEVICES_TABLE,
		result.devices.map((d) => ({
			database_config_id: tenantId,
			connector_id: row.id,
			source: row.type,
			external_id: d.externalId,
			host_key: hostKey(d.hostName),
			host_name: d.hostName,
			serial: d.serial,
			os: d.os,
			os_version: d.osVersion,
			primary_user: d.primaryUser,
			last_user: d.lastUser,
			last_seen: toChTime(d.lastSeen),
			compliance: d.compliance,
			health: d.health,
			risk_level: d.riskLevel,
			risk_score: d.riskScore,
			open_alerts: d.openAlerts,
			critical_vulns: d.criticalVulns,
			severe_vulns: d.severeVulns,
			apps: d.apps.join(","),
			synced_at: at,
		})),
		tenantId
	);
	// What the source no longer lists goes: the person left, the laptop was retired.
	for (const table of [DIRECTORY_PEOPLE_TABLE, DIRECTORY_DEVICES_TABLE]) {
		await run(`DELETE FROM ${table} WHERE ${tenantPredicate(tenantId)} AND connector_id = '${esc(row.id)}' AND synced_at < '${at}'`, tenantId);
	}
}

type PersonRow = {
	connector_id: string;
	source: string;
	external_id: string;
	upn: string;
	email: string;
	account_name: string;
	display_name: string;
	department: string;
	job_title: string;
	manager_name: string;
};

/** Works out again which directory person each collector user is, for one tenant. */
export async function rebuildUserMap(tenantId: string): Promise<{ users: number; matched: number }> {
	const [people, devices, seen] = await Promise.all([
		readTable<PersonRow>(
			`SELECT connector_id, source, external_id, upn, email, account_name, display_name, department, job_title, manager_name
			FROM ${DIRECTORY_PEOPLE_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND enabled = 1`,
			tenantId
		),
		readTable<{ host_key: string; primary_user: string; last_user: string }>(
			`SELECT host_key, primary_user, last_user FROM ${DIRECTORY_DEVICES_TABLE} FINAL WHERE ${tenantPredicate(tenantId)}`,
			tenantId
		),
		readCollector<{ user_name: string; hosts: string[] }>(
			`SELECT user_name, groupUniqArray(100)(host_name) AS hosts
			FROM ${COLLECTOR_TABLES.heartbeats}
			WHERE ${tenantPredicate(tenantId)} AND timestamp >= now() - INTERVAL 90 DAY AND user_name != '' AND ${NOT_PROXY_HEARTBEAT_SQL}
			GROUP BY user_name LIMIT 100000`, // SHIELD: not AI proxies
			tenantId
		).catch(() => []),
	]);
	const hostsByUser = new Map(seen.map((r) => [r.user_name, r.hosts || []]));
	const matches = matchUsers(
		seen.map((r) => r.user_name),
		hostsByUser,
		people.map((p) => ({ ...p, connectorId: p.connector_id, externalId: p.external_id, accountName: p.account_name })),
		devices.map((d) => ({ hostKey: d.host_key, primaryUser: d.primary_user, lastUser: d.last_user }))
	);
	const at = chTime(new Date());
	await insert(
		DIRECTORY_USER_MAP_TABLE,
		Array.from(matches.entries()).map(([userName, { person, method }]) => ({
			database_config_id: tenantId,
			user_name: userName,
			connector_id: person.connector_id,
			external_id: person.external_id,
			upn: person.upn || person.email,
			display_name: person.display_name,
			department: person.department,
			job_title: person.job_title,
			manager_name: person.manager_name,
			match_method: method,
			synced_at: at,
		})),
		tenantId
	);
	await run(`DELETE FROM ${DIRECTORY_USER_MAP_TABLE} WHERE ${tenantPredicate(tenantId)} AND synced_at < '${at}'`, tenantId);
	return { users: seen.length, matched: matches.size };
}

async function readTable<T>(query: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse query failed");
	return (Array.isArray(data) ? data : []) as T[];
}


/** One full sync of one connector into every tenant it serves. */
/** One full sync of one connector into every tenant it serves. Recording the outcome is the scheduler's. */
export async function syncIdentityConnector(row: IdentityRow): Promise<SyncOutcome> {
	if (!CONNECTOR_ID.test(row.id)) return { ok: false, message: "Not an identity connector." };
	const tenants = await tenantsOf(row);
	if (!tenants.length) return { ok: false, message: `No database in ${row.environment} to write to.` };
	const syncedAt = new Date();
	const result = await fetchSource(row, tenants[0]);
	let users = 0;
	let matched = 0;
	for (const tenant of tenants) {
		await writeTenant(tenant, row, result, syncedAt);
		const map = await rebuildUserMap(tenant);
		users += map.users;
		matched += map.matched;
	}
	const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
	const parts = [
		result.people.length ? count(result.people.length, "person", "people") : "",
		result.devices.length || !result.people.length ? count(result.devices.length, "device", "devices") : "",
	].filter(Boolean);
	const message = `Synced ${parts.join(" and ")}. ${matched} of ${count(users, "person", "people")} Shield360 sees ${matched === 1 ? "is" : "are"} matched to the directory.`;
	return { ok: true, message, people: result.people.length, devices: result.devices.length, matched, users };
}

/** Removes a connector's people and devices from every tenant it wrote to. */
export async function deleteConnectorDirectory(row: IdentityRow) {
	if (!CONNECTOR_ID.test(row.id)) return;
	for (const tenant of await tenantsOf(row)) {
		for (const table of [DIRECTORY_PEOPLE_TABLE, DIRECTORY_DEVICES_TABLE]) {
			await run(`DELETE FROM ${table} WHERE ${tenantPredicate(tenant)} AND connector_id = '${esc(row.id)}'`, tenant).catch(() => undefined);
		}
		await rebuildUserMap(tenant).catch(() => undefined);
	}
}
