import { connectorDataCollector } from "@/lib/platform/common";
import { AI_APPS, AI_BUILT_IN_APP_NAMES } from "@/lib/platform/collector/ai-catalog";
import { cleanEvidence } from "@/lib/platform/collector/app-class";
import { quote } from "@/lib/platform/collector/drilldown";
import { ch, num, readCollector } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { OTEL_TABLES } from "@/lib/platform/otlp/schema";
import { DAY_MS, type CheckWindow } from "../checks/types";
import type { Candidate } from "./hints";

// What the classification reads: names first seen in the last week that the
// catalogue does not know. Domains come from browsing history (the host only:
// the query reduces every URL to its domain, and the one thing it asks of a
// path — whether it looks like a model API's — is counted in ClickHouse), apps
// from focused-application time, MCP servers from coding agents' tool spans.
// Every collector query carries the tenant predicate (readCollector refuses one
// without it); traces live in the tenant's own database. All are bounded.

/** How recently a name must have first appeared to be new. */
export const NEW_DAYS = 7;
export const MAX_CANDIDATES = 300;

/** Paths only a model API serves: OpenAI-style, Anthropic-style and the common self-hosted ones. */
export const API_PATH_PATTERN = "/v1/(chat/completions|completions|messages|embeddings|responses)|/api/(generate|chat|embeddings)|/v1beta/models/";

const str = (value: unknown) => (value === null || value === undefined || value === "\\N" ? "" : String(value));

const newSince = (window: CheckWindow) => new Date(Math.max(window.start.getTime(), window.end.getTime() - NEW_DAYS * DAY_MS));

export async function newDomains(tenantId: string, window: CheckWindow): Promise<Candidate[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT domainWithoutWWW(url) AS domain, sum(visits) AS visits,
			uniqExactIf(user_name, user_name != '') AS people, uniqExact(collector_id) AS machines,
			toString(min(visited_at)) AS first, countIf(match(url, '${API_PATH_PATTERN}')) AS api_paths
		FROM ${COLLECTOR_TABLES.browsingVisits} FINAL
		WHERE ${tenantPredicate(tenantId)} AND visited_at >= ${ch(window.start)} AND visited_at <= ${ch(window.end)}
		GROUP BY domain
		HAVING domain != '' AND min(visited_at) >= ${ch(newSince(window))}
		ORDER BY people DESC, visits DESC
		LIMIT ${MAX_CANDIDATES}`,
		tenantId
	);
	return rows.map((r) => ({
		kind: "domain",
		name: str(r.domain).toLowerCase(),
		activity: num(r.visits),
		people: num(r.people),
		machines: num(r.machines),
		firstSeen: str(r.first),
		apiPaths: num(r.api_paths),
	}));
}

export async function newApps(tenantId: string, window: CheckWindow): Promise<Candidate[]> {
	// SHIELD: applications with AI built in are catalogued too.
	const known = [...Object.keys(AI_APPS), ...Object.keys(AI_BUILT_IN_APP_NAMES)].map(quote).join(", ");
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT app_name AS name, sum(seconds) AS seconds,
			uniqExactIf(user_name, user_name != '') AS people, uniqExact(host_name) AS machines,
			toString(min(timestamp)) AS first
		FROM ${COLLECTOR_TABLES.appActivity} FINAL
		WHERE ${tenantPredicate(tenantId)} AND timestamp >= ${ch(window.start)} AND timestamp <= ${ch(window.end)}
			AND app_name != '' AND app_name NOT IN (${known})
		GROUP BY name
		HAVING min(timestamp) >= ${ch(newSince(window))}
		ORDER BY people DESC, seconds DESC
		LIMIT ${MAX_CANDIDATES}`,
		tenantId
	);
	return rows.map((r) => ({
		kind: "app",
		name: str(r.name),
		activity: num(r.seconds),
		people: num(r.people),
		machines: num(r.machines),
		firstSeen: str(r.first),
		apiPaths: 0,
	}));
}

/** SHIELD: the most installed apps one classification reads. Ordered so those with AI found inside come first. */
export const MAX_INSTALLED_CANDIDATES = 2_000;

/**
 * SHIELD: every installed application collectors reported in the window that
 * no collector catalog matched (kind installed_app), once per fleet by
 * identifier — not only new ones: an installed app is classified once, then
 * remembered (decided, screened, or an open finding), so the backlog shrinks
 * by what the model may be asked each scan. Names, identifiers and signature
 * IDs only. `activity` is the machines it is installed on.
 */
export async function installedApps(tenantId: string, window: CheckWindow): Promise<Candidate[]> {
	const rows = await readCollector<Record<string, unknown>>(
		`SELECT lower(identifier) AS id, argMax(name, detected_at) AS name, argMax(evidence, detected_at) AS evidence,
			uniqExactIf(user_name, user_name != '') AS people, uniqExact(host_name) AS machines,
			toString(min(detected_at)) AS first
		FROM ${COLLECTOR_TABLES.aiSoftware} FINAL
		WHERE ${tenantPredicate(tenantId)} AND detected_at >= ${ch(window.start)} AND detected_at <= ${ch(window.end)}
			AND kind = 'installed_app' AND identifier != ''
		GROUP BY id
		ORDER BY (evidence != '') DESC, machines DESC, id
		LIMIT ${MAX_INSTALLED_CANDIDATES}`,
		tenantId
	);
	return rows.map((r) => {
		const signatures = cleanEvidence(str(r.evidence));
		return {
			kind: "installed_app" as const,
			name: str(r.id),
			displayName: str(r.name).slice(0, 128),
			...(signatures.length ? { signatures } : {}),
			activity: num(r.machines),
			people: num(r.people),
			machines: num(r.machines),
			firstSeen: str(r.first),
			apiPaths: 0,
		};
	});
}

const MCP_SERVER_SQL = "SpanAttributes['coding_agent.mcp.server.name']";

export async function newMcpServers(tenantId: string, window: CheckWindow): Promise<Candidate[]> {
	// The tenant's own database: this connection holds nobody else's traces.
	const { data, err } = await connectorDataCollector(
		{
			query: `SELECT ${MCP_SERVER_SQL} AS name, count() AS calls, uniqExact(ResourceAttributes['host.name']) AS machines,
				toString(min(Timestamp)) AS first
			FROM ${OTEL_TABLES.traces}
			WHERE Timestamp >= ${ch(window.start)} AND Timestamp <= ${ch(window.end)} AND ${MCP_SERVER_SQL} != ''
			GROUP BY name
			HAVING min(Timestamp) >= ${ch(newSince(window))}
			ORDER BY calls DESC
			LIMIT ${MAX_CANDIDATES}`,
		},
		"query",
		tenantId
	);
	if (err) {
		if (/UNKNOWN_TABLE|doesn't exist|does not exist/i.test(String(err))) return [];
		throw new Error("The MCP server read failed.");
	}
	return ((Array.isArray(data) ? data : []) as Record<string, unknown>[]).map((r) => ({
		kind: "mcp_server",
		name: str(r.name),
		activity: num(r.calls),
		people: 0,
		machines: num(r.machines),
		firstSeen: str(r.first),
		apiPaths: 0,
	}));
}
