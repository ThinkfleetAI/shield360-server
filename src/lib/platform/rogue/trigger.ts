import { consoleLog } from "@/utils/log";
import { emptyState, mergeState, type ChainState } from "./chains/classify";
import { raspDelta, spanDeltas, type RaspFinding, type SpanRow } from "./chains/ingest";
import type { TrapHit } from "./traps";

// SHIELD: AI Defense — event-driven checks. AI attackers move fast, so the
// rogue score and attack chains are worked out when events arrive, not on a
// schedule (the 30-second backstop, cron.ts, only covers what no event
// reached):
//
//   noteSpanRows       Edge request spans ingest just wrote (otlp/write.ts)
//   noteRaspFindings   RASP findings an SDK just reported (guard/events)
//   noteAgentActivity  an agent authorization decision or a Protect refusal
//                      just recorded (agent-authorization/log.ts, ledger.ts)
//   noteTrapHit        a trap touched (traps.ts reportTrapHit)
//
// Each note costs no read: the counts come from the rows in hand. Notes for
// one environment are coalesced and flushed together after DEBOUNCE_MS of
// quiet, and never later than MAX_WAIT_MS after the first, so a burst of a
// thousand spans is one flush. A fast-path signal (a trap or decoy, a RASP
// finding, a fake crawler) flushes after FAST_MS instead. Flushes of one
// environment never overlap. Everything is bounded: environments, agents,
// actors and traces per flush, and the clients watched per environment.
//
// Only clients with something to say are followed: a 404, a refusal, a WAF
// match, a decoy, a fake crawler, or a scanner/tool client. Once followed, all
// their requests count (pace and breadth) for an hour. Ordinary visitors cost
// nothing.

export const DEBOUNCE_MS = 5_000;
export const MAX_WAIT_MS = 10_000;
export const FAST_MS = 250;
export const LIMITS = { tenants: 500, agents: 100, actors: 200, traces: 500, watched: 2_000, recentTraces: 5_000 } as const;
const WATCH_MS = 3_600_000;
const TRACE_MS = 15 * 60_000;

export type FlushBatch = {
	tenantId: string;
	/** Agents to score, with the time of the first event that named each. */
	agents: Map<string, number>;
	/** Actors' deltas, with the time of their first event. */
	actors: Map<string, { state: ChainState; detectedMs: number }>;
	/** RASP findings whose trace no Edge span here has shown: one tiny read joins them (engine.ts). */
	unresolved: Map<string, { state: ChainState; detectedMs: number }>;
	/** Trap hits by agents (fast path regardless of score). */
	trappedAgents: Set<string>;
	ingestSeen: boolean;
};

export type Flush = (batch: FlushBatch) => Promise<void>;

type Pending = FlushBatch & { firstMs: number; timer: ReturnType<typeof setTimeout> | null; due: number };

const pending = new Map<string, Pending>();
const running = new Map<string, Promise<void>>();
const watched = new Map<string, Map<string, number>>();
const recentTraces = new Map<string, Map<string, { actor: string; at: number }>>();
const ingestMarked = new Map<string, number>();
const INGEST_MARK_MS = 60_000;

let flushImpl: Flush = async (batch) => {
	const { processBatch } = await import("./engine");
	await processBatch(batch);
};
let clock = () => Date.now();

/** For tests: the flush, the clock, and a clean slate. */
export function configureTrigger(options: { flush?: Flush; now?: () => number } = {}) {
	if (options.flush) flushImpl = options.flush;
	if (options.now) clock = options.now;
}
export function resetTrigger() {
	for (const p of pending.values()) if (p.timer) clearTimeout(p.timer);
	pending.clear();
	running.clear();
	watched.clear();
	recentTraces.clear();
	ingestMarked.clear();
}
export const pendingTenants = () => Array.from(pending.keys());

function batchFor(tenantId: string, now: number): Pending | null {
	let p = pending.get(tenantId);
	if (!p) {
		if (pending.size >= LIMITS.tenants) return null;
		p = { tenantId, agents: new Map(), actors: new Map(), unresolved: new Map(), trappedAgents: new Set(), ingestSeen: false, firstMs: now, timer: null, due: Infinity };
		pending.set(tenantId, p);
	}
	return p;
}

function schedule(p: Pending, now: number, fast: boolean) {
	const due = Math.min(now + (fast ? FAST_MS : DEBOUNCE_MS), p.firstMs + MAX_WAIT_MS);
	if (p.timer && due >= p.due) return;
	if (p.timer) clearTimeout(p.timer);
	p.due = due;
	p.timer = setTimeout(() => void flushTenant(p.tenantId), Math.max(0, due - now));
	(p.timer as { unref?: () => void }).unref?.();
}

/** Flushes one environment's notes now (also what the timer calls). Never throws. */
export async function flushTenant(tenantId: string): Promise<void> {
	const before = running.get(tenantId);
	if (before) await before.catch(() => undefined);
	const p = pending.get(tenantId);
	if (!p) return;
	pending.delete(tenantId);
	if (p.timer) clearTimeout(p.timer);
	const run = flushImpl(p).catch((err) => consoleLog(`AI Defense: an event check failed: ${err instanceof Error ? err.message.slice(0, 200) : "error"}`));
	running.set(tenantId, run);
	await run;
	if (running.get(tenantId) === run) running.delete(tenantId);
}

function interesting(s: ChainState): boolean {
	return s.notFound > 0 || s.authFailures > 0 || s.wafEvents > 0 || s.decoyHits > 0 || s.fakeBot || s.kinds.includes("scanner") || s.kinds.includes("tool");
}

const urgent = (s: ChainState) => s.decoyHits > 0 || s.trapHits > 0 || s.raspFindings > 0 || s.fakeBot || s.hostCompromise > 0;

function addActor(p: Pending, actor: string, state: ChainState, at: number) {
	const have = p.actors.get(actor);
	if (have) have.state = mergeState(have.state, state);
	else if (p.actors.size < LIMITS.actors) p.actors.set(actor, { state, detectedMs: at });
}

function remember<V>(maps: Map<string, Map<string, V>>, tenantId: string, key: string, value: V, cap: number) {
	let m = maps.get(tenantId);
	if (!m) {
		if (maps.size >= LIMITS.tenants) maps.delete(maps.keys().next().value as string);
		maps.set(tenantId, (m = new Map()));
	}
	m.delete(key);
	m.set(key, value);
	if (m.size > cap) m.delete(m.keys().next().value as string);
}

/** Edge request spans ingest just wrote for this environment. Never throws. */
export function noteSpanRows(tenantId: string, rows: readonly SpanRow[]): void {
	try {
		const now = clock();
		const { deltas, traces } = spanDeltas(rows);
		if (!deltas.size) return;
		const seen = watched.get(tenantId);
		let p: Pending | null = null;
		let fast = false;
		for (const [actor, state] of deltas) {
			const followed = !!seen?.get(actor) && now - (seen.get(actor) as number) < WATCH_MS;
			if (!followed && !interesting(state)) continue;
			if (interesting(state)) remember(watched, tenantId, actor, now, LIMITS.watched);
			p = p ?? batchFor(tenantId, now);
			if (!p) return;
			addActor(p, actor, state, now);
			fast = fast || urgent(state);
		}
		for (const [trace, actor] of traces) remember(recentTraces, tenantId, trace, { actor, at: now }, LIMITS.recentTraces);
		// The backstop skips environments ingest covers; say so at most once a minute.
		const marked = ingestMarked.get(tenantId) ?? 0;
		const mark = now - marked >= INGEST_MARK_MS;
		if (!p && !mark) return;
		p = p ?? batchFor(tenantId, now);
		if (!p) return;
		if (mark) {
			p.ingestSeen = true;
			ingestMarked.set(tenantId, now);
			if (ingestMarked.size > LIMITS.tenants) ingestMarked.delete(ingestMarked.keys().next().value as string);
		}
		schedule(p, now, fast);
	} catch {
		// Ingest never waits on, or fails for, AI Defense.
	}
}

/** RASP findings an SDK just reported. Never throws. */
export function noteRaspFindings(tenantId: string, findings: readonly RaspFinding[]): void {
	try {
		if (!findings.length) return;
		const now = clock();
		const p = batchFor(tenantId, now);
		if (!p) return;
		const traces = recentTraces.get(tenantId);
		for (const f of findings.slice(0, LIMITS.traces)) {
			const delta = raspDelta(f);
			const hit = traces?.get(f.traceId);
			if (hit && now - hit.at < TRACE_MS) {
				addActor(p, hit.actor, delta, now);
				remember(watched, tenantId, hit.actor, now, LIMITS.watched);
			} else if (p.unresolved.size < LIMITS.traces || p.unresolved.has(f.traceId)) {
				const have = p.unresolved.get(f.traceId);
				p.unresolved.set(f.traceId, { state: have ? mergeState(have.state, delta) : delta, detectedMs: have?.detectedMs ?? now });
			}
		}
		schedule(p, now, true);
	} catch {
		// Never fails the report.
	}
}

/** An agent's decision or Protect refusal was just recorded. Never throws. */
export function noteAgentActivity(tenantId: string, agentId: string): void {
	try {
		const now = clock();
		const p = batchFor(tenantId, now);
		if (!p) return;
		if (!p.agents.has(agentId) && p.agents.size < LIMITS.agents) p.agents.set(agentId, now);
		schedule(p, now, false);
	} catch {
		// Never delays the decision.
	}
}

/**
 * A host agent's finding tied to an external actor (the client that reached
 * the web process, a reverse shell's destination): it joins that actor's
 * chain, and a compromise is the fast path. Never throws.
 */
export function noteHostFinding(tenantId: string, actor: string, delta: ChainState): void {
	try {
		const now = clock();
		const p = batchFor(tenantId, now);
		if (!p) return;
		addActor(p, actor, delta, now);
		remember(watched, tenantId, actor, now, LIMITS.watched);
		schedule(p, now, urgent(delta));
	} catch {
		// Never fails the host's report.
	}
}

/** A trap was touched: the fast path. */
export function noteTrapHit(hit: TrapHit): void {
	const now = clock();
	const p = batchFor(hit.databaseConfigId, now);
	if (!p) return;
	if (hit.actorKind === "agent") {
		if (!p.agents.has(hit.actor) && p.agents.size < LIMITS.agents) p.agents.set(hit.actor, now);
		p.trappedAgents.add(hit.actor);
	} else {
		addActor(p, hit.actor, { ...emptyState(), trapHits: 1, firstMs: hit.at.getTime(), lastMs: hit.at.getTime() }, now);
		remember(watched, hit.databaseConfigId, hit.actor, now, LIMITS.watched);
	}
	schedule(p, now, true);
}
