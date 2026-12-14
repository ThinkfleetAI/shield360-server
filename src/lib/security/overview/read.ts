import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { cached } from "@/lib/platform/command-center/cache";
import { ch } from "@/lib/platform/collector/queries";
import { COLLECTOR_TABLES } from "@/lib/platform/collector/tables";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { covers } from "@/lib/platform/response-rules/decide";
import { cachedSccTraffic, clientsFor, isoOf, type TrafficRaw, type TrafficReader } from "@/lib/platform/security-command/read";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { EDGE_EVENT_NAME, EDGE_RULES, EDGE_RULES_OF, edgeCategoryOf } from "@/lib/security/runtime-events/shared";
import {
	bucketOf,
	bucketStarts,
	emptyLayers,
	layerOfEdgeCategory,
	layerOfRaspAttack,
	recentRatio,
	SOV_CACHE_MS,
	SOV_LIMITS,
	SOV_MAX_EXECUTION_TIME,
	SOV_REPEAT_LOOKBACK_MS,
	SOV_STEP_MS,
	SOV_WINDOW_MS,
	timeToBlock,
	type SovBlock,
	type SovBucket,
	type SovCallout,
	type SovCategory,
	type SovPart,
	type SovSnapshot,
	type SovTop,
} from "@/lib/security/overview/shared";
import { consoleLog } from "@/utils/log";

// SHIELD: security overview charts — every read behind Security → Overview
// → Charts, and the answer for one viewer. The only file of the feature that
// reaches ClickHouse or the database.
//
// Read budget (prod ClickHouse has two threads, saturated by ingest):
//
//   shared   the Security command center's own cached last-hour read
//            (cachedSccTraffic): Edge clients, routes, categories and RASP
//            attacks and routes. When the command center is open too, this
//            costs nothing more.
//   traffic  four ClickHouse reads over the last hour and no more, each a
//            GROUP BY with a LIMIT and max_execution_time 10: Edge decisions
//            per 5 minutes by rule, RASP findings per 5 minutes by attack, the
//            busiest client networks and the busiest countries. Kept 30 s,
//            served stale for 60 s more while one refresh runs.
//   live     Postgres, indexed and bounded: the last hour's blocks and
//            challenges (time to block), which of the hour's attackers an
//            automatic response acted on in the 30 days before (new versus
//            repeat), the last hour's agent tool calls (at most 2000) and
//            what is installed. Kept 15 s.
//
// Nothing reads more than the last hour of raw events: a longer window needs
// a security rollup first. Every key names the environment; nothing in a
// request names one. What a viewer may see is applied after the cache.

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };
const CH_SETTINGS = { max_execution_time: SOV_MAX_EXECUTION_TIME };

export type OverviewReader = TrafficReader;

export const defaultOverviewReader: OverviewReader = {
	traces: async (databaseConfigId, build) => {
		const scope = await traceReadScope(databaseConfigId);
		const { sql, params } = build(scope.table);
		const { data, err } = await queryScopedTracesSql(sql, scope, databaseConfigId, { query_params: params, clickhouse_settings: CH_SETTINGS });
		if (err) throw new Error("Edge events could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
	collector: async (databaseConfigId, query) => {
		if (!query.includes(tenantPredicate(databaseConfigId))) throw new Error("A collector query was about to run without its tenant filter.");
		const { data, err } = await intelligenceDataCollector({ query, clickhouse_settings: CH_SETTINGS }, "query", databaseConfigId);
		if (err) throw new Error("Collector events could not be read.");
		return (Array.isArray(data) ? data : []) as Row[];
	},
};

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};
const attempt = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
	try {
		return await fn();
	} catch (err) {
		consoleLog(`Security overview read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
};

// ------------------------------------------------------------------ SQL

const ev = (k: string) => `ev_attrs['${k}']`;
const FROM = (table: string) => `FROM ${table} ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs`;
const DECISION = `multiIf(endsWith(${ev("shield360.edge.rule")}, '.failed'), 'failed', ${ev("shield360.edge.rule")} = 'waf.blocked' OR ${ev("shield360.edge.decision")} IN ('blocked', 'challenged'), 'blocked', 'monitored')`;
const WHERE = `Timestamp >= toDateTime64({start:UInt64}, 9) AND Timestamp <= toDateTime64({end:UInt64}, 9) AND has(Events.Name, '${EDGE_EVENT_NAME}') AND ev_name = '${EDGE_EVENT_NAME}' AND ${ev("shield360.edge.rule")} IN {rules:Array(String)}`;
const windowParams = (end: Date) => ({ start: Math.floor((end.getTime() - SOV_WINDOW_MS) / 1000), end: Math.ceil(end.getTime() / 1000), rules: EDGE_RULES, step: SOV_STEP_MS / 1000 });

/** Edge decisions per 5 minutes, by rule. */
export function edgeSeriesQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT toString(toStartOfInterval(ev_ts, toIntervalSecond({step:UInt32}))) AS at, ${ev("shield360.edge.rule")} AS rule, ${DECISION} AS decision, count() AS count
			${FROM(table)} WHERE ${WHERE} GROUP BY at, rule, decision ORDER BY at LIMIT ${SOV_LIMITS.series}`,
		params: windowParams(end),
	};
}

/** The busiest client networks (or addresses, where no network is reported). */
export function networksQuery(table: string, end: Date): Built {
	const client = `if(${ev("shield360.edge.client.network")} != '', ${ev("shield360.edge.client.network")}, ${ev("shield360.edge.client.ip")})`;
	return {
		sql: `SELECT ${client} AS network, count() AS count, countIf(${DECISION} = 'blocked') AS blocked ${FROM(table)} WHERE ${WHERE} AND network != '' GROUP BY network ORDER BY count DESC LIMIT ${SOV_LIMITS.networks}`,
		params: windowParams(end),
	};
}

/** The busiest countries flagged events came from. */
export function countriesQuery(table: string, end: Date): Built {
	return {
		sql: `SELECT SpanAttributes['shield360.edge.geo.country'] AS country, count() AS count, countIf(${DECISION} = 'blocked') AS blocked ${FROM(table)} WHERE ${WHERE} GROUP BY country ORDER BY count DESC LIMIT ${SOV_LIMITS.countries}`,
		params: windowParams(end),
	};
}

/** RASP findings per 5 minutes, by attack and decision. */
export function raspSeriesQuery(databaseConfigId: string, end: Date): string {
	return `SELECT toString(toStartOfInterval(occurred_at, toIntervalSecond(${SOV_STEP_MS / 1000}))) AS at, attack, decision, sum(count) AS count
		FROM ${COLLECTOR_TABLES.raspEvents} FINAL WHERE ${tenantPredicate(databaseConfigId)} AND occurred_at >= ${ch(new Date(end.getTime() - SOV_WINDOW_MS))} AND occurred_at <= ${ch(end)}
		GROUP BY at, attack, decision ORDER BY at LIMIT ${SOV_LIMITS.series}`;
}

// ------------------------------------------------------------------ reads

export type OverviewTraffic = { at: string; edgeSeries: Row[] | null; raspSeries: Row[] | null; networks: Row[] | null; countries: Row[] | null };

export async function readOverviewTraffic(databaseConfigId: string, end: Date, reader: OverviewReader = defaultOverviewReader): Promise<OverviewTraffic> {
	const [edgeSeries, raspSeries, networks, countries] = await Promise.all([
		attempt("edge_series", () => reader.traces(databaseConfigId, (t) => edgeSeriesQuery(t, end))),
		attempt("rasp_series", () => reader.collector(databaseConfigId, raspSeriesQuery(databaseConfigId, end))),
		attempt("networks", () => reader.traces(databaseConfigId, (t) => networksQuery(t, end))),
		attempt("countries", () => reader.traces(databaseConfigId, (t) => countriesQuery(t, end))),
	]);
	return { at: end.toISOString(), edgeSeries, raspSeries, networks, countries };
}

export type OverviewLive = {
	blocks: { target: string; createdAt: string }[] | null;
	calls: { createdAt: string; status: string; agentId: string; agentName: string }[] | null;
	setup: { edge: boolean; rasp: boolean; gateway: boolean } | null;
};

export async function readOverviewLive(databaseConfigId: string, end: Date): Promise<OverviewLive> {
	const since = new Date(end.getTime() - SOV_WINDOW_MS);
	const [blocks, calls, setup] = await Promise.all([
		attempt("blocks", async () =>
			(
				await prisma.responseAction.findMany({
					where: { databaseConfigId, targetKind: "client_ip", outcome: { in: ["blocked", "challenged"] }, createdAt: { gte: since } },
					orderBy: { createdAt: "desc" },
					take: SOV_LIMITS.blocks,
					select: { target: true, createdAt: true },
				})
			).map((b) => ({ target: b.target, createdAt: b.createdAt.toISOString() }))
		),
		attempt("agent_calls", async () =>
			(
				await prisma.gatewayAction.findMany({
					where: { databaseConfigId, createdAt: { gte: since } },
					orderBy: { createdAt: "desc" },
					take: SOV_LIMITS.agentCalls,
					select: { createdAt: true, status: true, agentId: true, agentName: true },
				})
			).map((c) => ({ createdAt: c.createdAt.toISOString(), status: c.status, agentId: c.agentId, agentName: c.agentName }))
		),
		attempt("setup", async () => {
			const [edge, rasp, agents] = await Promise.all([
				prisma.edgeInstance.count({ where: { databaseConfigId } }),
				prisma.raspSetting.count({ where: { databaseConfigId } }),
				prisma.agentIdentity.count({ where: { databaseConfigId } }),
			]);
			return { edge: edge > 0, rasp: rasp > 0, gateway: agents > 0 };
		}),
	]);
	return { blocks, calls, setup };
}

/** Which of these clients (or their networks) an automatic response acted on in the 30 days before the window. */
export async function readRepeat(databaseConfigId: string, targets: string[], end: Date): Promise<Set<string> | null> {
	if (!targets.length) return new Set();
	return attempt("repeat", async () => {
		const start = new Date(end.getTime() - SOV_WINDOW_MS);
		const rows = await prisma.responseAction.findMany({
			where: { databaseConfigId, targetKind: "client_ip", target: { in: targets.slice(0, SOV_LIMITS.repeatLookup) }, createdAt: { gte: new Date(start.getTime() - SOV_REPEAT_LOOKBACK_MS), lt: start } },
			take: SOV_LIMITS.repeatLookup,
			select: { target: true },
		});
		return new Set(rows.map((r) => r.target));
	});
}

// ------------------------------------------------------------------ compose (pure)

export type OverviewAccess = { agents: boolean; rules: boolean; clientIps: boolean };

const networkOf = (client: string, network: string) => network || client;

export function composeOverview(input: { now: Date; scc: TrafficRaw | null; traffic: OverviewTraffic; live: OverviewLive; repeat: Set<string> | null; access: OverviewAccess; cachedSeconds: number }): SovSnapshot {
	const { now, scc, traffic, live, repeat, access } = input;
	const starts = bucketStarts(now.getTime());
	const blank = (): SovBucket[] => starts.map((t) => ({ at: new Date(t).toISOString(), blocked: emptyLayers(), allowed: emptyLayers() }));
	const index = new Map(starts.map((t, i) => [t, i]));

	// Attacks over time, by layer and by category, blocked or allowed.
	let attacks: SovSnapshot["attacks"];
	const raspByAttackSeries = new Map<string, number[]>();
	const edgeTrapSeries = starts.map(() => 0);
	if (traffic.edgeSeries === null && traffic.raspSeries === null) attacks = { state: "failed" };
	else {
		const buckets = blank();
		const byCategory: Record<string, SovBucket[]> = {};
		const categories = new Map<string, SovCategory>();
		const add = (key: string, layer: SovCategory["layer"], source: SovCategory["source"], at: unknown, blocked: boolean, count: number) => {
			const t = bucketOf(isoOf(at), starts);
			const c = categories.get(key) ?? { key, layer, source, blocked: 0, allowed: 0 };
			if (blocked) c.blocked += count;
			else c.allowed += count;
			categories.set(key, c);
			if (t === null) return;
			const i = index.get(t)!;
			const target = blocked ? "blocked" : "allowed";
			buckets[i][target][layer] += count;
			byCategory[key] = byCategory[key] ?? blank();
			byCategory[key][i][target][layer] += count;
		};
		for (const r of traffic.edgeSeries ?? []) {
			const decision = str(r.decision);
			if (decision === "failed") continue;
			const category = edgeCategoryOf(str(r.rule));
			add(`edge:${category}`, layerOfEdgeCategory(category), "edge", r.at, decision === "blocked", n(r.count));
			if ((EDGE_RULES_OF.decoy as readonly string[]).includes(str(r.rule))) {
				const t = bucketOf(isoOf(r.at), starts);
				if (t !== null) edgeTrapSeries[index.get(t)!] += n(r.count);
			}
		}
		for (const r of traffic.raspSeries ?? []) {
			const attack = str(r.attack);
			add(`rasp:${attack}`, layerOfRaspAttack(attack), "rasp", r.at, str(r.decision) === "blocked", n(r.count));
			const t = bucketOf(isoOf(r.at), starts);
			if (t !== null) {
				const s = raspByAttackSeries.get(attack) ?? starts.map(() => 0);
				s[index.get(t)!] += n(r.count);
				raspByAttackSeries.set(attack, s);
			}
		}
		attacks = { state: "ok", data: { buckets, categories: Array.from(categories.values()).sort((a, b) => b.blocked + b.allowed - (a.blocked + a.allowed)), byCategory } };
	}

	// What is attacked most: apps and routes, Edge and RASP together.
	let targets: SovSnapshot["targets"] = { state: "failed" };
	if (scc && (scc.routes || scc.raspAttacks || scc.raspRoutes)) {
		const apps = new Map<string, SovTop>();
		const addApp = (app: string, events: number, blocked: number) => {
			if (!app) return;
			const a = apps.get(app) ?? { key: app, label: app, events: 0, blocked: 0 };
			a.events += events;
			a.blocked += blocked;
			apps.set(app, a);
		};
		for (const r of scc.routes ?? []) addApp(str(r.app), n(r.count), n(r.blocked));
		for (const r of scc.raspAttacks ?? []) addApp(str(r.app), n(r.events), n(r.blocked));
		const routes: SovTop[] = [
			...(scc.routes ?? []).map((r) => ({ key: `edge:${str(r.app)}:${str(r.route)}`, label: str(r.route), detail: str(r.app), events: n(r.count), blocked: n(r.blocked) })),
			...(scc.raspRoutes ?? []).map((r) => ({ key: `rasp:${str(r.app)}:${str(r.route)}`, label: str(r.route), detail: str(r.app), events: n(r.events), blocked: n(r.blocked) })),
		]
			.filter((r) => r.label)
			.sort((a, b) => b.events - a.events)
			.slice(0, SOV_LIMITS.top);
		targets = { state: "ok", data: { apps: Array.from(apps.values()).sort((a, b) => b.events - a.events).slice(0, SOV_LIMITS.top), routes } };
	}

	// Who attacks: clients (as the viewer may see them), networks, countries.
	const clientList = scc?.clients ? clientsFor(scc.clients, access.clientIps, [], now.getTime()) : null;
	const actors: SovSnapshot["actors"] =
		!clientList && !traffic.networks && !traffic.countries
			? { state: "failed" }
			: {
					state: "ok",
					data: {
						clients: (clientList ?? [])
							.slice()
							.sort((a, b) => b.events - a.events)
							.slice(0, SOV_LIMITS.top)
							.map((c) => ({ key: c.client, label: c.client, events: c.events, blocked: c.blocked, detail: c.kind })),
						networks: (traffic.networks ?? []).map((r) => {
							const raw = str(r.network);
							// A row that is a full address (no network reported) shows as its network to viewers who may not see addresses.
							const label = raw.includes("/") || access.clientIps ? raw : networkOfAddress(raw);
							return { key: label, label, events: n(r.count), blocked: n(r.blocked) };
						}),
						countries: (traffic.countries ?? []).map((r) => ({ key: str(r.country) || "unknown", label: str(r.country), events: n(r.count), blocked: n(r.blocked) })),
						masked: !access.clientIps,
					},
				};

	// Time to block: from a client's first flagged event this hour to the block or challenge on it.
	let ttb: SovSnapshot["timeToBlock"];
	if (!access.rules) ttb = { state: "denied" };
	else if (!live.blocks || !scc?.clients) ttb = { state: "failed" };
	else {
		const seconds: number[] = [];
		const blocks: SovBlock[] = [];
		let unmatched = 0;
		for (const b of live.blocks) {
			const row = scc.clients.find((c) => covers(b.target, str(c.client)) || covers(b.target, networkOf(str(c.client), str(c.network))));
			const first = row ? isoOf(row.first) : null;
			if (!first) {
				unmatched += 1;
				continue;
			}
			const took = Math.max(0, (Date.parse(b.createdAt) - Date.parse(first)) / 1000);
			seconds.push(took);
			// The target as the viewer may see it: a full address only with the address permission.
			if (blocks.length < SOV_LIMITS.blocksShown) blocks.push({ target: b.target.includes("/") || access.clientIps ? b.target : networkOfAddress(b.target), seconds: took, at: b.createdAt });
		}
		ttb = { state: "ok", data: { ...timeToBlock(seconds), matched: seconds.length, unmatched, blocks } };
	}

	// AI agents: tool calls and denials over time, the agents denied most.
	let agents: SovSnapshot["agents"];
	if (!access.agents) agents = { state: "denied" };
	else if (!live.calls) agents = { state: "failed" };
	else if (!live.calls.length && live.setup && !live.setup.gateway) agents = { state: "not_installed" };
	else {
		const buckets = starts.map((t) => ({ at: new Date(t).toISOString(), calls: 0, denied: 0 }));
		const byAgent = new Map<string, SovTop>();
		for (const c of live.calls) {
			const t = bucketOf(c.createdAt, starts);
			const denied = c.status === "denied";
			if (t !== null) {
				const b = buckets[index.get(t)!];
				b.calls += 1;
				if (denied) b.denied += 1;
			}
			const a = byAgent.get(c.agentId) ?? { key: c.agentId, label: c.agentName || c.agentId, events: 0, blocked: 0 };
			a.events += 1;
			if (denied) a.blocked += 1;
			byAgent.set(c.agentId, a);
		}
		agents = {
			state: "ok",
			data: {
				buckets,
				top: Array.from(byAgent.values()).sort((a, b) => b.blocked - a.blocked || b.events - a.events).slice(0, SOV_LIMITS.top),
				calls: live.calls.length,
				denied: live.calls.filter((c) => c.status === "denied").length,
			},
		};
	}

	// Traps and honeypots: Edge decoys and RASP decoy paths.
	let traps: SovSnapshot["traps"];
	if (traffic.edgeSeries === null && traffic.raspSeries === null) traps = { state: "failed" };
	else {
		const rasp = raspByAttackSeries.get("deception") ?? starts.map(() => 0);
		const buckets = starts.map((t, i) => ({ at: new Date(t).toISOString(), count: edgeTrapSeries[i] + rasp[i] }));
		traps = {
			state: "ok",
			data: {
				total: buckets.reduce((s, b) => s + b.count, 0),
				buckets,
				clients: (clientList ?? [])
					.filter((c) => c.categories.includes("decoy"))
					.slice(0, SOV_LIMITS.top)
					.map((c) => ({ key: c.client, label: c.client, events: c.events, blocked: c.blocked })),
			},
		};
	}

	// New versus repeat attackers: repeat = an automatic response acted on it in the 30 days before this hour.
	let attackers: SovSnapshot["attackers"];
	if (!access.rules) attackers = { state: "denied" };
	else if (!scc?.clients || repeat === null) attackers = { state: "failed" };
	else {
		const rows = scc.clients.filter((c) => n(c.blocked) + n(c.monitored) > 0);
		const seen = (c: Row) => repeat.has(str(c.client)) || repeat.has(str(c.network));
		const repeated = rows.filter(seen).length;
		// The clients behind each part, as the viewer may see them (a network without the address permission).
		const listOf = (want: boolean): SovTop[] => {
			const out = new Map<string, SovTop>();
			for (const c of rows) {
				if (seen(c) !== want) continue;
				const raw = str(c.client);
				const shown = access.clientIps ? raw : networkOf(raw, str(c.network)).includes("/") ? networkOf(raw, str(c.network)) : networkOfAddress(raw);
				if (!shown) continue;
				const prev = out.get(shown) ?? { key: shown, label: shown, events: 0, blocked: 0 };
				prev.events += n(c.blocked) + n(c.monitored);
				prev.blocked += n(c.blocked);
				out.set(shown, prev);
			}
			return Array.from(out.values()).sort((a, b) => b.events - a.events).slice(0, SOV_LIMITS.top);
		};
		attackers = { state: "ok", data: { total: rows.length, repeat: repeated, fresh: rows.length - repeated, sample: scc.clients.length, freshClients: listOf(false), repeatClients: listOf(true) } };
	}

	return {
		generatedAt: now.toISOString(),
		windowSeconds: SOV_WINDOW_MS / 1000,
		stepSeconds: SOV_STEP_MS / 1000,
		callouts: calloutsOf(scc, raspByAttackSeries, attacks, traps, agents, clientList?.[0]?.client ?? ""),
		attacks,
		targets,
		actors,
		timeToBlock: ttb,
		agents,
		traps,
		attackers,
		failed: [
			...(!scc ? (["shared"] as const) : []),
			...(traffic.edgeSeries === null ? (["edge_series"] as const) : []),
			...(traffic.raspSeries === null ? (["rasp_series"] as const) : []),
			...(traffic.networks === null ? (["networks"] as const) : []),
			...(traffic.countries === null ? (["countries"] as const) : []),
			...(live.blocks === null ? (["blocks"] as const) : []),
			...(live.calls === null ? (["agent_calls"] as const) : []),
			...(access.rules && repeat === null ? (["repeat"] as const) : []),
		],
		can: { clientIps: access.clientIps },
		cachedSeconds: input.cachedSeconds,
	};
}

function networkOfAddress(address: string): string {
	if (address.includes(":")) return `${address.split(":").slice(0, 3).join(":")}::/48`;
	const parts = address.split(".");
	return parts.length === 4 ? `${parts.slice(0, 3).join(".")}.0/24` : address;
}

/** The plain sentences at the top: the biggest things of the hour, with how the last ten minutes compare. */
function calloutsOf(
	scc: TrafficRaw | null,
	raspSeries: Map<string, number[]>,
	attacks: SovSnapshot["attacks"],
	traps: SovSnapshot["traps"],
	agents: SovSnapshot["agents"],
	_topClient: string
): SovCallout[] {
	const out: SovCallout[] = [];
	const rasp = (scc?.raspAttacks ?? []).map((r) => ({ app: str(r.app), attack: str(r.attack), blocked: n(r.blocked), monitored: n(r.monitored) }));
	const topBlocked = rasp.filter((r) => r.blocked > 0).sort((a, b) => b.blocked - a.blocked)[0];
	if (topBlocked) out.push({ id: "rasp_blocked", tone: "blocked", kind: "rasp_blocked", count: topBlocked.blocked, subject: topBlocked.app, attack: topBlocked.attack, ratio: recentRatio(raspSeries.get(topBlocked.attack) ?? []) });
	const topThrough = rasp.filter((r) => r.monitored > 0).sort((a, b) => b.monitored - a.monitored)[0];
	if (topThrough) out.push({ id: "rasp_through", tone: "attack", kind: "rasp_through", count: topThrough.monitored, subject: topThrough.app, attack: topThrough.attack, ratio: recentRatio(raspSeries.get(topThrough.attack) ?? []) });
	if (attacks.state === "ok") {
		const edge = attacks.data.categories.filter((c) => c.source === "edge");
		const blocked = edge.reduce((s, c) => s + c.blocked, 0);
		const through = edge.filter((c) => c.layer === "edge_waf").reduce((s, c) => s + c.allowed, 0);
		const series = attacks.data.buckets.map((b) => b.blocked.edge_waf + b.blocked.edge_rules + b.blocked.defend);
		if (through > 0) out.push({ id: "edge_through", tone: "attack", kind: "edge_through", count: through, subject: "", attack: "", ratio: recentRatio(attacks.data.buckets.map((b) => b.allowed.edge_waf)) });
		if (blocked > 0) out.push({ id: "edge_blocked", tone: "blocked", kind: "edge_blocked", count: blocked, subject: "", attack: "", ratio: recentRatio(series) });
	}
	if (traps.state === "ok" && traps.data.total > 0) out.push({ id: "traps", tone: "suspicious", kind: "traps", count: traps.data.total, subject: "", attack: "", ratio: recentRatio(traps.data.buckets.map((b) => b.count)) });
	if (agents.state === "ok" && agents.data.denied > 0) out.push({ id: "agent_denied", tone: "blocked", kind: "agent_denied", count: agents.data.denied, subject: agents.data.top[0]?.label ?? "", attack: "", ratio: recentRatio(agents.data.buckets.map((b) => b.denied)) });
	const rank = { attack: 3, blocked: 2, suspicious: 1 } as const;
	return out.sort((a, b) => rank[b.tone] - rank[a.tone] || b.count - a.count).slice(0, 4);
}

// ------------------------------------------------------------------ cached entry point

export type OverviewOptions = { now?: () => Date; reader?: OverviewReader };

export async function securityOverview(databaseConfigId: string, access: OverviewAccess, options: OverviewOptions = {}): Promise<SovSnapshot> {
	const now = options.now ?? (() => new Date());
	const t = now().getTime();
	const [scc, traffic, live] = await Promise.all([
		cachedSccTraffic(databaseConfigId, "1h", false, { now, reader: options.reader })
			.then((r) => r.value)
			.catch(() => null),
		cached(`${databaseConfigId}|secoverview|traffic`, SOV_CACHE_MS.traffic, () => readOverviewTraffic(databaseConfigId, now(), options.reader), t, SOV_CACHE_MS.stale),
		cached(`${databaseConfigId}|secoverview|live`, SOV_CACHE_MS.live, () => readOverviewLive(databaseConfigId, now()), t, SOV_CACHE_MS.stale),
	]);
	const targets = access.rules && scc?.clients ? Array.from(new Set(scc.clients.flatMap((c) => [str(c.client), str(c.network)]).filter(Boolean))) : [];
	const repeat = access.rules ? await cached(`${databaseConfigId}|secoverview|repeat`, SOV_CACHE_MS.live, () => readRepeat(databaseConfigId, targets, now()), t, SOV_CACHE_MS.stale) : null;
	return composeOverview({ now: now(), scc, traffic, live, repeat, access, cachedSeconds: Math.round(SOV_CACHE_MS.traffic / 1000) });
}
