import { AGENTS_SUMMARY_TABLE } from "@/lib/platform/agents/table-details";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { cached } from "@/lib/platform/command-center/cache";
import prisma from "@/lib/prisma";
import { appAliasesOf, buildAppAliasIndex, EMPTY_APP_ALIAS_INDEX, type AppAliases, type AppAliasIndex, type EdgeRouteFact } from "@/lib/security/app-aliases";
import { readEdgeHostLinks, readEdgeRouteApps, readEdgeServiceLinks } from "@/lib/security/patch-feed/edge-links";
import { consoleLog } from "@/utils/log";

// SHIELD: app identity — the environment's route → service index
// (app-aliases.ts), from what the console already holds: the routes, Edge app
// names and upstream hosts its Edge instances reported in the last day, the
// Edge app name each route's requests carried, the trace and host links of
// patch-feed/edge-links.ts, and the services telemetry knows.
//
// Every read names the environment the route resolved (policyScope or the
// collector context), never one from the request: the Edge instances by
// databaseConfigId, the traces from the environment's own database, the
// services through its tenant-scoped collector. A part that cannot be read
// is left out (an app is then matched by fewer names, as before), and the
// index is cached per environment for ALIAS_CACHE_MS.

export const ALIAS_CACHE_MS = 5 * 60 * 1000;
const HEARTBEAT_WINDOW_MS = 24 * 3_600_000;
const MAX_INSTANCES = 500;
const MAX_SERVICES = 1000;

type Row = Record<string, unknown>;

export const knownServicesQuery = () =>
	`SELECT DISTINCT service_name AS app FROM ${AGENTS_SUMMARY_TABLE} FINAL WHERE source != 'coding' AND service_name != '' ORDER BY app LIMIT ${MAX_SERVICES}`;

async function readKnownServices(databaseConfigId: string): Promise<string[]> {
	const { data, err } = await intelligenceDataCollector({ query: knownServicesQuery() }, "query", databaseConfigId);
	if (err) throw new Error("Services could not be read.");
	return ((Array.isArray(data) ? data : []) as Row[]).map((r) => String(r.app ?? "")).filter(Boolean);
}

/** The routes this environment's Edge instances reported in their last day of heartbeats. */
export async function readHeartbeatRoutes(databaseConfigId: string, now: Date): Promise<EdgeRouteFact[]> {
	const rows = await prisma.edgeInstance.findMany({
		where: { databaseConfigId, lastHeartbeatAt: { gte: new Date(now.getTime() - HEARTBEAT_WINDOW_MS) } },
		select: { routes: true },
		take: MAX_INSTANCES,
	});
	const out: EdgeRouteFact[] = [];
	for (const row of rows) {
		for (const r of Array.isArray(row.routes) ? row.routes : []) {
			if (!r || typeof r !== "object" || Array.isArray(r)) continue;
			const route = r as Row;
			// An AI route fronts a model vendor, not an app.
			if (route.ai === true || typeof route.name !== "string") continue;
			out.push({
				route: route.name,
				...(typeof route.app === "string" ? { edgeApp: route.app } : {}),
				...(typeof route.upstreamHost === "string" ? { upstreamHost: route.upstreamHost } : {}),
			});
		}
	}
	return out;
}

const orEmpty = async <T>(name: string, read: () => Promise<T[]>): Promise<T[]> => {
	try {
		return await read();
	} catch (err) {
		consoleLog(`App aliases: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
		return [];
	}
};

/** The environment's route → service index (cached). Never throws: what cannot be read is left out. */
export async function readAppAliasIndex(databaseConfigId: string, now = new Date()): Promise<AppAliasIndex> {
	if (!databaseConfigId) return EMPTY_APP_ALIAS_INDEX;
	return cached(`${databaseConfigId}|app-aliases|index`, ALIAS_CACHE_MS, async () => {
		const [heartbeat, routeApps, traceLinks, hostLinks, services] = await Promise.all([
			orEmpty("edge instances", () => readHeartbeatRoutes(databaseConfigId, now)),
			orEmpty("edge route apps", () => readEdgeRouteApps(databaseConfigId, now)),
			orEmpty("trace links", () => readEdgeServiceLinks(databaseConfigId, now)),
			orEmpty("host links", () => readEdgeHostLinks(databaseConfigId, now)),
			orEmpty("services", () => readKnownServices(databaseConfigId)),
		]);
		// The instances' own word first; events name the Edge app of routes an older Edge does not report.
		const routes: EdgeRouteFact[] = [...heartbeat, ...routeApps.map((r) => ({ route: r.route, edgeApp: r.app }))];
		return buildAppAliasIndex({ routes, traceLinks, hostLinks, services });
	});
}

/**
 * Every name the app `app` goes by in environment `databaseConfigId`; just
 * the name itself when the index has nothing on it. Null for a name that is
 * not well formed.
 */
export async function resolveAppAliases(databaseConfigId: string, app: string, now = new Date()): Promise<AppAliases | null> {
	const index = await readAppAliasIndex(databaseConfigId, now).catch(() => EMPTY_APP_ALIAS_INDEX);
	return appAliasesOf(index, app) ?? null;
}
