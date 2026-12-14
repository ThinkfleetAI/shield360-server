import { AGENTS_SUMMARY_TABLE } from "@/lib/platform/agents/table-details";
import { dataCollector, intelligenceDataCollector } from "@/lib/platform/common";
import { getEdgeSettings } from "@/lib/platform/edge/store";
import type { EdgeWafSettings } from "@/lib/platform/edge/waf-settings";
import prisma from "@/lib/prisma";
import { mergeProtection, PROTECTION_WINDOW_MS, protectionQueries, type ProtectionSetting } from "@/lib/command/protection";
import { readSettings } from "@/lib/command/security";
import { isValidAppName } from "@/lib/security/app-identity";
// SHIELD: app identity — Edge routes and names joined to the services behind them.
import { appAliasesOf, canonicalAppName, EMPTY_APP_ALIAS_INDEX, ownAliases, type AppAliasIndex } from "@/lib/security/app-aliases";
import { readAppAliasIndex } from "@/lib/security/app-aliases-read";
import { edgeRoutedApps } from "@/lib/security/code/exposure";
import { listCodeFindings } from "@/lib/security/code/read";
import type { CodeFindingView } from "@/lib/security/code/types";
import { readEdgeRoutes } from "@/lib/security/edge-traffic/read";
import { listRaspVulnerabilities } from "@/lib/security/rasp/vulnerabilities";
import type { RaspVulnerability } from "@/lib/security/rasp/vulnerability-types";
import { readEdgeRouteModes } from "@/lib/security/runtime-events/read";
import { consoleLog } from "@/utils/log";
import { APP_SECURITY_PARTS, appWafRoute, appWafStatus, type AppSecurityPart, type ApplicationSecurityApp, type ApplicationSecurityList } from "@/lib/application-security/shared";

// SHIELD: Application security — one row per app of the caller's current
// environment, from the readers the pages they open already use, so a count
// here is the list behind it: the command center's protection reads, the
// vulnerabilities and code findings lists, and Edge's settings and traffic.
// Nothing is stored and nothing is computed twice. Open detections are not
// here: the page counts them from the same reads /detections makes.
//
// The environment comes from the route (policyScope), never the request. Every
// read below names it. A part the role may not read is not read; a part that
// fails is reported, and the other parts still answer.

export const APP_SECURITY_LIMITS = { apps: 1000 } as const;
const DAY_MS = 86_400_000;
const EDGE_WINDOW_MS = 7 * DAY_MS;
/** The Vulnerabilities page never looks back less than this. */
const VULNERABILITY_WINDOW_MS = 30 * DAY_MS;

export const APP_SECURITY_PART_ACCESS: Record<AppSecurityPart, string> = {
	runtime: "compliance.dataprotection.view",
	vulnerabilities: "compliance.dataprotection.view",
	waf: "collector.read",
	code: "ai_security.read",
};
/** Who may see which agent identity an app is linked to. */
export const APP_SECURITY_AGENT_ACCESS = "agent_authorization.read";

type Row = Record<string, unknown>;

/** The apps telemetry knows, each with its agent key. An app with no protection at all is only known from here. */
export const knownAppsQuery = () =>
	`SELECT service_name AS app, argMax(agent_key, last_seen) AS agent_key FROM ${AGENTS_SUMMARY_TABLE} FINAL WHERE source != 'coding' AND service_name != '' GROUP BY service_name ORDER BY service_name LIMIT ${APP_SECURITY_LIMITS.apps}`;

async function readRows(query: string, databaseConfigId: string): Promise<Row[]> {
	const { data, err } = await dataCollector({ query }, "query", databaseConfigId);
	if (err) throw new Error("Protection could not be read.");
	return (Array.isArray(data) ? data : []) as Row[];
}

async function readKnownApps(databaseConfigId: string): Promise<{ app: string; agentKey: string }[]> {
	const { data, err } = await intelligenceDataCollector({ query: knownAppsQuery() }, "query", databaseConfigId);
	if (err) throw new Error("Apps could not be read.");
	return ((Array.isArray(data) ? data : []) as Row[]).map((r) => ({ app: String(r.app ?? ""), agentKey: String(r.agent_key ?? "") }));
}

export type ApplicationSecurityReads = {
	known: { app: string; agentKey: string }[] | null;
	runtime: { runtime: Row[]; guard: Row[]; settings: ProtectionSetting[] } | null;
	waf: { settings: EdgeWafSettings; traffic: { route: string; app: string; last: string }[]; modes: { route: string; mode: string }[]; routed: Set<string> } | null;
	vulnerabilities: Pick<RaspVulnerability, "apps" | "status" | "seenSinceFixed">[] | null;
	code: Pick<CodeFindingView, "app" | "kind" | "priority">[] | null;
	agents: { id: string; name: string; agentKey: string | null; authorizationProfile: { killedAt: Date | null } | null }[];
	/** SHIELD: app identity — which service each Edge route fronts; without it every name is its own app. */
	aliases?: AppAliasIndex;
};

/** A ClickHouse time ("2026-11-07 12:00:00.123456789", UTC) as ISO 8601, or null. */
function isoOrNull(value: string): string | null {
	if (!value) return null;
	const date = new Date(`${value.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}Z`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

/** The reads as rows, one per app. Pure. */
export function mergeApplicationSecurity(reads: ApplicationSecurityReads, now = new Date()): ApplicationSecurityApp[] {
	const protection = reads.runtime ? mergeProtection({ projectId: "", projectName: "" }, [reads.runtime]) : [];
	const byApp = new Map(protection.map((p) => [p.app, p]));
	// SHIELD: app identity — a route or Edge name that stands for one service is that service's, never an app of its own.
	const index = reads.aliases ?? EMPTY_APP_ALIAS_INDEX;
	const canonical = (name: string) => canonicalAppName(index, name);

	const routes = new Map<string, Set<string>>();
	const routesOf = (app: string) => {
		if (!routes.has(app)) routes.set(app, new Set());
		return routes.get(app) as Set<string>;
	};
	// A route in front of known services is theirs (each of them, when it fronts several); else its Edge app's.
	const placeRoute = (route: string, otherwise: string) => {
		const services = index.routeServices[route] ?? [];
		if (services.length) for (const service of services) routesOf(service).add(route);
		else routesOf(otherwise).add(route);
	};
	for (const { app, route } of reads.waf?.traffic ?? []) if (app && route) placeRoute(route, app);
	// Edge names a route's app after the route unless told otherwise (its heartbeat or events say which).
	for (const name of Array.from(reads.waf?.routed ?? [])) placeRoute(name, index.routeEdgeApp[name] ?? name);
	const modes = new Map((reads.waf?.modes ?? []).map((r) => [r.route, r.mode]));
	const lastRequest = new Map<string, string>();
	for (const { route, last } of reads.waf?.traffic ?? []) {
		const iso = isoOrNull(last);
		if (iso && iso > (lastRequest.get(route) ?? "")) lastRequest.set(route, iso);
	}
	const fresh = new Date(now.getTime() - PROTECTION_WINDOW_MS).toISOString();
	const activity = (route: string) => {
		const lastSeen = lastRequest.get(route) ?? null;
		return { reporting: Boolean(reads.waf?.routed.has(route)) || (lastSeen !== null && lastSeen >= fresh), lastSeen };
	};

	const open = new Map<string, { open: number; reappeared: number }>();
	for (const v of reads.vulnerabilities ?? []) {
		// As Detections counts them: open, or seen again after a fix.
		if (v.status !== "open" && !v.seenSinceFixed) continue;
		for (const app of Array.from(new Set(v.apps.map(canonical)))) {
			const count = open.get(app) ?? { open: 0, reappeared: 0 };
			count.open += 1;
			if (v.seenSinceFixed) count.reappeared += 1;
			open.set(app, count);
		}
	}

	const code = new Map<string, { open: number; p1: number; secrets: number }>();
	for (const f of reads.code ?? []) {
		const app = canonical(f.app);
		const count = code.get(app) ?? { open: 0, p1: 0, secrets: 0 };
		count.open += 1;
		if (f.priority.priority === "P1") count.p1 += 1;
		if (f.kind === "secret") count.secrets += 1;
		code.set(app, count);
	}

	const keys = new Map((reads.known ?? []).map((k) => [k.app, k.agentKey]));
	const agents = new Map(reads.agents.filter((a) => a.agentKey).map((a) => [a.agentKey as string, a]));

	const names = new Set<string>([...Array.from(keys.keys()), ...Array.from(byApp.keys()), ...Array.from(routes.keys()), ...Array.from(open.keys()), ...Array.from(code.keys())]);
	return Array.from(names)
		.filter(isValidAppName)
		.sort((a, b) => a.localeCompare(b))
		.slice(0, APP_SECURITY_LIMITS.apps)
		.map((app) => {
			const p = byApp.get(app);
			const waf = reads.waf;
			const wafRoutes = waf
				? Array.from(routes.get(app) ?? [])
						.sort()
						.map((route) => appWafRoute(waf.settings, route, modes.get(route), activity(route)))
				: [];
			const agent = agents.get(keys.get(app) ?? "");
			return {
				app,
				agentKey: keys.get(app) || null,
				runtime: reads.runtime ? { status: p?.runtime ?? "not_reporting", lastSeen: p?.runtimeLastSeen ?? null } : null,
				guard: reads.runtime ? { status: p?.guard ?? "not_reporting", lastSeen: p?.guardLastSeen ?? null } : null,
				waf: waf ? { status: appWafStatus(wafRoutes), routes: wafRoutes } : null,
				vulnerabilities: reads.vulnerabilities ? open.get(app) ?? { open: 0, reappeared: 0 } : null,
				code: reads.code ? code.get(app) ?? { open: 0, p1: 0, secrets: 0 } : null,
				agent: agent ? { id: agent.id, name: agent.name, profile: agent.authorizationProfile ? { killedAt: agent.authorizationProfile.killedAt?.toISOString() ?? null } : null } : null,
				aliases: appAliasesOf(index, app) ?? ownAliases(app),
			};
		});
}

export type ApplicationSecurityScope = {
	databaseConfigId: string;
	can: Set<AppSecurityPart>;
	canSeeAgents: boolean;
	canContain: boolean;
};

export async function readApplicationSecurity(scope: ApplicationSecurityScope, app: string | null, now = new Date()): Promise<ApplicationSecurityList> {
	const tenantId = scope.databaseConfigId;
	const unavailable = new Set<AppSecurityPart>();
	/** One part: never read without the permission, and a failure costs only that part. */
	const part = async <T>(name: AppSecurityPart, read: () => Promise<T>): Promise<T | null> => {
		if (!scope.can.has(name)) return null;
		try {
			return await read();
		} catch (err) {
			consoleLog(`Application security: ${name} unavailable (${err instanceof Error ? err.name : "error"})`);
			unavailable.add(name);
			return null;
		}
	};
	const edgeWindow = { start: new Date(now.getTime() - EDGE_WINDOW_MS), end: now };
	const q = protectionQueries(tenantId, now);

	// SHIELD: app identity — the route → service index first: a route's name in the address opens its service's page.
	const aliases = await readAppAliasIndex(tenantId, now).catch(() => EMPTY_APP_ALIAS_INDEX);
	const wanted = app ? canonicalAppName(aliases, app) : null;

	const [known, runtime, waf, vulnerabilities, code] = await Promise.all([
		readKnownApps(tenantId).catch((err: unknown) => {
			// The other parts still name the apps they have.
			consoleLog(`Application security: apps unavailable (${err instanceof Error ? err.name : "error"})`);
			return null;
		}),
		part("runtime", async () => {
			const [runtimeRows, guard, stored] = await Promise.all([readRows(q.runtime, tenantId), readRows(q.guard, tenantId), readSettings(tenantId)]);
			return { runtime: runtimeRows, guard, settings: stored.settings, fallback: stored.fallback };
		}),
		part("waf", async () => {
			const [settings, traffic, modes, routed] = await Promise.all([getEdgeSettings(tenantId), readEdgeRoutes(tenantId, edgeWindow), readEdgeRouteModes(tenantId, edgeWindow), edgeRoutedApps(tenantId, now)]);
			return { settings: settings.waf, traffic, modes, routed };
		}),
		part("vulnerabilities", async () => (await listRaspVulnerabilities(tenantId, { start: new Date(now.getTime() - VULNERABILITY_WINDOW_MS), end: now })).vulnerabilities),
		part("code", () => listCodeFindings(tenantId, { status: "open", ...(wanted ? { app: wanted } : {}) }, now)),
	]);

	const keys = (known ?? []).map((k) => k.agentKey).filter(Boolean);
	const agents =
		scope.canSeeAgents && keys.length
			? await prisma.agentIdentity
					.findMany({
						where: { databaseConfigId: tenantId, agentKey: { in: keys } },
						select: { id: true, name: true, agentKey: true, authorizationProfile: { select: { killedAt: true } } },
						take: APP_SECURITY_LIMITS.apps,
					})
					.catch(() => [])
			: [];

	const apps = mergeApplicationSecurity({ known, runtime, waf, vulnerabilities, code: code?.findings ?? null, agents, aliases }, now);
	return {
		apps: wanted ? apps.filter((a) => a.app === wanted) : apps,
		restricted: APP_SECURITY_PARTS.filter((p) => !scope.can.has(p)),
		unavailable: Array.from(unavailable),
		codeTruncated: code?.truncated ?? false,
		canContain: scope.canContain,
		generatedAt: now.toISOString(),
	};
}
