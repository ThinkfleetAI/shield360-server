import { escapeClickHouseString as esc } from "@/lib/clickhouse-escape";
import { dataCollector } from "@/lib/platform/common";
import { NOT_PROXY_HEARTBEAT_SQL } from "@/lib/platform/collector/proxy-setup";
import { getCollectorSpend } from "@/lib/platform/collector/cost";
import { ch, readCollector, Window } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { hostKey } from "@/lib/platform/identity/match";
import { DIRECTORY_DEVICES_TABLE, DIRECTORY_USER_MAP_TABLE } from "@/lib/platform/identity/table-details";

// Everyone (or every computer) the collector saw in a window, with what they
// did — for the People and Computers pages under Visibility, where you pick
// whom to look at.

export type RosterKind = "person" | "computer";

export type RosterRow = {
	name: string;
	/** From the directory, when connected and matched. */
	displayName: string;
	department: string;
	jobTitle: string;
	/** Computers a person used, or people who used a computer. */
	related: string[];
	os: string;
	activeHours: number;
	responses: number;
	tokens: number;
	tools: string[];
	models: string[];
	/** Usage at list API rates. */
	spend: number;
	lastSeen: string;
	/** Computers: the worst risk any security tool reports, and open alerts. */
	riskLevel: string;
	openAlerts: number;
};

const RISK_ORDER = ["", "none", "low", "medium", "high", "critical"];

async function optional<T>(query: string, tenantId: string): Promise<T[]> {
	const { data, err } = await dataCollector({ query }, "query", tenantId);
	return !err && Array.isArray(data) ? (data as T[]) : [];
}

export async function listRoster(tenantId: string, window: Window, kind: RosterKind): Promise<RosterRow[]> {
	const t = tenantPredicate(tenantId);
	const range = `${t} AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}`;
	const key = kind === "person" ? "user_name" : "host_name";
	const other = kind === "person" ? "host_name" : "user_name";

	const [seen, activity, usage, spend] = await Promise.all([
		readCollector<{ k: string; related: string[]; os: string; last_seen: string }>(
			`SELECT ${key} AS k, groupUniqArray(20)(${other}) AS related, any(os_type) AS os, toString(max(timestamp)) AS last_seen
			FROM ${COLLECTOR_TABLES.heartbeats} WHERE ${range} AND ${key} != '' AND ${NOT_PROXY_HEARTBEAT_SQL} GROUP BY k`, // SHIELD: not AI proxies
			tenantId
		),
		readCollector<{ k: string; hours: number }>(
			`SELECT ${key} AS k, sum(seconds) / 3600 AS hours FROM ${COLLECTOR_TABLES.appActivity} FINAL WHERE ${range} AND ${key} != '' GROUP BY k`,
			tenantId
		),
		readCollector<{ k: string; responses: number; tokens: number; tools: string[]; models: string[] }>(
			`SELECT ${key} AS k, count() AS responses, sum(input_tokens + output_tokens) AS tokens,
				groupUniqArray(10)(tool) AS tools, groupUniqArrayIf(10)(model, model != '') AS models
			FROM ${COLLECTOR_TABLES.usage} FINAL WHERE ${range} AND ${key} != '' GROUP BY k`,
			tenantId
		),
		getCollectorSpend(window, tenantId, kind === "person" ? "user" : "machine").catch(() => null),
	]);

	const rows = new Map<string, RosterRow>();
	const row = (name: string) => {
		let r = rows.get(name);
		if (!r) {
			r = { name, displayName: "", department: "", jobTitle: "", related: [], os: "", activeHours: 0, responses: 0, tokens: 0, tools: [], models: [], spend: 0, lastSeen: "", riskLevel: "", openAlerts: 0 };
			rows.set(name, r);
		}
		return r;
	};
	for (const s of seen) Object.assign(row(s.k), { related: (s.related || []).filter(Boolean), os: s.os || "", lastSeen: s.last_seen || "" });
	for (const a of activity) row(a.k).activeHours = Number(a.hours) || 0;
	for (const u of usage) {
		Object.assign(row(u.k), { responses: Number(u.responses) || 0, tokens: Number(u.tokens) || 0, tools: (u.tools || []).filter(Boolean), models: (u.models || []).filter(Boolean) });
	}
	for (const g of spend?.groups || []) {
		if (!g.label) continue;
		row(g.label).spend += g.apiEquivalentCost || 0;
	}

	// Directory details, when a directory is connected.
	if (kind === "person" && rows.size) {
		const names = Array.from(rows.keys()).map((n) => `'${esc(n)}'`).join(", ");
		const people = await optional<{ user_name: string; display_name: string; department: string; job_title: string }>(
			`SELECT user_name, display_name, department, job_title FROM ${DIRECTORY_USER_MAP_TABLE} FINAL WHERE ${t} AND user_name IN (${names})`,
			tenantId
		);
		for (const p of people) Object.assign(row(p.user_name), { displayName: p.display_name, department: p.department, jobTitle: p.job_title });
	}
	if (kind === "computer" && rows.size) {
		const keys = Array.from(new Set(Array.from(rows.keys()).map(hostKey))).map((k) => `'${esc(k)}'`).join(", ");
		const devices = await optional<{ host_key: string; risk: string[]; alerts: number }>(
			`SELECT host_key, groupUniqArray(risk_level) AS risk, sum(open_alerts) AS alerts FROM ${DIRECTORY_DEVICES_TABLE} FINAL
			WHERE ${t} AND host_key IN (${keys}) GROUP BY host_key`,
			tenantId
		);
		const byKey = new Map(devices.map((d) => [d.host_key, d]));
		for (const r of Array.from(rows.values())) {
			const d = byKey.get(hostKey(r.name));
			if (!d) continue;
			r.riskLevel = (d.risk || []).reduce((worst, x) => (RISK_ORDER.indexOf(x) > RISK_ORDER.indexOf(worst) ? x : worst), "");
			r.openAlerts = Number(d.alerts) || 0;
		}
	}
	return Array.from(rows.values()).sort((a, b) => b.spend - a.spend || b.activeHours - a.activeHours || a.name.localeCompare(b.name));
}
