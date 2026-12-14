import type { AgentConnection, UnifiedAgent } from "@/types/agents";

// SHIELD: app limits (SaaS) — the applications-only view of the
// applications list, for an organisation that reaches /agents through
// Observability without Security (lib/modules/routes.ts SHARED_API_ROUTES).
//
// From the agents summary rows: services that report through the SDK or
// OpenTelemetry (source sdk or both), one row per application (service
// names compared trimmed and lower-cased, as the plan counts them), with
// nothing agent-specific — no tools, versions, controller state or coding
// rollups. The apps the plan counted this month come first, then the most
// recently seen; at most the plan's production apps are listed, and how many
// more there are is said, never who they are. Pure.

export type ApplicationRow = {
	name: string;
	environments: string[];
	models: string[];
	providers: string[];
	requests24h: number;
	sdkLanguage: string;
	firstSeen: string;
	lastSeen: string;
	/** SHIELD: inventory — the best connection of the app's rows (connected over idle over disconnected). */
	connection?: AgentConnection;
	/** Counted against the plan this month. */
	counted: boolean;
};

export type ApplicationsOnly = { data: ApplicationRow[]; hidden: number; limit: number | null };

const APPLICATION_SOURCES = new Set(["sdk", "both"]);

const time = (value: string) => {
	const ms = Date.parse(value);
	return Number.isFinite(ms) ? ms : 0;
};

const CONNECTION_RANK: Record<AgentConnection, number> = { connected: 2, idle: 1, disconnected: 0 };

const union = (into: string[], values: readonly string[] | undefined) => {
	for (const value of values || []) if (value && !into.includes(value)) into.push(value);
};

export function applicationsOnly(rows: readonly UnifiedAgent[], plan: { limit: number | null; counted: readonly string[] }): ApplicationsOnly {
	const counted = new Set(plan.counted.map((name) => name.trim().toLowerCase()));
	const apps = new Map<string, ApplicationRow>();
	for (const row of rows) {
		if (!APPLICATION_SOURCES.has(row.source) || row.cluster_id === "coding") continue;
		const name = String(row.service_name || "").trim();
		if (!name) continue;
		const key = name.toLowerCase();
		let app = apps.get(key);
		if (!app) {
			app = {
				name,
				environments: [],
				models: [],
				providers: [],
				requests24h: 0,
				sdkLanguage: row.sdk_language || "",
				firstSeen: row.first_seen,
				lastSeen: row.last_seen,
				...(row.connection ? { connection: row.connection } : {}),
				counted: counted.has(key),
			};
			apps.set(key, app);
		}
		union(app.environments, [row.environment]);
		union(app.models, row.models?.length ? row.models : [row.primary_model]);
		union(app.providers, row.providers);
		app.requests24h += Number(row.request_count_24h) || 0;
		if (time(row.last_seen) > time(app.lastSeen)) app.lastSeen = row.last_seen;
		if (row.connection && (!app.connection || CONNECTION_RANK[row.connection] > CONNECTION_RANK[app.connection])) app.connection = row.connection;
		if (time(row.first_seen) && (!time(app.firstSeen) || time(row.first_seen) < time(app.firstSeen))) app.firstSeen = row.first_seen;
		if (!app.sdkLanguage && row.sdk_language) app.sdkLanguage = row.sdk_language;
	}
	const ordered = Array.from(apps.values()).sort(
		(a, b) => Number(b.counted) - Number(a.counted) || time(b.lastSeen) - time(a.lastSeen) || a.name.localeCompare(b.name)
	);
	const limit = typeof plan.limit === "number" && plan.limit >= 0 ? plan.limit : null;
	const data = limit === null ? ordered : ordered.slice(0, limit);
	return { data, hidden: ordered.length - data.length, limit };
}
