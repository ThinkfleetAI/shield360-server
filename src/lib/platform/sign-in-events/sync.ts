import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { gatewayJson, type NetworkPolicy } from "@/lib/platform/agent-gateway/http";
import { SIGN_IN_EVENTS_TABLE } from "./table-details";
import { normalizeEntraSignIn, normalizeLocalAuthEvent } from "./normalize";
import type { SignInEvent } from "@/lib/platform/account-protection/types";

// Pulling sign-in events from identity providers and local auth into
// ClickHouse, so the account-protection baseline engine can learn patterns
// and detect anomalies across all sources.

type MicrosoftCredentials = { tenantId: string; clientId: string; clientSecret: string };
type MicrosoftOptions = { graphBase?: string; authorityBase?: string } & NetworkPolicy;

const MAX_SIGN_INS = 50_000;

async function msToken(c: MicrosoftCredentials, scope: string, o: MicrosoftOptions): Promise<string> {
	const authority = (o.authorityBase || "https://login.microsoftonline.com").replace(/\/+$/, "");
	const res = await gatewayJson<{ access_token?: string }>(
		`${authority}/${encodeURIComponent(c.tenantId)}/oauth2/v2.0/token`,
		{
			method: "POST",
			headers: { "Content-Type": "application/x-www-form-urlencoded" },
			body: new URLSearchParams({
				grant_type: "client_credentials",
				client_id: c.clientId,
				client_secret: c.clientSecret,
				scope,
			}).toString(),
		},
		o,
	);
	if (!res.access_token) throw new Error("Microsoft returned no access token for sign-in logs.");
	return res.access_token;
}

async function allPages<T>(url: string, bearer: string, o: MicrosoftOptions, max: number): Promise<T[]> {
	const out: T[] = [];
	let next: string | undefined = url;
	while (next && out.length < max) {
		const page: { value?: T[]; "@odata.nextLink"?: string } = await gatewayJson(
			next,
			{ headers: { Authorization: `Bearer ${bearer}` } },
			o,
		);
		out.push(...(page.value || []));
		next = page["@odata.nextLink"];
	}
	return out.slice(0, max);
}

export async function fetchEntraSignIns(
	creds: MicrosoftCredentials,
	opts: MicrosoftOptions,
	since: Date,
): Promise<Record<string, unknown>[]> {
	const graph = (opts.graphBase || "https://graph.microsoft.com/v1.0").replace(/\/+$/, "");
	const bearer = await msToken(creds, "https://graph.microsoft.com/.default", opts);
	const filter = `createdDateTime ge ${since.toISOString()}`;
	const url = `${graph}/auditLogs/signIns?$filter=${encodeURIComponent(filter)}&$top=999&$orderby=createdDateTime asc`;
	return allPages(url, bearer, opts, MAX_SIGN_INS);
}

const chTime = (d: Date) => d.toISOString().replace("T", " ").replace("Z", "");

async function run(query: string, tenantId: string) {
	const { err } = await dataCollector({ query }, "command", tenantId);
	if (err) throw new Error(typeof err === "string" ? err : "ClickHouse command failed");
}

async function insert(values: Record<string, unknown>[], tenantId: string) {
	if (!values.length) return;
	for (let i = 0; i < values.length; i += 5000) {
		const { err } = await dataCollector(
			{ table: SIGN_IN_EVENTS_TABLE, values: values.slice(i, i + 5000) },
			"insert",
			tenantId,
		);
		if (err) throw new Error(typeof err === "string" ? err : "ClickHouse insert failed");
	}
}

function toRow(e: SignInEvent): Record<string, unknown> {
	return {
		database_config_id: e.databaseConfigId,
		connector_id: e.connectorId,
		source: e.source,
		event_id: e.eventId,
		timestamp: chTime(e.timestamp),
		upn: e.upn,
		email: e.email,
		display_name: e.displayName,
		outcome: e.outcome,
		failure_reason: e.failureReason,
		ip_address: e.ipAddress,
		country: e.country,
		city: e.city,
		latitude: e.latitude,
		longitude: e.longitude,
		user_agent: e.userAgent,
		device_id: e.deviceId,
		device_name: e.deviceName,
		os: e.os,
		browser: e.browser,
		client_app: e.clientApp,
		is_interactive: e.isInteractive ? 1 : 0,
		mfa_satisfied: e.mfaSatisfied ? 1 : 0,
		risk_level: e.riskLevel,
		risk_detail: e.riskDetail,
		conditional_access_status: e.conditionalAccessStatus,
		is_service_account: e.isServiceAccount ? 1 : 0,
		synced_at: chTime(new Date()),
	};
}

export async function writeSignInEvents(tenantId: string, events: SignInEvent[]): Promise<number> {
	const rows = events.map(toRow);
	await insert(rows, tenantId);
	return rows.length;
}

export async function syncEntraSignIns(
	tenantId: string,
	connectorId: string,
	creds: MicrosoftCredentials,
	opts: MicrosoftOptions,
	serviceAccountUpns: Set<string>,
	since: Date,
): Promise<{ count: number }> {
	const raw = await fetchEntraSignIns(creds, opts, since);
	const events = raw.map((r) =>
		normalizeEntraSignIn(r as Parameters<typeof normalizeEntraSignIn>[0], tenantId, connectorId, serviceAccountUpns),
	);
	const count = await writeSignInEvents(tenantId, events);
	return { count };
}

/** Highest timestamp currently in the table for a given connector. */
export async function lastSignInTimestamp(tenantId: string, connectorId: string): Promise<Date> {
	const query = `SELECT max(timestamp) AS latest FROM ${SIGN_IN_EVENTS_TABLE} FINAL WHERE ${tenantPredicate(tenantId)} AND connector_id = '${esc(connectorId)}'`;
	const { data } = await dataCollector({ query }, "query", tenantId);
	const rows = Array.isArray(data) ? data : [];
	if (rows.length && rows[0] && typeof rows[0] === "object" && "latest" in rows[0]) {
		const ts = new Date(String((rows[0] as { latest: string }).latest));
		if (!Number.isNaN(ts.getTime()) && ts.getTime() > 0) return ts;
	}
	return new Date(Date.now() - 14 * 24 * 60 * 60 * 1000);
}
