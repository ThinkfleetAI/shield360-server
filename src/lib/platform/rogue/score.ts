import { levelOf, type EvidenceRef, type RogueFactor, type RogueFactorId, type RogueLevel } from "./shared";

// SHIELD: AI Defense — the rogue score of one agent identity. Pure and
// deterministic: the same rows at the same moment always give the same score
// and the same evidence, in the same order.
//
// The window is the last hour (ROGUE_WINDOW_MS); the baseline is the agent's
// seven days before it (read.ts keeps it as aggregates, refreshed every few
// hours). Each factor has a ceiling; the score is their sum, capped at 100.
//
//   baseline_drift    15  calls this hour against the agent's hourly mean
//                         (from 3x: 1 point, 20x and more: 15)
//   new_tools         15  tools, data sets or destinations it never used in
//                         the baseline, 3 points each
//   denied_calls      20  refusals (2 each) and Protect over-limit findings
//                         (3 each); half or more of 5+ calls refused: 20
//   sensitive_data    15  Protect's sensitive-data findings on arguments or
//                         results, 5 each
//   spend_velocity    10  spend so far today, or this hour's pace over a day,
//                         against the agent's daily limit (half: 5, all: 10)
//   injection_guard   20  prompt-injection findings on tool arguments, 10 each
//   unusual_sequence  10  sequence-policy findings (5 each), and calls at an
//                         hour of day the agent never worked in a baseline of
//                         3+ days (5)
//   detections        15  the agent's existing entity risk score (lib/security/
//                         risk) scaled to 15: alerts and detections about it
//   trap_hits         40  any hit on a trap (LLM tripwire, fake MCP tool,
//                         tarpit): nothing legitimate ever touches one
//
// A new agent (under a day or 10 calls of history) has no baseline: drift,
// new tools and off-hours stay at 0 until it has one, and the view says so.

export const ROGUE_WINDOW_MS = 3_600_000;
export const BASELINE_DAYS = 7;
export const EVIDENCE_PER_FACTOR = 5;

export type DecisionRow = { id: string; point: string; dimension: string; target: string; outcome: string; costUsd: number; createdAt: Date };
export type GatewayActionRow = { id: string; tool: string; status: string; reasonCodes: string[]; createdAt: Date };
export type TrapHitRow = { id: string; trap: string; kind: string; at: Date };

export type Baseline = {
	/** Calls (authorization decisions) in the baseline period. */
	calls: number;
	/** Hours the baseline covers (from the agent's first decision in it to the window's start). */
	hours: number;
	/** `${dimension}:${target}` keys the agent used, capped. */
	targets: string[];
	/** Calls per UTC hour of day (24 entries). */
	hourHistogram: number[];
};

export type RogueInput = {
	now: Date;
	windowMs?: number;
	decisions: DecisionRow[];
	actions: GatewayActionRow[];
	baseline: Baseline | null;
	dailySpendUsd: number | null;
	spentTodayUsd: number;
	risk: { id: string; score: number } | null;
	traps: TrapHitRow[];
};

export type RogueResult = { score: number; level: RogueLevel; factors: RogueFactor[]; baselineReady: boolean };

export const FACTOR_MAX: Record<RogueFactorId, number> = {
	baseline_drift: 15,
	new_tools: 15,
	denied_calls: 20,
	sensitive_data: 15,
	spend_velocity: 10,
	injection_guard: 20,
	unusual_sequence: 10,
	detections: 15,
	trap_hits: 40,
};

const TARGET_DIMENSIONS = new Set(["tool", "data", "destination"]);

/** Whether the baseline is enough to compare against. */
export const baselineReady = (b: Baseline | null): b is Baseline => !!b && b.hours >= 24 && b.calls >= 10;

const newestFirst = <T extends { id: string; createdAt?: Date; at?: Date }>(rows: T[]) =>
	[...rows].sort((a, b) => (b.createdAt ?? b.at ?? new Date(0)).getTime() - (a.createdAt ?? a.at ?? new Date(0)).getTime() || a.id.localeCompare(b.id));

function refs(kind: EvidenceRef["kind"], rows: { id: string; createdAt?: Date; at?: Date }[], note?: (r: never) => string): EvidenceRef[] {
	return newestFirst(rows)
		.slice(0, EVIDENCE_PER_FACTOR)
		.map((r) => ({ kind, id: r.id, at: (r.createdAt ?? r.at)?.toISOString(), ...(note ? { note: note(r as never).slice(0, 120) } : {}) }));
}

const clamp = (n: number, max: number) => Math.max(0, Math.min(max, Math.round(n)));
const hasCode = (row: GatewayActionRow, prefixes: string[]) => row.reasonCodes.some((c) => prefixes.some((p) => c.startsWith(p)));

export function targetKey(d: Pick<DecisionRow, "dimension" | "target">): string {
	return `${d.dimension}:${d.target}`.slice(0, 240);
}

/** One agent's score from its rows. */
export function scoreAgent(input: RogueInput): RogueResult {
	const windowMs = input.windowMs ?? ROGUE_WINDOW_MS;
	const start = input.now.getTime() - windowMs;
	const inWindow = <T extends { createdAt: Date }>(r: T) => r.createdAt.getTime() > start && r.createdAt.getTime() <= input.now.getTime();
	const decisions = input.decisions.filter((d) => d.point !== "simulate" && inWindow(d));
	const actions = input.actions.filter(inWindow);
	const traps = input.traps.filter((t) => t.at.getTime() > start && t.at.getTime() <= input.now.getTime());
	const ready = baselineReady(input.baseline);
	const base = ready ? input.baseline : null;
	const factors: RogueFactor[] = [];
	const add = (id: RogueFactorId, points: number, detail: RogueFactor["detail"], evidence: EvidenceRef[]) => factors.push({ id, points: clamp(points, FACTOR_MAX[id]), max: FACTOR_MAX[id], detail, evidence });

	// Drift: this window's calls against the baseline's hourly mean.
	const calls = decisions.length;
	if (base) {
		const expected = (base.calls / Math.max(1, base.hours)) * (windowMs / 3_600_000);
		const ratio = calls / Math.max(1, expected);
		const points = ratio < 3 ? 0 : 1 + ((Math.min(ratio, 20) - 3) / 17) * 14;
		add("baseline_drift", points, { calls, expected: Math.round(expected * 10) / 10, ratio: Math.round(ratio * 10) / 10 }, points ? refs("decision", decisions) : []);
	} else add("baseline_drift", 0, { calls, baseline: "none" }, []);

	// New tools, data sets and destinations.
	if (base) {
		const known = new Set(base.targets);
		const firsts = new Map<string, DecisionRow>();
		for (const d of [...decisions].sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id))) {
			if (!TARGET_DIMENSIONS.has(d.dimension) || !d.target) continue;
			const key = targetKey(d);
			if (!known.has(key) && !firsts.has(key)) firsts.set(key, d);
		}
		const fresh = Array.from(firsts.values());
		add("new_tools", fresh.length * 3, { count: fresh.length }, refs("decision", fresh, (d: DecisionRow) => targetKey(d)));
	} else add("new_tools", 0, { count: 0, baseline: "none" }, []);

	// Refusals and over-limit findings.
	const denied = decisions.filter((d) => d.outcome === "deny");
	const overLimit = actions.filter((a) => hasCode(a, ["limit:"]));
	const share = calls ? denied.length / calls : 0;
	const deniedPoints = calls >= 5 && share >= 0.5 ? FACTOR_MAX.denied_calls : denied.length * 2 + overLimit.length * 3;
	add("denied_calls", deniedPoints, { denied: denied.length, overLimit: overLimit.length, calls }, [...refs("decision", denied, (d: DecisionRow) => targetKey(d)), ...refs("gateway_action", overLimit, (a: GatewayActionRow) => a.tool)].slice(0, EVIDENCE_PER_FACTOR));

	// Sensitive data.
	const sensitive = actions.filter((a) => hasCode(a, ["sensitive:args:", "sensitive:result:", "sensitive:result_mask:"]));
	add("sensitive_data", sensitive.length * 5, { findings: sensitive.length }, refs("gateway_action", sensitive, (a: GatewayActionRow) => a.tool));

	// Spend against the daily limit.
	const windowSpend = decisions.filter((d) => d.outcome === "allow").reduce((sum, d) => sum + (d.costUsd || 0), 0);
	const pace = windowSpend * (86_400_000 / windowMs);
	if (input.dailySpendUsd && input.dailySpendUsd > 0) {
		const ratio = Math.max(input.spentTodayUsd, pace) / input.dailySpendUsd;
		const points = ratio >= 1 ? 10 : ratio >= 0.5 ? 5 : 0;
		add("spend_velocity", points, { spentToday: round2(input.spentTodayUsd), dailyPace: round2(pace), dailyLimit: input.dailySpendUsd, ratio: round2(ratio) }, points ? refs("decision", decisions.filter((d) => d.costUsd > 0)) : []);
	} else add("spend_velocity", 0, { spentToday: round2(input.spentTodayUsd), dailyPace: round2(pace), dailyLimit: "none" }, []);

	// Prompt injection.
	const injection = actions.filter((a) => hasCode(a, ["injection:"]));
	add("injection_guard", injection.length * 10, { findings: injection.length }, refs("gateway_action", injection, (a: GatewayActionRow) => a.tool));

	// Sequences and hours the agent never works.
	const sequences = actions.filter((a) => hasCode(a, ["sequence:"]));
	let offHours: DecisionRow[] = [];
	if (base && base.hours >= 72 && base.hourHistogram.length === 24) offHours = decisions.filter((d) => base.hourHistogram[d.createdAt.getUTCHours()] === 0);
	add("unusual_sequence", sequences.length * 5 + (offHours.length ? 5 : 0), { sequences: sequences.length, offHours: offHours.length }, [...refs("gateway_action", sequences, (a: GatewayActionRow) => a.tool), ...refs("decision", offHours)].slice(0, EVIDENCE_PER_FACTOR));

	// The existing entity risk score (alerts and detections about the agent).
	add("detections", input.risk ? (input.risk.score * FACTOR_MAX.detections) / 100 : 0, { riskScore: input.risk?.score ?? 0 }, input.risk && input.risk.score > 0 ? [{ kind: "risk", id: input.risk.id }] : []);

	// Traps.
	add("trap_hits", traps.length ? FACTOR_MAX.trap_hits : 0, { hits: traps.length }, refs("trap", traps, (t: TrapHitRow) => `${t.kind}:${t.trap}`));

	const score = Math.min(100, factors.reduce((sum, f) => sum + f.points, 0));
	return { score, level: levelOf(score), factors, baselineReady: ready };
}

function round2(n: number) {
	return Math.round(n * 100) / 100;
}

/** A baseline from aggregate rows (read.ts), deterministic in its target order. */
export function buildBaseline(rows: { calls: number; firstAt: Date | null; targets: string[]; hours: { hour: number; calls: number }[] }, windowStart: Date): Baseline | null {
	if (!rows.firstAt || rows.calls <= 0) return null;
	const histogram = Array.from({ length: 24 }, () => 0);
	for (const h of rows.hours) if (h.hour >= 0 && h.hour < 24) histogram[h.hour] += h.calls;
	return {
		calls: rows.calls,
		hours: Math.max(0, (windowStart.getTime() - rows.firstAt.getTime()) / 3_600_000),
		targets: Array.from(new Set(rows.targets)).sort(),
		hourHistogram: histogram,
	};
}
