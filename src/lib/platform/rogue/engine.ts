import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { environmentOf, type Environment } from "@/lib/platform/response-rules/store";
import { emptyState, mergeState, type ChainState } from "./chains/classify";
import { backstopRow, backstopWindow, buildBackstopQuery, buildTraceActorQuery, QUERY_SETTINGS } from "./chains/query";
import { respondToChains, liveRespondDeps, type RespondDeps } from "./chains/respond";
import { mergeChain, MAX_ACTORS_PER_FLUSH, type MergedChain } from "./chains/store";
import { containAgents, liveContainDeps, type AgentCandidate, type ContainDeps } from "./contain";
import { activeAgents, readAgentInput } from "./read";
import { ROGUE_WINDOW_MS, scoreAgent } from "./score";
import { getAiDefenseSettings, pruneHistory, saveScore } from "./store";
import type { AiDefenseSettingsView } from "./shared";
import type { FlushBatch } from "./trigger";

// SHIELD: AI Defense — the work behind an event flush (trigger.ts) and the
// backstop run (cron.ts), for one environment:
//
//   1. agents named by the events are scored (read.ts: PostgreSQL, bounded)
//      and saved with history; those over the threshold, or that touched a
//      trap, go to containment (contain.ts)
//   2. RASP findings not yet tied to a client are joined by one tiny read of
//      the Edge spans of their traces only (chains/query.ts)
//   3. each actor's delta is merged into its chain (chains/store.ts) and the
//      confirmed ones go to the response path (chains/respond.ts)
//
// The run's cap (settings.maxActionsPerRun) is shared by agents and actors.

export type EngineDeps = {
	contain: ContainDeps;
	respond: RespondDeps;
	/** One read of the environment's traces; throws on failure. */
	readTraces: (tenantId: string, built: { sql: string; params: Record<string, unknown> }) => Promise<Record<string, unknown>[]>;
	settings: (organisationId: string) => Promise<AiDefenseSettingsView>;
};

export const liveEngineDeps: EngineDeps = {
	contain: liveContainDeps,
	respond: liveRespondDeps,
	async readTraces(tenantId, built) {
		const { queryScopedTracesSql, traceReadScope } = await import("@/lib/platform/traces/clickhouse-read");
		const scope = await traceReadScope(tenantId);
		const sql = built.sql.replace(/FROM \{table\}/, `FROM ${scope.table}`);
		const { data, err } = await queryScopedTracesSql(sql, scope, tenantId, { query_params: built.params, clickhouse_settings: QUERY_SETTINGS });
		if (err) throw new Error("AI Defense trace read failed");
		return Array.isArray(data) ? (data as Record<string, unknown>[]) : [];
	},
	settings: getAiDefenseSettings,
};

export type BatchSummary = { scored: number; chains: number; contained: number; blocked: number; pending: number; held: number };

/** Scores these agents and saves each; answers the containment candidates. */
export async function scoreAgents(env: Environment, agents: Map<string, number>, trapped: Set<string>, now: Date): Promise<{ candidates: AgentCandidate[]; scored: number }> {
	const ids = Array.from(agents.keys()).slice(0, 100);
	if (!ids.length) return { candidates: [], scored: 0 };
	const rows = await prisma.agentIdentity.findMany({ where: { databaseConfigId: env.databaseConfigId, id: { in: ids } }, select: { id: true, name: true }, take: ids.length });
	const candidates: AgentCandidate[] = [];
	for (const agent of rows) {
		try {
			const { input, baseline, baselineFresh } = await readAgentInput(env.databaseConfigId, agent, now);
			const result = scoreAgent(input);
			await saveScore(env.databaseConfigId, agent, result, new Date(now.getTime() - ROGUE_WINDOW_MS), now, { value: baseline, fresh: baselineFresh });
			candidates.push({ agentId: agent.id, agentName: agent.name, score: result.score, factors: result.factors, detectedAt: new Date(agents.get(agent.id) ?? now.getTime()), trapHit: trapped.has(agent.id) || input.traps.length > 0 });
		} catch (err) {
			consoleLog(`AI Defense: an agent could not be scored: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`);
		}
	}
	return { candidates, scored: rows.length };
}

/** Ties unresolved RASP findings to clients through their traces' Edge spans (one tiny read). */
export async function resolveTraces(tenantId: string, unresolved: FlushBatch["unresolved"], now: Date, deps: EngineDeps): Promise<Map<string, { state: ChainState; detectedMs: number }>> {
	const out = new Map<string, { state: ChainState; detectedMs: number }>();
	if (!unresolved.size) return out;
	const built = buildTraceActorQuery("{table}", Array.from(unresolved.keys()), now);
	if (!built) return out;
	let rows: Record<string, unknown>[] = [];
	try {
		rows = await deps.readTraces(tenantId, built);
	} catch (err) {
		consoleLog(`AI Defense: RASP findings could not be tied to clients: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`);
		return out;
	}
	for (const r of rows) {
		const trace = typeof r.trace === "string" ? r.trace.toLowerCase() : "";
		const actor = typeof r.actor === "string" ? r.actor.slice(0, 80) : "";
		const f = unresolved.get(trace);
		if (!f || !actor) continue;
		const have = out.get(actor);
		out.set(actor, { state: have ? mergeState(have.state, f.state) : f.state, detectedMs: Math.min(have?.detectedMs ?? f.detectedMs, f.detectedMs) });
	}
	return out;
}

/** Merges actor deltas into chains, with how many response actions each actor drew in the last hour. */
export async function mergeActors(env: Environment, actors: Map<string, { state: ChainState; detectedMs: number }>, settings: AiDefenseSettingsView, now: Date): Promise<MergedChain[]> {
	const list = Array.from(actors.entries()).slice(0, MAX_ACTORS_PER_FLUSH);
	if (!list.length) return [];
	const responses = await prisma.responseAction
		.groupBy({ by: ["target"], where: { databaseConfigId: env.databaseConfigId, targetKind: "client_ip", target: { in: list.map(([a]) => a) }, createdAt: { gte: new Date(now.getTime() - 3_600_000) }, NOT: { outcome: "skipped" } }, _count: { _all: true } })
		.catch(() => [] as { target: string; _count: { _all: number } }[]);
	const byTarget = new Map(responses.map((r) => [r.target, r._count._all]));
	const merged: MergedChain[] = [];
	for (const [actor, { state, detectedMs }] of list) {
		try {
			merged.push(await mergeChain(env.databaseConfigId, actor, { ...state, responseActions: byTarget.get(actor) ?? 0 }, new Date(detectedMs), settings.chainThreshold, now));
		} catch (err) {
			consoleLog(`AI Defense: a chain could not be updated: ${err instanceof Error ? err.message.slice(0, 160) : "error"}`);
		}
	}
	return merged;
}

/** One environment's flush. Never throws for one part. */
export async function processBatch(batch: FlushBatch, deps: EngineDeps = liveEngineDeps, now = new Date()): Promise<BatchSummary> {
	const summary: BatchSummary = { scored: 0, chains: 0, contained: 0, blocked: 0, pending: 0, held: 0 };
	const env = await environmentOf(batch.tenantId);
	if (!env) return summary;
	if (batch.ingestSeen) {
		await prisma.aiDefenseRun
			.upsert({ where: { databaseConfigId: env.databaseConfigId }, create: { databaseConfigId: env.databaseConfigId, lastRunAt: new Date(0), ingestSeenAt: now }, update: { ingestSeenAt: now } })
			.catch(() => undefined);
	}
	const settings = await deps.settings(env.organisationId);
	let room = settings.maxActionsPerRun;

	const { candidates, scored } = await scoreAgents(env, batch.agents, batch.trappedAgents, now);
	summary.scored = scored;
	if (candidates.length) {
		const a = await containAgents(env, candidates, settings, now, room, deps.contain);
		room = Math.max(0, room - a.contained - a.pending);
		summary.contained += a.contained;
		summary.pending += a.pending;
		summary.held += a.held;
	}

	const actors = new Map(batch.actors);
	for (const [actor, r] of await resolveTraces(env.databaseConfigId, batch.unresolved, now, deps)) {
		const have = actors.get(actor);
		actors.set(actor, { state: have ? mergeState(have.state, r.state) : r.state, detectedMs: Math.min(have?.detectedMs ?? r.detectedMs, r.detectedMs) });
	}
	const chains = await mergeActors(env, actors, settings, now);
	summary.chains = chains.length;
	if (chains.length) {
		const c = await respondToChains(env, chains, settings, now, room, deps.respond);
		summary.blocked += c.blocked;
		summary.pending += c.pending;
		summary.held += c.held;
	}
	return summary;
}

// ------------------------------------------------------------ backstop

export const RUN_DUE_MS = 25_000;
export const MAX_ENVIRONMENTS = 200;
export const RUN_BUDGET_MS = 20_000;
/** While ingest has handed us an environment's Edge spans this recently, its backstop read is skipped (no double count). */
export const INGEST_FRESH_MS = 10 * 60_000;
/** Scores older than this are recomputed so a quiet agent's score comes down. */
export const RESCORE_MS = 10 * 60_000;

async function claim(tenantId: string, now: Date): Promise<{ edgeReadTo: Date | null; ingestSeenAt: Date | null } | null> {
	const { count } = await prisma.aiDefenseRun.updateMany({ where: { databaseConfigId: tenantId, lastRunAt: { lte: new Date(now.getTime() - RUN_DUE_MS) } }, data: { lastRunAt: now } });
	if (!count) {
		try {
			await prisma.aiDefenseRun.create({ data: { databaseConfigId: tenantId, lastRunAt: now } });
			return { edgeReadTo: null, ingestSeenAt: null };
		} catch {
			return null;
		}
	}
	return prisma.aiDefenseRun.findUnique({ where: { databaseConfigId: tenantId }, select: { edgeReadTo: true, ingestSeenAt: true } });
}

export type BackstopSummary = { environments: number; edgeReads: number; failed: number; stoppedEarly?: boolean; skipped?: "busy" };

let backstopRunning = false;
export function resetBackstop() {
	backstopRunning = false;
}

/**
 * The backstop, every 30 seconds: environments with Edge or recent agent
 * activity, each claimed so several workers never run one at once. Agents
 * active since the last run, and scores going stale, are scored; Edge spans
 * ingest did not hand us are read incrementally (one bounded read).
 */
export async function runBackstop(deps: EngineDeps = liveEngineDeps, { now = () => new Date(), budgetMs = RUN_BUDGET_MS } = {}): Promise<BackstopSummary> {
	const summary: BackstopSummary = { environments: 0, edgeReads: 0, failed: 0 };
	if (backstopRunning) return { ...summary, skipped: "busy" };
	backstopRunning = true;
	try {
		const started = now();
		await pruneHistory(started).catch(() => 0);
		const since = new Date(started.getTime() - RESCORE_MS);
		const [edge, agentTenants, stale] = await Promise.all([
			prisma.edgeSettings.findMany({ select: { databaseConfigId: true }, take: MAX_ENVIRONMENTS }),
			prisma.agentAuthorizationDecision.findMany({ where: { createdAt: { gte: since } }, select: { databaseConfigId: true }, distinct: ["databaseConfigId"], take: MAX_ENVIRONMENTS }),
			prisma.agentRogueScore.findMany({ where: { score: { gt: 0 }, computedAt: { lt: since } }, select: { databaseConfigId: true, agentId: true }, take: 500 }),
		]);
		const edgeTenants = new Set(edge.map((e) => e.databaseConfigId));
		const tenants = Array.from(new Set([...edgeTenants, ...agentTenants.map((a) => a.databaseConfigId), ...stale.map((s) => s.databaseConfigId)])).slice(0, MAX_ENVIRONMENTS);
		for (const tenantId of tenants) {
			const at = now();
			if (at.getTime() - started.getTime() >= budgetMs) {
				summary.stoppedEarly = true;
				break;
			}
			const claimed = await claim(tenantId, at).catch(() => null);
			if (!claimed) continue;
			summary.environments += 1;
			try {
				const agents = new Map<string, number>();
				for (const id of await activeAgents(tenantId, claimed.edgeReadTo ?? since, 100)) agents.set(id, at.getTime());
				for (const s of stale) if (s.databaseConfigId === tenantId && agents.size < 100) agents.set(s.agentId, at.getTime());
				const actors = new Map<string, { state: ChainState; detectedMs: number }>();
				const ingestCovers = !!claimed.ingestSeenAt && at.getTime() - claimed.ingestSeenAt.getTime() < INGEST_FRESH_MS;
				const window = backstopWindow(claimed.edgeReadTo, at);
				if (edgeTenants.has(tenantId) && !ingestCovers) {
					summary.edgeReads += 1;
					const rows = await deps.readTraces(tenantId, buildBackstopQuery("{table}", window));
					for (const r of rows) {
						const parsed = backstopRow(r);
						if (parsed) actors.set(parsed.actor, { state: mergeState(emptyState(), parsed.state), detectedMs: at.getTime() });
					}
				}
				await prisma.aiDefenseRun.updateMany({ where: { databaseConfigId: tenantId }, data: { edgeReadTo: window.end } });
				if (agents.size || actors.size) await processBatch({ tenantId, agents, actors, unresolved: new Map(), trappedAgents: new Set(), ingestSeen: false }, deps, at);
			} catch (err) {
				summary.failed += 1;
				consoleLog(`AI Defense backstop for one environment failed: ${err instanceof Error ? err.message.slice(0, 120) : "error"}`);
			}
		}
		return summary;
	} finally {
		backstopRunning = false;
	}
}
