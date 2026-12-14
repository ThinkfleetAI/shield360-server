import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { AI_SECURITY_ENFORCED_ACTIONS, aiSecurityCommandQueries } from "@/lib/platform/ai-security/events";
import { maskAddress } from "@/lib/platform/analyst/case-investigation/attack-story/assemble";
import { openFindingsForCommand, toFindingViewFor } from "@/lib/platform/analyst/findings";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { guardCommandQueries } from "@/lib/platform/compliance/guard-events";
import { readStoredEdgeWaf } from "@/lib/platform/edge/waf-settings";
import { covers } from "@/lib/platform/response-rules/decide";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { ACTIVE_OUTCOMES, type ResponseActionView, type ResponseSettingsView } from "@/lib/platform/response-rules/shared";
import { getResponseSettings, toActionView, type Environment } from "@/lib/platform/response-rules/store";
import { sccCache } from "@/lib/platform/security-command/cache";
import { decisionQueue } from "@/lib/platform/security-command/queue";
import {
	SCC_CACHE_MS,
	SCC_LIMITS,
	SCC_WINDOW_MS,
	tacticCounts,
	tacticOfAttack,
	tacticOfClient,
	threatLevel,
	type SccBlock,
	type SccCase,
	type SccClient,
	type SccCount,
	type SccFeedItem,
	type SccPart,
	type SccRaspGroup,
	type SccSeriesPoint,
	type SccSnapshot,
	type SccWindow,
} from "@/lib/platform/security-command/shared";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { raspCommandQueries } from "@/lib/security/rasp/report";
import {
	buildEdgeClientsQuery,
	buildEdgeInsightQueries,
	buildWafQueries,
	edgeCategoryOf,
	EDGE_CATEGORIES,
	stepFor,
	type EdgeCategory,
	type RuntimeWindow,
} from "@/lib/security/runtime-events/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: Security command center — the one aggregate read behind /security.
//
// Two halves, each cached for everyone in the environment (cache.ts):
//
//   traffic   ClickHouse: Edge clients, Edge decisions over time, attack
//             categories, top routes, client kinds; RASP attacks, routes,
//             recent events and decisions over time; guard decisions by app;
//             AI security checks by app. At most 12 bounded reads (each with a
//             LIMIT or a GROUP BY over a window of at most 24 hours), four at a
//             time, kept 15 s (last hour) or 60 s (last day).
//   live      Prisma, indexed and bounded: response-rule records of the last
//             day, those pending approval, those in force; the AI auto-block
//             setting; the Edge deny list size; what is set up; open cases;
//             open analyst findings. Kept 10 s.
//
// The environment is the caller's own, resolved by the route; nothing in the
// request names one. What a caller may see is applied after the cache, per
// request: a part the role does not reach is "denied", and full client
// addresses are masked to their network for anyone who may not block them.

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };

export type SccAccess = {
	/** Response rules: the queue and the blocks in force (collector.read). */
	rules: boolean;
	/** Block, Challenge, Undo and approvals (collector.manage). */
	act: boolean;
	cases: boolean;
	casesManage: boolean;
	analyst: boolean;
	aiSecurity: boolean;
	/** Full client addresses (canSeeClientIps). */
	clientIps: boolean;
};

export type TrafficReader = {
	traces: (databaseConfigId: string, build: (table: string) => Built) => Promise<Row[]>;
	collector: (databaseConfigId: string, query: string) => Promise<Row[]>;
};

const SETTINGS = { max_execution_time: 8 };

export const defaultTrafficReader: TrafficReader = {
	traces: async (databaseConfigId, build) => {
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = build(scope.table);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: SETTINGS });
		if (err) throw new Error("Edge events could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
	collector: async (databaseConfigId, query) => {
		if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { data, err } = await intelligenceDataCollector({ query }, "query", databaseConfigId);
		if (err) throw new Error("Collector events could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
};

/** At most `limit` reads in flight. */
function limiter(limit: number) {
	let active = 0;
	const queue: (() => void)[] = [];
	return async <T>(work: () => Promise<T>): Promise<T> => {
		if (active >= limit) await new Promise<void>((resolve) => queue.push(resolve));
		active++;
		try {
			return await work();
		} finally {
			active--;
			queue.shift()?.();
		}
	};
}

export const SCC_READ_CONCURRENCY = 4;

export type TrafficRaw = {
	stepSeconds: number;
	start: string;
	end: string;
	clients: Row[] | null;
	series: Row[] | null;
	attacks: Row[] | null;
	routes: Row[] | null;
	categories: Row[] | null;
	kinds: Row[] | null;
	raspAttacks: Row[] | null;
	raspRecent: Row[] | null;
	raspRoutes: Row[] | null;
	raspSeries: Row[] | null;
	guard: Row[] | null;
	ai: Row[] | null;
};

export function raspSeriesQuery(databaseConfigId: string, window: RuntimeWindow, step: number): string {
	return `SELECT toString(toStartOfInterval(occurred_at, toIntervalSecond(${Math.max(60, Math.floor(step))}))) AS at, sumIf(count, decision = 'blocked') AS blocked, sumIf(count, decision != 'blocked') AS monitored
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND occurred_at >= ${ch(window.start)} AND occurred_at <= ${ch(window.end)} GROUP BY at ORDER BY at LIMIT 500`;
}

/** The ClickHouse half. Every read names this environment; a read that fails leaves its part out. */
export async function readTraffic(databaseConfigId: string, window: RuntimeWindow, withAi: boolean, reader: TrafficReader = defaultTrafficReader): Promise<TrafficRaw> {
	const run = limiter(SCC_READ_CONCURRENCY);
	const step = stepFor(window);
	const part = (name: string, read: () => Promise<Row[]>): Promise<Row[] | null> =>
		run(read).catch((err) => {
			consoleLog(`Security command center read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
			return null;
		});
	const traces = (name: string, build: (table: string) => Built) => part(name, () => reader.traces(databaseConfigId, build));
	const collector = (name: string, query: string) => part(name, () => reader.collector(databaseConfigId, query));
	const rasp = raspCommandQueries(databaseConfigId, window);
	const [clients, series, attacks, routes, categories, kinds, raspAttacks, raspRecent, raspRoutes, raspSeries, guard, ai] = await Promise.all([
		traces("clients", (t) => buildEdgeClientsQuery(t, window, SCC_LIMITS.clients)),
		traces("series", (t) => buildWafQueries(t, window, {}, 1).series),
		traces("attacks", (t) => buildWafQueries(t, window, {}, 1).top),
		traces("routes", (t) => buildEdgeInsightQueries(t, window, {}).routes),
		traces("categories", (t) => buildEdgeInsightQueries(t, window, {}).byCategory),
		traces("kinds", (t) => buildEdgeInsightQueries(t, window, {}).clientKinds),
		collector("rasp_attacks", rasp.byAppAttack),
		collector("rasp_recent", rasp.recent),
		collector("rasp_routes", rasp.topRoutes),
		collector("rasp_series", raspSeriesQuery(databaseConfigId, window, step)),
		collector("guard", guardCommandQueries(databaseConfigId, window).byAppOutcome),
		withAi ? collector("ai_security", aiSecurityCommandQueries(databaseConfigId, window).byAppCheck) : Promise.resolve(null),
	]);
	return { stepSeconds: step, start: window.start.toISOString(), end: window.end.toISOString(), clients, series, attacks, routes, categories, kinds, raspAttacks, raspRecent, raspRoutes, raspSeries, guard, ai };
}

const OPEN_CASES = ["new", "investigating", "escalated"];

export type LiveRaw = {
	recent: ResponseActionView[] | null;
	pending: ResponseActionView[] | null;
	active: ResponseActionView[] | null;
	activeCount: number | null;
	settings: ResponseSettingsView | null;
	denyListed: number | null;
	setup: { edgeInstances: number; raspApps: number; rules: number; wafConfigured: boolean } | null;
	cases: { latest: SccCase[]; byStatus: Record<string, number>; bySeverity: Record<string, number> } | null;
	analyst: { critical: number; warning: number; info: number; latest: { id: string; title: string; severity: string; kind: string; createdAt: string }[]; shadowAi: number } | null;
	/** SHIELD: identity-aware access — sign-in rules active Edge instances cannot enforce. */
	signInGaps?: { rules: number; instances: number } | null;
};

const attempt = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
	try {
		return await fn();
	} catch (err) {
		consoleLog(`Security command center read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
};

/** The Prisma half: indexed, bounded reads of this environment. */
export async function readLive(env: Environment, now = new Date()): Promise<LiveRaw> {
	const db = env.databaseConfigId;
	const since = new Date(now.getTime() - SCC_WINDOW_MS["24h"]);
	const activeWhere = { databaseConfigId: db, outcome: { in: [...ACTIVE_OUTCOMES] }, expiresAt: { gt: now } };
	const view = (rows: Awaited<ReturnType<typeof prisma.responseAction.findMany>>) => rows.map((r) => toActionView(r, now));
	const [recent, pending, active, activeCount, settings, denyListed, setup, cases, analyst, signInGaps] = await Promise.all([
		attempt("actions", async () => view(await prisma.responseAction.findMany({ where: { databaseConfigId: db, createdAt: { gte: since } }, orderBy: { createdAt: "desc" }, take: SCC_LIMITS.actionsRead }))),
		attempt("pending", async () => view(await prisma.responseAction.findMany({ where: { databaseConfigId: db, outcome: "pending_approval" }, orderBy: { createdAt: "desc" }, take: SCC_LIMITS.queue }))),
		attempt("active", async () => view(await prisma.responseAction.findMany({ where: activeWhere, orderBy: { createdAt: "desc" }, take: 50 }))),
		attempt("active_count", () => prisma.responseAction.count({ where: activeWhere })),
		attempt("settings", () => getResponseSettings(env.organisationId)),
		attempt("deny", async () => {
			const row = await prisma.edgeSettings.findUnique({ where: { databaseConfigId: db }, select: { waf: true } });
			return readStoredEdgeWaf(row?.waf ?? null).access.deny.length;
		}),
		attempt("setup", async () => {
			const [edgeInstances, raspApps, rules, edge] = await Promise.all([
				prisma.edgeInstance.count({ where: { databaseConfigId: db } }),
				prisma.raspSetting.count({ where: { databaseConfigId: db } }),
				// SHIELD: one rules engine — threshold rules (the response rules, moved into the rule set).
				import("@/lib/security/rules/threshold").then(({ countThresholdRules }) => countThresholdRules(db)),
				prisma.edgeSettings.findUnique({ where: { databaseConfigId: db }, select: { waf: true } }),
			]);
			return { edgeInstances, raspApps, rules, wafConfigured: !!edge?.waf };
		}),
		attempt("cases", async () => {
			const where = { databaseConfigId: db, status: { in: OPEN_CASES } };
			const [rows, grouped] = await Promise.all([
				prisma.securityCase.findMany({
					where,
					orderBy: { createdAt: "desc" },
					take: SCC_LIMITS.cases,
					select: { id: true, title: true, severity: true, status: true, assigneeUserId: true, createdAt: true, slaDueAt: true },
				}),
				prisma.securityCase.groupBy({ by: ["status", "severity"], where, _count: { _all: true } }),
			]);
			const ids = Array.from(new Set(rows.map((r) => r.assigneeUserId).filter((v): v is string => !!v)));
			const users = ids.length ? await prisma.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true } }) : [];
			const names = new Map(users.map((u) => [u.id, u.name ?? null]));
			const byStatus: Record<string, number> = {};
			const bySeverity: Record<string, number> = {};
			for (const g of grouped as unknown as { status: string; severity: string; _count: { _all: number } }[]) {
				byStatus[g.status] = (byStatus[g.status] ?? 0) + g._count._all;
				bySeverity[g.severity] = (bySeverity[g.severity] ?? 0) + g._count._all;
			}
			const latest: SccCase[] = rows.map((r) => ({
				id: r.id,
				title: r.title,
				severity: r.severity,
				status: r.status,
				owner: r.assigneeUserId ? (names.get(r.assigneeUserId) ?? null) : null,
				createdAt: r.createdAt.toISOString(),
				slaDueAt: r.slaDueAt ? r.slaDueAt.toISOString() : null,
			}));
			return { latest, byStatus, bySeverity };
		}),
		attempt("analyst", async () => {
			const [open, shadowAi] = await Promise.all([
				openFindingsForCommand(db, new Date(now.getTime() - 7 * 86_400_000), SCC_LIMITS.findings),
				prisma.analystFinding.count({ where: { databaseConfigId: db, kind: "classification", status: { in: ["new", "acknowledged"] } } }),
			]);
			const latest = open.latest.map((row) => {
				// Shown as a viewer who may not see people sees it.
				const v = toFindingViewFor(row, false);
				return { id: v.id, title: v.title, severity: v.severity, kind: v.kind, createdAt: row.createdAt.toISOString() };
			});
			return { ...open.bySeverity, latest, shadowAi };
		}),
		// SHIELD: identity-aware access — recomputed from the instances' last heartbeats on every read.
		attempt("sign_in_gaps", async () => {
			const [{ getRuleSet }, { listEdgeInstances }, { signInGaps: gapsOf, gapInstances }] = await Promise.all([
				import("@/lib/security/rules/store"),
				import("@/lib/platform/edge/store"),
				import("@/lib/security/rules/sign-in-coverage"),
			]);
			const stored = await getRuleSet(db);
			const gaps = gapsOf(stored.set, stored.appRoutes, await listEdgeInstances(db));
			return { rules: gaps.length, instances: gapInstances(gaps).length };
		}),
	]);
	return { recent, pending, active, activeCount, settings, denyListed, setup, cases, analyst, signInGaps };
}

// ------------------------------------------------------------------ compose (pure)

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.map(str).filter(Boolean) : []);

/** A ClickHouse time ("2026-11-17 12:00:00.000", UTC) as ISO 8601, or null. */
export function isoOf(value: unknown): string | null {
	const text = str(value);
	if (!text || text.startsWith("1970")) return null;
	const date = new Date(`${text.replace(" ", "T").replace(/(\.\d{3})\d*$/, "$1")}${/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? "" : "Z"}`);
	return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

const part = <T>(allowed: boolean, value: T | null | undefined): SccPart<T> => (!allowed ? { state: "denied" } : value === null || value === undefined ? { state: "failed" } : { state: "ok", data: value });

/** The network a client is shown as to someone who may not see addresses. */
export const networkOf = (client: string, network: string) => network || maskAddress(client) || client;

/** Clients as the caller may see them: masked ones that share a network become one. */
export function clientsFor(rows: Row[], clientIps: boolean, active: readonly ResponseActionView[], now: number): SccClient[] {
	const out = new Map<string, SccClient>();
	for (const r of rows) {
		const raw = str(r.client);
		if (!raw) continue;
		const network = networkOf(raw, str(r.network));
		const shown = clientIps ? raw : network;
		const categories = Array.from(new Set(strs(r.rules).map(edgeCategoryOf))).filter((c): c is EdgeCategory => (EDGE_CATEGORIES as readonly string[]).includes(c));
		const attacks = strs(r.attacks);
		const prev = out.get(shown);
		const first = isoOf(r.first);
		const last = isoOf(r.last);
		if (prev) {
			prev.events += n(r.events);
			prev.blocked += n(r.blocked);
			prev.monitored += n(r.monitored);
			prev.categories = Array.from(new Set([...prev.categories, ...categories]));
			prev.attacks = Array.from(new Set([...prev.attacks, ...attacks])).slice(0, 8);
			prev.routes = Array.from(new Set([...prev.routes, ...strs(r.routes)])).slice(0, 5);
			prev.apps = Array.from(new Set([...prev.apps, ...strs(r.apps)])).slice(0, 5);
			if (first && (!prev.first || first < prev.first)) prev.first = first;
			if (last && (!prev.last || last > prev.last)) prev.last = last;
			prev.tactic = tacticOfClient(prev.attacks, prev.categories);
			continue;
		}
		out.set(shown, {
			client: shown,
			network,
			masked: !clientIps,
			kind: str(r.kind) || "unknown",
			events: n(r.events),
			blocked: n(r.blocked),
			monitored: n(r.monitored),
			categories,
			attacks,
			routes: strs(r.routes).slice(0, 5),
			apps: strs(r.apps).slice(0, 5),
			first,
			last,
			tactic: tacticOfClient(attacks, categories),
			active: null,
		});
	}
	for (const c of Array.from(out.values())) {
		const hit = active.find((a) => a.targetKind === "client_ip" && (!a.expiresAt || Date.parse(a.expiresAt) > now) && (covers(a.target, c.client) || covers(c.client, a.target)));
		if (hit) c.active = { id: hit.id, outcome: hit.outcome === "blocked" ? "blocked" : "challenged", expiresAt: hit.expiresAt };
	}
	return Array.from(out.values()).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? ""));
}

/** Every bucket of the window, Edge and RASP decisions added together. */
export function seriesOf(traffic: Pick<TrafficRaw, "series" | "raspSeries" | "stepSeconds" | "start" | "end">): SccSeriesPoint[] {
	const step = traffic.stepSeconds * 1000;
	const start = Math.floor(Date.parse(traffic.start) / step) * step;
	const end = Date.parse(traffic.end);
	const points = new Map<number, SccSeriesPoint>();
	for (let t = start; t <= end && points.size < 1000; t += step) points.set(t, { at: new Date(t).toISOString(), blocked: 0, monitored: 0 });
	const add = (at: unknown, blocked: number, monitored: number) => {
		const iso = isoOf(at);
		if (!iso) return;
		const t = Math.floor(Date.parse(iso) / step) * step;
		const p = points.get(t) ?? { at: new Date(t).toISOString(), blocked: 0, monitored: 0 };
		p.blocked += blocked;
		p.monitored += monitored;
		points.set(t, p);
	};
	for (const r of traffic.series ?? []) {
		const key = str(r.key);
		add(r.at, key === "blocked" ? n(r.count) : 0, key === "blocked" ? 0 : n(r.count));
	}
	for (const r of traffic.raspSeries ?? []) add(r.at, n(r.blocked), n(r.monitored));
	return Array.from(points.entries())
		.sort((a, b) => a[0] - b[0])
		.map(([, p]) => p);
}

const maskedTarget = (a: { targetKind: string; target: string }, clientIps: boolean) => (clientIps || a.targetKind !== "client_ip" ? a.target : maskTarget("client_ip", a.target));

export type ComposeInput = { window: SccWindow; now: Date; traffic: TrafficRaw; live: LiveRaw; access: SccAccess; cachedSeconds: number };

/** The answer for one caller, from the cached halves. Pure. */
export function composeSnapshot({ window, now, traffic, live, access, cachedSeconds }: ComposeInput): SccSnapshot {
	const t = now.getTime();
	const active = live.active ?? [];
	const clients = traffic.clients ? clientsFor(traffic.clients, access.clientIps, access.rules ? active : [], t) : null;
	const activeRows = (traffic.clients ?? []).filter((r) => {
		const last = isoOf(r.last);
		return last && t - Date.parse(last) <= SCC_LIMITS.activeNowMs;
	});
	const activeNow = access.clientIps ? activeRows.length : new Set(activeRows.map((r) => networkOf(str(r.client), str(r.network)))).size;
	const activeNowCapped = (traffic.clients?.length ?? 0) >= SCC_LIMITS.clients && activeRows.length === traffic.clients?.length;

	// RASP: by app and attack, and the latest groups for the feed.
	const raspAttacks = (traffic.raspAttacks ?? []).map((r) => ({ app: str(r.app), attack: str(r.attack), events: n(r.events), blocked: n(r.blocked), monitored: n(r.monitored) }));
	const raspTotals = raspAttacks.reduce((s, r) => ({ blocked: s.blocked + r.blocked, monitored: s.monitored + r.monitored }), { blocked: 0, monitored: 0 });
	const raspGroups = new Map<string, SccRaspGroup>();
	for (const r of traffic.raspRecent ?? []) {
		const key = `${str(r.app)}\u0001${str(r.attack)}`;
		const at = isoOf(r.occurred);
		const g = raspGroups.get(key) ?? { app: str(r.app), attack: str(r.attack), events: 0, blocked: 0, monitored: 0, last: at, tactic: tacticOfAttack(str(r.attack)) };
		const count = Math.max(1, n(r.count));
		g.events += count;
		if (str(r.decision) === "blocked") g.blocked += count;
		else g.monitored += count;
		if (at && (!g.last || at > g.last)) g.last = at;
		raspGroups.set(key, g);
	}

	// Edge decisions over the window, from the series (one read for both).
	const edge = { blocked: 0, monitored: 0, failed: 0 };
	for (const r of traffic.series ?? []) {
		const key = str(r.key);
		if (key === "blocked" || key === "monitored" || key === "failed") edge[key] += n(r.count);
	}
	const guardRows = (traffic.guard ?? []).map((r) => ({ app: str(r.app_name), outcome: str(r.outcome), events: n(r.events) }));
	const guard = traffic.guard ? guardRows.reduce((s, r) => (r.outcome in s ? { ...s, [r.outcome]: s[r.outcome as keyof typeof s] + r.events } : s), { blocked: 0, redacted: 0, warned: 0, allowed: 0 }) : null;

	// What is attacked: Edge and RASP routes together; apps by events.
	const routes = [
		...(traffic.routes ?? []).map((r) => ({ app: str(r.app), route: str(r.route), events: n(r.count), blocked: n(r.blocked), source: "edge" as const })),
		...(traffic.raspRoutes ?? []).map((r) => ({ app: str(r.app), route: str(r.route), events: n(r.events), blocked: n(r.blocked), source: "rasp" as const })),
	]
		.filter((r) => r.route || r.app)
		.sort((a, b) => b.events - a.events)
		.slice(0, SCC_LIMITS.routes);
	const appTotals = new Map<string, { app: string; events: number; blocked: number }>();
	const addApp = (app: string, events: number, blocked: number) => {
		if (!app) return;
		const a = appTotals.get(app) ?? { app, events: 0, blocked: 0 };
		a.events += events;
		a.blocked += blocked;
		appTotals.set(app, a);
	};
	for (const r of traffic.routes ?? []) addApp(str(r.app), n(r.count), n(r.blocked));
	for (const r of raspAttacks) addApp(r.app, r.events, r.blocked);
	const apps = Array.from(appTotals.values()).sort((a, b) => b.events - a.events).slice(0, SCC_LIMITS.apps);

	// Is it malicious: MITRE tactics from every source.
	const categoryCounts = new Map<EdgeCategory, number>();
	for (const r of traffic.categories ?? []) {
		const c = edgeCategoryOf(str(r.value));
		if (c !== "waf") categoryCounts.set(c, (categoryCounts.get(c) ?? 0) + n(r.count));
	}
	const wafAttacks: SccCount[] = (traffic.attacks ?? []).map((r) => ({ value: str(r.value), count: n(r.count) })).filter((c) => c.value);
	const raspByAttack = new Map<string, number>();
	for (const r of raspAttacks) raspByAttack.set(r.attack, (raspByAttack.get(r.attack) ?? 0) + r.events);
	const raspAttackCounts = Array.from(raspByAttack, ([value, count]) => ({ value, count }));
	const tactics = tacticCounts({ categories: Array.from(categoryCounts, ([category, count]) => ({ category, count })), wafAttacks, raspAttacks: raspAttackCounts });
	const attacks = [...wafAttacks, ...raspAttackCounts].sort((a, b) => b.count - a.count).slice(0, 10);
	const trafficRead = traffic.series !== null || traffic.clients !== null;

	// Respond: the feed and the queue.
	const settings = live.settings;
	const recentAll = [...(live.recent ?? []), ...(live.pending ?? []).filter((p) => !(live.recent ?? []).some((r) => r.id === p.id))];
	const queue = access.rules && live.recent && live.pending && settings ? decisionQueue([...recentAll, ...active], settings, t).map((q) => ({ ...q, target: maskedTarget(q, access.clientIps) })) : null;
	const blocks: SccBlock[] | null = live.active
		? live.active.slice(0, SCC_LIMITS.blocks).map((a) => ({ id: a.id, target: maskedTarget(a, access.clientIps), outcome: a.outcome, decidedBy: a.decidedBy, ruleName: a.ruleName, expiresAt: a.expiresAt }))
		: null;
	const windowStart = t - SCC_WINDOW_MS[window];
	const ruleEvents: SccFeedItem[] = access.rules
		? (live.recent ?? [])
				.filter((a) => Date.parse(a.createdAt) >= windowStart && ["blocked", "challenged", "alerted", "pending_approval", "undone"].includes(a.outcome))
				.slice(0, 10)
				.map((a) => ({
					kind: "rule" as const,
					id: `rule:${a.id}`,
					at: a.createdAt,
					action: { id: a.id, ruleName: a.ruleName, target: maskedTarget(a, access.clientIps), targetKind: a.targetKind, outcome: a.outcome, decidedBy: a.decidedBy, expiresAt: a.expiresAt },
				}))
		: [];
	const feed: SccFeedItem[] = [
		...(clients ?? []).map((c) => ({ kind: "edge" as const, id: `edge:${c.client}`, at: c.last, client: c })),
		...Array.from(raspGroups.values()).map((g) => ({ kind: "rasp" as const, id: `rasp:${g.app}:${g.attack}`, at: g.last, group: g })),
		...ruleEvents,
	]
		.sort((a, b) => (b.at ?? "").localeCompare(a.at ?? ""))
		.slice(0, SCC_LIMITS.feed);

	const analyst = access.analyst ? live.analyst : null;
	const caseCounts = live.cases;
	const pending = queue ? queue.filter((q) => q.kind === "pending").length : 0;
	const threat = threatLevel({
		activeNow,
		raspMonitored: raspTotals.monitored,
		edgeMonitored: edge.monitored,
		pending,
		critical: analyst?.critical ?? 0,
		warning: analyst?.warning ?? 0,
	});
	const aiRows = (traffic.ai ?? []).map((r) => ({ app: str(r.app), check: str(r.check_name), action: str(r.action), events: n(r.events) }));
	const enforcedActions: readonly string[] = AI_SECURITY_ENFORCED_ACTIONS;

	return {
		window,
		generatedAt: now.toISOString(),
		strip: {
			threat: threat.level,
			reasons: threat.reasons,
			activeNow,
			activeNowCapped,
			blocksInForce: access.rules ? live.activeCount : null,
			denyListed: access.rules ? live.denyListed : null,
			openSevere: analyst ? analyst.critical + analyst.warning : null,
			awaitingTriage: access.cases && caseCounts ? (caseCounts.byStatus.new ?? 0) : null,
			pendingDecisions: queue ? queue.length : null,
			series: seriesOf(traffic),
			stepSeconds: traffic.stepSeconds,
		},
		who: part(true, clients ? { clients, kinds: (traffic.kinds ?? []).map((r) => ({ value: str(r.value), count: n(r.count) })).filter((k) => k.value), distinct: clients.length } : null),
		what: part(true, trafficRead || traffic.raspAttacks ? { routes, apps } : null),
		data: part(true, traffic.guard ? { apps: guardRows.slice(0, SCC_LIMITS.apps * 2) } : null),
		blocked: part(true, trafficRead || traffic.raspAttacks ? { edge, rasp: raspTotals, guard } : null),
		malicious: part(true, trafficRead || traffic.raspAttacks ? { tactics, attacks } : null),
		detections: part(access.analyst, analyst ? { critical: analyst.critical, warning: analyst.warning, info: analyst.info, latest: analyst.latest, shadowAi: analyst.shadowAi } : null),
		feed,
		queue: part(access.rules, queue),
		blocks: part(access.rules, blocks),
		cases: part(
			access.cases,
			caseCounts
				? { latest: caseCounts.latest, open: Object.values(caseCounts.byStatus).reduce((a, b) => a + b, 0), awaitingTriage: caseCounts.byStatus.new ?? 0, bySeverity: caseCounts.bySeverity }
				: null
		),
		ai: part(access.aiSecurity, traffic.ai ? { checks: aiRows.slice(0, 12), enforced: aiRows.filter((r) => enforcedActions.includes(r.action)).reduce((s, r) => s + r.events, 0), total: aiRows.reduce((s, r) => s + r.events, 0) } : null),
		setup: {
			edge: (live.setup?.edgeInstances ?? 0) > 0 || (clients?.length ?? 0) > 0,
			waf: !!live.setup?.wafConfigured || edge.blocked + edge.monitored > 0,
			rasp: (live.setup?.raspApps ?? 0) > 0 || raspAttacks.length > 0,
			rules: (live.setup?.rules ?? 0) > 0,
		},
		signInGaps: live.signInGaps ?? null,
		can: { act: access.act, cases: access.casesManage, clientIps: access.clientIps },
		ai_auto_block: access.rules && settings ? { on: settings.aiAutoBlock, threshold: settings.aiThreshold } : null,
		cachedSeconds,
	};
}

// ------------------------------------------------------------------ cached entry point

export type SnapshotOptions = { reader?: TrafficReader; now?: () => Date };

export const trafficTtl = (window: SccWindow) => (window === "1h" ? SCC_CACHE_MS.traffic1h : SCC_CACHE_MS.traffic24h);

/**
 * The ClickHouse half for one environment and window, from the shared cache.
 * SHIELD: security overview — exported so the overview charts read the same
 * cached half the command center does (no second set of reads).
 */
export function cachedSccTraffic(databaseConfigId: string, window: SccWindow, withAi: boolean, options: SnapshotOptions = {}) {
	const now = options.now ?? (() => new Date());
	return sccCache.get(`${databaseConfigId}|traffic|${window}|${withAi ? "ai" : "-"}`, trafficTtl(window), () => {
		const end = now();
		return readTraffic(databaseConfigId, { start: new Date(end.getTime() - SCC_WINDOW_MS[window]), end }, withAi, options.reader);
	});
}

/** The command center for one caller: both halves from the shared cache, then what this caller may see. */
export async function securityCommandSnapshot(env: Environment, window: SccWindow, access: SccAccess, options: SnapshotOptions = {}): Promise<SccSnapshot> {
	const now = options.now ?? (() => new Date());
	const db = env.databaseConfigId;
	const ttl = trafficTtl(window);
	const [traffic, live] = await Promise.all([
		cachedSccTraffic(db, window, access.aiSecurity, options),
		sccCache.get(`${db}|live`, SCC_CACHE_MS.live, () => readLive(env, now())),
	]);
	return composeSnapshot({ window, now: now(), traffic: traffic.value, live: live.value, access, cachedSeconds: Math.round(ttl / 1000) });
}

/** After an action: the next read of this environment sees it. */
export function invalidateSecurityCommand(databaseConfigId: string) {
	sccCache.invalidate(`${databaseConfigId}|live`);
}
