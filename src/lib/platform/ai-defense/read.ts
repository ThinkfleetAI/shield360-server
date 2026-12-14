import prisma from "@/lib/prisma";
import { intelligenceDataCollector } from "@/lib/platform/common";
import { cached } from "@/lib/platform/command-center/cache";
import { tenantPredicate } from "@/lib/platform/collector/tenant";
import { maskTarget } from "@/lib/platform/response-rules/judge";
import { toActionView, type Environment } from "@/lib/platform/response-rules/store";
import { queryScopedTracesSql, traceReadScope } from "@/lib/platform/traces/clickhouse-read";
import { raspCommandQueries } from "@/lib/security/rasp/report";
import { buildEdgeInsightQueries, buildWafQueries, type RuntimeWindow } from "@/lib/security/runtime-events/shared";
// SHIELD: phase 3 registers its rogue provider on import.
import "@/lib/platform/rogue/register";
// SHIELD: protection triangle — caught at Edge, in the app, or by both.
import { buildTriangleQuery, triangleCaught } from "@/lib/platform/edge/triangle-view";
// SHIELD: dynamic honeypots — Edge's trap hits register their provider on import.
import "@/lib/platform/edge/honeypots-provider";
// SHIELD: host agent — "caught on host".
import "@/lib/platform/host-agent/register";
import { aiDefenseProviders, type ClientTypeReading, type HostReading, type ProviderScope, type RogueScore, type TrapReading, type HoneypotReading } from "@/lib/platform/ai-defense/providers";
import {
	AID_CACHE_MS,
	AID_LIMITS,
	AID_SPEND_AT_RISK_SHARE,
	AID_WINDOW_MS,
	type AidAgent,
	type AidAttackers,
	type AidCount,
	type AidIncidents,
	type AidPart,
	type AidQueue,
	type AidQueueItem,
	type AidRoster,
	type AidSnapshot,
	type ClientTypeCounts,
	type ProtectionState,
} from "@/lib/platform/ai-defense/shared";
import { attentionOf, statusOf } from "@/lib/platform/ai-defense/attention";
import { consoleLog } from "@/utils/log";

// SHIELD: AI Defense command center — the one aggregate read behind
// /security/ai-defense.
//
// Read budget (prod ClickHouse has two threads, saturated by ingest):
//
//   traffic   ClickHouse, five reads, all over the last hour and no more,
//             each a GROUP BY with a fixed or LIMITed number of rows and
//             max_execution_time 10: Edge events by rule, by client kind, by
//             decision and by WAF attack category (span events on the Edge
//             request span, bounded by Timestamp), and RASP events by app and
//             attack (the collector's RASP table, bounded by occurred_at).
//             Every read goes through dataCollector, so query_log names the
//             caller (clickhouse/caller-tag.ts). Kept 15 s.
//   live      Postgres, indexed and bounded (agent identities, gateway
//             actions and authorization decisions of the last hour, today's
//             agent spend, kill switches, pending approvals, open cases,
//             inbound agent decisions of the last hour). Kept 10 s.
//   external  the providers (providers.ts) for parts other work produces.
//
// Each half is cached per environment in the command-center cache with
// stale-while-revalidate, so N viewers of one environment cost one set of
// reads per ttl. What a viewer may see is applied after the cache, per
// request. __tests__/lib/platform/ai-defense/read-budget.test.ts holds every
// ClickHouse read here to its bound.

type Row = Record<string, unknown>;
type Built = { sql: string; params: Record<string, unknown> };

/** What the caller's role reaches. Not knowing is not permission. */
export type AidAccess = {
	/** Edge, RASP and decoy events (compliance.dataprotection.view). */
	traffic: boolean;
	/** Agent identities, decisions, spend, kill switches, inbound agents (agent_authorization.read). */
	agents: boolean;
	/** The kill switch (agent_authorization.manage). */
	killSwitch: boolean;
	/** Response-rule records waiting for approval (collector.read). */
	responseRules: boolean;
	/** Approve or reject them (collector.manage). */
	act: boolean;
	/** Gateway tool calls waiting for approval (agent_access.read). */
	approvals: boolean;
	decideApprovals: boolean;
	/** RASP decisions are made on the RASP queue (policies.manage). */
	decideRasp: boolean;
	cases: boolean;
	/** Full client addresses (canSeeClientIps). */
	clientIps: boolean;
};

export const NO_AID_ACCESS: AidAccess = Object.freeze({
	traffic: false,
	agents: false,
	killSwitch: false,
	responseRules: false,
	act: false,
	approvals: false,
	decideApprovals: false,
	decideRasp: false,
	cases: false,
	clientIps: false,
});

// ------------------------------------------------------------------ ClickHouse half

/** The hard limits every ClickHouse read in this feature is held to. */
export const AID_CH_BOUND = { windowMs: AID_WINDOW_MS, maxExecutionTime: 10 } as const;
const CH_SETTINGS = { max_execution_time: AID_CH_BOUND.maxExecutionTime };

export type AidTrafficReader = {
	traces: (databaseConfigId: string, build: (table: string) => Built) => Promise<Row[]>;
	collector: (databaseConfigId: string, query: string) => Promise<Row[]>;
};

export const defaultAidTrafficReader: AidTrafficReader = {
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

export type AidTrafficRaw = {
	start: string;
	end: string;
	rules: Row[] | null;
	kinds: Row[] | null;
	decisions: Row[] | null;
	wafAttacks: Row[] | null;
	raspAttacks: Row[] | null;
	/** SHIELD: protection triangle — caught at Edge, in the app, or by both (absent: not read). */
	triangle?: Row[] | null;
};

/** The hour ending at `end`, never longer. */
export const aidWindow = (end: Date): RuntimeWindow => ({ start: new Date(end.getTime() - AID_CH_BOUND.windowMs), end });

/** Two reads at a time at most: the cluster is small. */
async function inPairs<T>(work: (() => Promise<T>)[]): Promise<T[]> {
	const out: T[] = new Array(work.length);
	let next = 0;
	const lane = async () => {
		while (next < work.length) {
			const i = next++;
			out[i] = await work[i]();
		}
	};
	await Promise.all([lane(), lane()]);
	return out;
}

export async function readAidTraffic(databaseConfigId: string, end: Date, reader: AidTrafficReader = defaultAidTrafficReader): Promise<AidTrafficRaw> {
	const window = aidWindow(end);
	const part = (name: string, read: () => Promise<Row[]>) => async (): Promise<Row[] | null> => {
		try {
			return await read();
		} catch (err) {
			consoleLog(`AI Defense read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
			return null;
		}
	};
	const traces = (name: string, build: (table: string) => Built) => part(name, () => reader.traces(databaseConfigId, build));
	const [rules, kinds, decisions, wafAttacks, raspAttacks, triangle] = await inPairs([
		traces("edge_rules", (t) => buildEdgeInsightQueries(t, window, {}).byCategory),
		traces("edge_kinds", (t) => buildEdgeInsightQueries(t, window, {}).clientKinds),
		traces("edge_decisions", (t) => buildWafQueries(t, window, {}, 1).summary),
		traces("waf_attacks", (t) => buildWafQueries(t, window, {}, 1).top),
		part("rasp_attacks", () => reader.collector(databaseConfigId, raspCommandQueries(databaseConfigId, window).byAppAttack)),
		// SHIELD: protection triangle — where attacks were caught.
		traces("triangle", (t) => buildTriangleQuery(t, window)),
	]);
	return { start: window.start.toISOString(), end: window.end.toISOString(), rules, kinds, decisions, wafAttacks, raspAttacks, triangle };
}

// ------------------------------------------------------------------ Postgres half

const OPEN_CASES = ["new", "investigating", "escalated"];
/** Who pulled an automatic stop (agent-authorization/auto-stop.ts AUTO_STOP_ACTOR). */
const AUTO_STOP_ACTOR = "shield360:auto-stop";

type Counted = { _count: { _all: number } };

export type AidLiveRaw = {
	agents: { id: string; name: string; lastUsedAt: Date | null; profile: { riskTier: string; killedAt: Date | null; killReason: string; killedByUserId: string | null; dailySpendUsd: number | null } | null }[] | null;
	agentTotal: number | null;
	killed: { agentId: string; agentName: string; at: Date | null; reason: string; automatic: boolean }[] | null;
	killedCount: number | null;
	gateway: { agentId: string; status: string; action: string; count: number }[] | null;
	decisions: { agentId: string; outcome: string; count: number }[] | null;
	spend: { agentId: string; today: number }[] | null;
	protectMode: string | null | undefined;
	approvals: { id: string; agentId: string; agentName: string; tool: string; createdAt: Date; expiresAt: Date }[] | null;
	responsePending: { id: string; ruleName: string; targetKind: string; target: string; createdAt: string }[] | null;
	inbound: { status: string; blocked: boolean; count: number }[] | null;
	operators: { id: string; name: string; domain: string; status: string; count: number; last: Date | null }[] | null;
	cases: { byStatus: Record<string, number>; latest: { id: string; title: string; severity: string; status: string; createdAt: Date }[] } | null;
	setup: {
		edgeInstances: number;
		edge: { name: string; health: string; lastHeartbeatAt: Date | null }[];
		raspApps: number;
		rasp: { app: string; state: ProtectionState }[];
	} | null;
};

/** What an app's runtime protection does now: blocks, only reports, or nothing. */
export function raspStateOf(r: { enabled: boolean; killSwitch: boolean; mode: string; followDefaults: boolean }, defaultMode: string): ProtectionState {
	if (!r.enabled || r.killSwitch) return "off";
	return (r.followDefaults ? defaultMode : r.mode) === "block" ? "active" : "monitor";
}

const attempt = async <T>(name: string, fn: () => Promise<T>): Promise<T | null> => {
	try {
		return await fn();
	} catch (err) {
		consoleLog(`AI Defense read failed (${name}): ${err instanceof Error ? err.name : "error"}`);
		return null;
	}
};

const startOfUtcDay = (now: Date) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));

export async function readAidLive(env: Environment, now = new Date()): Promise<AidLiveRaw> {
	const db = env.databaseConfigId;
	const since = new Date(now.getTime() - AID_WINDOW_MS);
	const [agents, agentTotal, killed, killedCount, gateway, decisions, spend, protect, approvals, responsePending, inbound, operators, cases, setup] = await Promise.all([
		attempt("agents", async () => {
			const rows = await prisma.agentIdentity.findMany({
				where: { databaseConfigId: db },
				orderBy: [{ lastUsedAt: { sort: "desc", nulls: "last" } }, { createdAt: "desc" }],
				take: AID_LIMITS.roster,
				select: { id: true, name: true, lastUsedAt: true, authorizationProfile: { select: { riskTier: true, killedAt: true, killReason: true, killedByUserId: true, dailySpendUsd: true } } },
			});
			return rows.map((r) => ({ id: r.id, name: r.name, lastUsedAt: r.lastUsedAt, profile: r.authorizationProfile ?? null }));
		}),
		attempt("agent_total", () => prisma.agentIdentity.count({ where: { databaseConfigId: db } })),
		attempt("killed", async () => {
			const rows = await prisma.agentAuthorizationProfile.findMany({
				where: { databaseConfigId: db, killedAt: { not: null } },
				orderBy: { killedAt: "desc" },
				take: AID_LIMITS.queue,
				select: { agentId: true, killedAt: true, killReason: true, killedByUserId: true, agent: { select: { name: true } } },
			});
			return rows.map((r) => ({ agentId: r.agentId, agentName: r.agent?.name ?? "", at: r.killedAt, reason: r.killReason, automatic: r.killedByUserId === AUTO_STOP_ACTOR }));
		}),
		attempt("killed_count", () => prisma.agentAuthorizationProfile.count({ where: { databaseConfigId: db, killedAt: { not: null } } })),
		attempt("gateway", async () => {
			const rows = (await prisma.gatewayAction.groupBy({ by: ["agentId", "status", "action"], where: { databaseConfigId: db, createdAt: { gte: since } }, _count: { _all: true } })) as unknown as ({
				agentId: string;
				status: string;
				action: string;
			} & Counted)[];
			return rows.map((r) => ({ agentId: r.agentId, status: r.status, action: r.action, count: r._count._all }));
		}),
		attempt("decisions", async () => {
			const rows = (await prisma.agentAuthorizationDecision.groupBy({ by: ["agentId", "outcome"], where: { databaseConfigId: db, createdAt: { gte: since } }, _count: { _all: true } })) as unknown as ({
				agentId: string;
				outcome: string;
			} & Counted)[];
			return rows.map((r) => ({ agentId: r.agentId, outcome: r.outcome, count: r._count._all }));
		}),
		attempt("spend", async () => {
			const rows = (await prisma.agentAuthorizationDecision.groupBy({
				by: ["agentId"],
				where: { databaseConfigId: db, createdAt: { gte: startOfUtcDay(now) }, dimension: "model", outcome: "allow" },
				_sum: { costUsd: true },
			})) as unknown as { agentId: string; _sum: { costUsd: number | null } }[];
			return rows.map((r) => ({ agentId: r.agentId, today: r._sum.costUsd ?? 0 }));
		}),
		attempt("protect", async () => ({ mode: (await prisma.gatewayProtectSettings.findUnique({ where: { databaseConfigId: db }, select: { mode: true } }))?.mode ?? null })),
		attempt("approvals", () =>
			prisma.gatewayApproval.findMany({
				where: { databaseConfigId: db, status: "pending", expiresAt: { gt: now } },
				orderBy: { createdAt: "desc" },
				take: AID_LIMITS.queue,
				select: { id: true, agentId: true, agentName: true, tool: true, createdAt: true, expiresAt: true },
			})
		),
		attempt("response_pending", async () => {
			const rows = await prisma.responseAction.findMany({ where: { databaseConfigId: db, outcome: "pending_approval" }, orderBy: { createdAt: "desc" }, take: AID_LIMITS.queue });
			return rows.map((r) => {
				const v = toActionView(r, now);
				return { id: v.id, ruleName: v.ruleName, targetKind: v.targetKind, target: v.target, createdAt: v.createdAt };
			});
		}),
		attempt("inbound", async () => {
			const rows = (await prisma.inboundAgentDecision.groupBy({ by: ["status", "blocked"], where: { databaseConfigId: db, checkedAt: { gte: since } }, _count: { _all: true } })) as unknown as ({
				status: string;
				blocked: boolean;
			} & Counted)[];
			return rows.map((r) => ({ status: r.status, blocked: r.blocked, count: r._count._all }));
		}),
		attempt("operators", async () => {
			const rows = (await prisma.inboundAgentDecision.groupBy({
				by: ["operatorId", "operatorName", "operatorDomain", "status"],
				where: { databaseConfigId: db, checkedAt: { gte: since }, operatorId: { not: "" } },
				_count: { _all: true },
				_max: { checkedAt: true },
				orderBy: { _max: { checkedAt: "desc" } },
				take: 100,
			})) as unknown as ({ operatorId: string; operatorName: string; operatorDomain: string; status: string; _max: { checkedAt: Date | null } } & Counted)[];
			return rows.map((r) => ({ id: r.operatorId, name: r.operatorName, domain: r.operatorDomain, status: r.status, count: r._count._all, last: r._max.checkedAt }));
		}),
		attempt("cases", async () => {
			const where = { databaseConfigId: db, status: { in: OPEN_CASES } };
			const [grouped, latest] = await Promise.all([
				prisma.securityCase.groupBy({ by: ["status"], where, _count: { _all: true } }) as unknown as Promise<({ status: string } & Counted)[]>,
				prisma.securityCase.findMany({ where, orderBy: { createdAt: "desc" }, take: AID_LIMITS.cases, select: { id: true, title: true, severity: true, status: true, createdAt: true } }),
			]);
			const byStatus: Record<string, number> = {};
			for (const g of grouped) byStatus[g.status] = (byStatus[g.status] ?? 0) + g._count._all;
			return { byStatus, latest };
		}),
		attempt("setup", async () => {
			const [edge, rasp, defaults] = await Promise.all([
				prisma.edgeInstance.findMany({ where: { databaseConfigId: db }, orderBy: { enrolledAt: "desc" }, take: AID_LIMITS.setupRows, select: { name: true, health: true, lastHeartbeatAt: true } }),
				prisma.raspSetting.findMany({ where: { databaseConfigId: db }, orderBy: { app: "asc" }, take: AID_LIMITS.setupRows, select: { app: true, enabled: true, killSwitch: true, mode: true, followDefaults: true } }),
				prisma.raspEnvironmentDefaults.findUnique({ where: { databaseConfigId: db }, select: { mode: true } }),
			]);
			return {
				edgeInstances: edge.length,
				edge: edge.map((e) => ({ name: e.name, health: e.health, lastHeartbeatAt: e.lastHeartbeatAt })),
				raspApps: rasp.length,
				rasp: rasp.map((r) => ({ app: r.app, state: raspStateOf(r, defaults?.mode ?? "monitor") })),
			};
		}),
	]);
	return {
		agents,
		agentTotal,
		killed,
		killedCount,
		gateway,
		decisions,
		spend,
		// undefined: not read; null: read, nothing set.
		protectMode: protect === null ? undefined : protect.mode,
		approvals,
		responsePending,
		inbound,
		operators,
		cases,
		setup,
	};
}

// ------------------------------------------------------------------ providers

export type AidExternalRaw = {
	clientTypes: ClientTypeReading | null | "unavailable";
	traps: TrapReading | null | "unavailable";
	rogue: Map<string, RogueScore> | null | "unavailable";
	contained: number | null | "unavailable";
	/** SHIELD: dynamic honeypots (absent: not read). */
	honeypots?: HoneypotReading | null | "unavailable";
	/** SHIELD: host agent. Optional: absent reads as unavailable. */
	hosts?: HostReading | null | "unavailable";
};

/** `traffic: false` (the agents-only view) reads the agent providers only: client types, traps, honeypots and host detections are traffic and may read ClickHouse. */
export async function readAidExternal(scope: ProviderScope, end: Date, agentIds: string[], { traffic = true }: { traffic?: boolean } = {}): Promise<AidExternalRaw> {
	const p = aiDefenseProviders();
	const window = aidWindow(end);
	const guard = async <T>(available: boolean, name: string, read: () => Promise<T>): Promise<T | null | "unavailable"> => (available ? attempt(name, read) : "unavailable");
	const [clientTypes, traps, rogue, contained, honeypots, hosts] = await Promise.all([
		guard(traffic && p.clientTypes.available, "client_types", () => p.clientTypes.read(scope, window)),
		guard(traffic && p.traps.available, "traps", () => p.traps.read(scope, window)),
		guard(p.rogue.available, "rogue", () => p.rogue.scores(scope, agentIds)),
		guard(p.rogue.available, "contained", () => p.rogue.contained(scope)),
		guard(traffic && p.honeypots.available, "honeypots", () => p.honeypots.read(scope, window)),
		guard(traffic && p.hosts.available, "hosts", () => p.hosts.read(scope, window)),
	]);
	return { clientTypes, traps, rogue, contained, honeypots, hosts };
}

// ------------------------------------------------------------------ compose (pure)

const str = (v: unknown) => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const n = (v: unknown) => {
	const x = Number(v);
	return Number.isFinite(x) ? x : 0;
};

const ruleCount = (rows: Row[] | null, rules: string[]) => (rows ?? []).filter((r) => rules.includes(str(r.value))).reduce((s, r) => s + n(r.count), 0);

const ok = <T>(data: T): AidPart<T> => ({ state: "ok", data });
const DENIED = { state: "denied" } as const;
const FAILED = { state: "failed" } as const;

/** Client types from what exists today: Edge client kinds and inbound agent decisions. */
export function derivedClientTypes(kinds: Row[] | null, inbound: AidLiveRaw["inbound"]): ClientTypeCounts {
	const kind = (k: string) => (kinds ?? []).filter((r) => str(r.value) === k).reduce((s, r) => s + n(r.count), 0);
	const status = (s: string) => (inbound ?? []).filter((r) => r.status === s).reduce((a, r) => a + r.count, 0);
	const edge = kinds !== null;
	const agents = inbound !== null;
	return {
		human: edge ? kind("browser") : null,
		// A passport or Web Bot Auth signature that verified.
		verified_agent: agents ? status("verified") : null,
		// Bots, scanners and tools Edge recognised, and callers that presented no agent identity.
		unverified_automation: edge || agents ? (edge ? kind("bot") + kind("scanner") + kind("tool") : 0) + (agents ? status("absent") : 0) : null,
		// Claimed an agent identity that failed verification.
		suspected_ai_agent: agents ? status("invalid") : null,
		unclassified: edge ? kind("unknown") : null,
	};
}

export type AidComposeInput = { now: Date; traffic: AidTrafficRaw; live: AidLiveRaw; external: AidExternalRaw; access: AidAccess; cachedSeconds: number };

export function composeAidSnapshot({ now, traffic, live, external, access, cachedSeconds }: AidComposeInput): AidSnapshot {
	const unavailable: string[] = [];
	const edgeRead = traffic.rules !== null || traffic.kinds !== null || traffic.decisions !== null;
	const raspRead = traffic.raspAttacks !== null;
	// Inbound agents are external callers: part of "AI attacking you", so they need both keys.
	const inbound = access.agents && access.traffic ? live.inbound : null;

	// ---- AI attacking you
	let attackers: AidPart<AidAttackers> = DENIED;
	let stopped: number | null = null;
	if (access.traffic) {
		if (!edgeRead && !raspRead && (!access.agents || live.inbound === null)) {
			attackers = FAILED;
			unavailable.push("attackers");
		} else {
			const fromDefend = external.clientTypes !== "unavailable" && external.clientTypes !== null ? external.clientTypes : null;
			const counts: ClientTypeCounts = fromDefend ? { ...fromDefend } : derivedClientTypes(traffic.kinds, inbound);
			const decisionCount = (key: string) => (traffic.decisions ?? []).filter((r) => str(r.key) === key).reduce((s, r) => s + n(r.count), 0);
			const raspRows = (traffic.raspAttacks ?? []).map((r) => ({ app: str(r.app), attack: str(r.attack), events: n(r.events), blocked: n(r.blocked), monitored: n(r.monitored) }));
			const raspByAttack = new Map<string, number>();
			for (const r of raspRows) raspByAttack.set(r.attack, (raspByAttack.get(r.attack) ?? 0) + r.events);
			const rasp: AidCount[] = Array.from(raspByAttack, ([value, count]) => ({ value, count }))
				.filter((c) => c.value)
				.sort((a, b) => b.count - a.count)
				.slice(0, AID_LIMITS.attacks);
			const waf: AidCount[] = (traffic.wafAttacks ?? [])
				.map((r) => ({ value: str(r.value), count: n(r.count) }))
				.filter((c) => c.value)
				.slice(0, AID_LIMITS.attacks);
			const inboundDenied = inbound ? inbound.filter((r) => r.blocked).reduce((s, r) => s + r.count, 0) : null;
			const defendTraps = external.traps !== "unavailable" && external.traps !== null ? external.traps : null;
			if (external.traps === null) unavailable.push("traps");
			if (external.clientTypes === null) unavailable.push("client_types");
			const operators = new Map<string, { id: string; name: string; domain: string; verified: number; denied: number; last: string | null }>();
			for (const o of (access.agents ? live.operators : null) ?? []) {
				const row = operators.get(o.id) ?? { id: o.id, name: o.name || o.id, domain: o.domain, verified: 0, denied: 0, last: null };
				if (o.status === "verified") row.verified += o.count;
				else row.denied += o.count;
				const last = o.last ? o.last.toISOString() : null;
				if (last && (!row.last || last > row.last)) row.last = last;
				operators.set(o.id, row);
			}
			const data: AidAttackers = {
				clientTypes: { source: fromDefend ? "defend" : "derived", counts, unit: "events" },
				decisions: {
					blocked: decisionCount("blocked"),
					challenged: ruleCount(traffic.rules, ["challenge.issued", "challenge.required", "access.challenge"]),
					monitored: decisionCount("monitored"),
					fakeCrawlers: ruleCount(traffic.rules, ["bot.fake"]),
					inboundDenied,
				},
				traps: { edgeDecoy: ruleCount(traffic.rules, ["deception.hit", "deception.suspicious", "honeypot.hit"]), raspDecoy: raspByAttack.get("deception") ?? 0, defend: defendTraps, honeypots: external.honeypots && external.honeypots !== "unavailable" ? external.honeypots : null },
				attacks: { waf, rasp, caught: triangleCaught(traffic.triangle?.[0]) },
				operators: access.agents && live.operators ? Array.from(operators.values()).sort((a, b) => (b.last ?? "").localeCompare(a.last ?? "")).slice(0, AID_LIMITS.operators) : null,
				sources: { edge: edgeRead, rasp: raspRead, inbound: access.agents ? live.inbound !== null : null },
				// SHIELD: host agent — caught on host (null: the read failed; absent: no host provider).
				...(external.hosts !== undefined && external.hosts !== "unavailable" ? { host: external.hosts } : {}),
			};
			if (external.hosts === null) unavailable.push("hosts");
			if (!edgeRead) unavailable.push("edge");
			if (!raspRead) unavailable.push("rasp");
			if (access.agents && live.inbound === null) unavailable.push("inbound");
			attackers = ok(data);
			const t = data.traps;
			stopped = t.edgeDecoy + t.raspDecoy + data.decisions.fakeCrawlers + (data.decisions.inboundDenied ?? 0) + (t.defend ? t.defend.llmTripwires + t.defend.fakeMcpTools + t.defend.tarpit : 0);
		}
	}

	// ---- Your AI
	const spendOf = new Map((live.spend ?? []).map((s) => [s.agentId, s.today]));
	let roster: AidPart<AidRoster> = DENIED;
	let spendAtRisk: number | null = null;
	if (access.agents) {
		if (!live.agents) {
			roster = FAILED;
			unavailable.push("roster");
		} else {
			const rogue = external.rogue !== "unavailable" && external.rogue !== null ? external.rogue : null;
			if (external.rogue === null) unavailable.push("rogue");
			const agents: AidAgent[] = live.agents.map((a) => {
				const g = (live.gateway ?? []).filter((r) => r.agentId === a.id);
				const d = (live.decisions ?? []).filter((r) => r.agentId === a.id);
				const sumG = (pred: (r: (typeof g)[number]) => boolean) => g.filter(pred).reduce((s, r) => s + r.count, 0);
				const sumD = (outcome: string) => d.filter((r) => r.outcome === outcome).reduce((s, r) => s + r.count, 0);
				const today = spendOf.get(a.id) ?? 0;
				const budget = a.profile?.dailySpendUsd ?? null;
				const killedAt = a.profile?.killedAt ?? null;
				return {
					id: a.id,
					name: a.name,
					riskTier: a.profile?.riskTier ?? null,
					enrolled: !!a.profile,
					lastUsedAt: a.lastUsedAt ? a.lastUsedAt.toISOString() : null,
					kill: { state: killedAt ? "killed" : "active", at: killedAt ? killedAt.toISOString() : null, reason: killedAt ? (a.profile?.killReason ?? "") : "", automatic: killedAt ? a.profile?.killedByUserId === AUTO_STOP_ACTOR : null },
					gateway: {
						calls: sumG(() => true),
						denied: sumG((r) => r.status === "denied"),
						awaitingApproval: sumG((r) => r.status === "awaiting_approval"),
						risky: sumG((r) => r.action === "write" || r.action === "delete"),
					},
					decisions: { allowed: sumD("allow"), denied: sumD("deny"), needsApproval: sumD("needs_approval") },
					spend: { today, dailyBudget: budget, share: budget && budget > 0 ? today / budget : null },
					rogue: rogue?.get(a.id) ?? null,
				};
			});
			if (live.gateway === null) unavailable.push("gateway");
			if (live.decisions === null) unavailable.push("decisions");
			if (live.spend === null) unavailable.push("spend");
			roster = ok({ agents, total: live.agentTotal ?? agents.length, protectMode: live.protectMode ?? null, rogueAvailable: external.rogue !== "unavailable" });
			if (live.spend) {
				spendAtRisk = agents.filter((a) => a.kill.state === "killed" || (a.spend.share !== null && a.spend.share >= AID_SPEND_AT_RISK_SHARE)).reduce((s, a) => s + a.spend.today, 0);
				spendAtRisk = Math.round(spendAtRisk * 100) / 100;
			}
		}
	}

	// ---- Action queue: each flow is its own permission.
	const reach = { responseRules: access.responseRules, gatewayApprovals: access.approvals, rasp: access.traffic, killSwitch: access.agents };
	let queue: AidPart<AidQueue> = DENIED;
	if (reach.responseRules || reach.gatewayApprovals || reach.rasp || reach.killSwitch) {
		const items: AidQueueItem[] = [];
		if (reach.responseRules)
			for (const a of live.responsePending ?? [])
				items.push({ kind: "response_rule", id: a.id, title: a.ruleName, target: access.clientIps || a.targetKind !== "client_ip" ? a.target : maskTarget("client_ip", a.target), createdAt: a.createdAt });
		if (reach.gatewayApprovals)
			for (const a of live.approvals ?? []) items.push({ kind: "gateway_approval", id: a.id, agentId: a.agentId, agentName: a.agentName, tool: a.tool, createdAt: a.createdAt.toISOString(), expiresAt: a.expiresAt.toISOString() });
		if (reach.rasp) {
			const groups = new Map<string, { app: string; attack: string; monitored: number }>();
			for (const r of traffic.raspAttacks ?? []) {
				const monitored = n(r.monitored);
				if (monitored <= 0) continue;
				const key = `${str(r.app)}\u0001${str(r.attack)}`;
				const g = groups.get(key) ?? { app: str(r.app), attack: str(r.attack), monitored: 0 };
				g.monitored += monitored;
				groups.set(key, g);
			}
			for (const g of Array.from(groups.values()).sort((a, b) => b.monitored - a.monitored).slice(0, AID_LIMITS.attacks)) items.push({ kind: "rasp", ...g });
		}
		if (reach.killSwitch) for (const k of live.killed ?? []) items.push({ kind: "killed_agent", agentId: k.agentId, agentName: k.agentName, at: k.at ? k.at.toISOString() : null, reason: k.reason });
		const missing = (reach.responseRules && live.responsePending === null) || (reach.gatewayApprovals && live.approvals === null) || (reach.killSwitch && live.killed === null);
		if (missing) unavailable.push("queue");
		queue = ok({ items, reach });
	}

	// ---- Incidents
	let incidents: AidPart<AidIncidents> = DENIED;
	if (access.cases) {
		if (!live.cases) {
			incidents = FAILED;
			unavailable.push("incidents");
		} else {
			incidents = ok({
				open: Object.values(live.cases.byStatus).reduce((a, b) => a + b, 0),
				awaitingTriage: live.cases.byStatus.new ?? 0,
				latest: live.cases.latest.map((c) => ({ id: c.id, title: c.title, severity: c.severity, status: c.status, createdAt: c.createdAt.toISOString() })),
			});
		}
	}

	const contained = external.contained !== "unavailable" && external.contained !== null ? external.contained : 0;
	const p = aiDefenseProviders();
	const status = statusOf({
		edge: live.setup?.edge ?? null,
		edgeEvents: edgeRead && (traffic.rules ?? []).length > 0,
		rasp: live.setup?.rasp ?? null,
		protectMode: live.protectMode,
		agents: live.agentTotal ?? 0,
		defend: p.clientTypes.available || p.traps.available,
		now: now.getTime(),
	});
	if (!live.setup) unavailable.push("setup");
	const attention = attentionOf({
		now: now.getTime(),
		attackers: attackers.state === "ok" ? attackers.data : null,
		roster: roster.state === "ok" ? roster.data : null,
		queue: queue.state === "ok" ? queue.data : null,
		incidents: incidents.state === "ok" ? incidents.data : null,
		status,
		edge: access.traffic && live.setup ? live.setup.edge : null,
		rasp: access.traffic && live.setup ? live.setup.rasp : null,
		inboundInvalid: inbound ? inbound.filter((r) => r.status === "invalid").reduce((s, r) => s + r.count, 0) : null,
		killed: access.agents && live.killedCount !== null ? { count: live.killedCount, names: (live.killed ?? []).map((k) => k.agentName).filter(Boolean) } : null,
	});
	return {
		generatedAt: now.toISOString(),
		window: { start: traffic.start, end: traffic.end },
		attention,
		status: {
			edge: access.traffic ? status.edge : null,
			rasp: access.traffic ? status.rasp : null,
			gateway: access.agents ? status.gateway : null,
			defend: access.traffic ? status.defend : null,
		},
		scope: access.traffic ? "full" : "agents",
		strip: {
			activeIncidents: incidents.state === "ok" ? incidents.data.open : null,
			agentsContained: access.agents && live.killedCount !== null ? live.killedCount + contained : null,
			aiAttackersStopped: stopped,
			spendAtRisk,
		},
		attackers,
		roster,
		queue,
		incidents,
		setup: {
			edge: access.traffic ? (live.setup?.edgeInstances ?? 0) > 0 || (edgeRead && (traffic.rules ?? []).length > 0) : null,
			rasp: access.traffic ? (live.setup?.raspApps ?? 0) > 0 || (traffic.raspAttacks ?? []).length > 0 : null,
			gateway: access.agents ? (live.agentTotal ?? 0) > 0 || !!live.protectMode : null,
			defend: access.traffic ? p.clientTypes.available || p.traps.available : null,
		},
		can: { act: access.act, decideApprovals: access.decideApprovals, killSwitch: access.killSwitch, decideRasp: access.decideRasp },
		unavailable: Array.from(new Set(unavailable)),
		cachedSeconds,
	};
}

// ------------------------------------------------------------------ cached entry point

export type AidSnapshotOptions = { reader?: AidTrafficReader; now?: () => Date };

/** The command center for one caller: each half from the shared cache, then what this caller may see. */
export async function aiDefenseSnapshot(env: Environment, access: AidAccess, options: AidSnapshotOptions = {}): Promise<AidSnapshot> {
	const now = options.now ?? (() => new Date());
	const db = env.databaseConfigId;
	const at = now();
	// The agents-only view never shows traffic, so it never reads ClickHouse.
	const window = aidWindow(at);
	const noTraffic: AidTrafficRaw = { start: window.start.toISOString(), end: window.end.toISOString(), rules: null, kinds: null, decisions: null, wafAttacks: null, raspAttacks: null };
	const [traffic, live] = await Promise.all([
		access.traffic ? cached(`aid|${db}|traffic`, AID_CACHE_MS.traffic, () => readAidTraffic(db, now(), options.reader), at.getTime(), AID_CACHE_MS.stale) : Promise.resolve(noTraffic),
		cached(`aid|${db}|live`, AID_CACHE_MS.live, () => readAidLive(env, now()), at.getTime(), AID_CACHE_MS.stale),
	]);
	const agentIds = (live.agents ?? []).map((a) => a.id);
	// The agents-only view has its own cache entry, without the traffic providers.
	const external = await cached(`aid|${db}|external${access.traffic ? "" : "|agents"}`, AID_CACHE_MS.traffic, () => readAidExternal(env, now(), agentIds, { traffic: access.traffic }), at.getTime(), AID_CACHE_MS.stale);
	return composeAidSnapshot({ now: at, traffic, live, external, access, cachedSeconds: Math.round(AID_CACHE_MS.traffic / 1000) });
}
