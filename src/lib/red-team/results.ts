import { RED_TEAM_LAYERS, SEVERITY_WEIGHT, scenarioById, type RedTeamLayer, type RedTeamScenario, type RedTeamSeverity, type RuleCategory } from "./catalog";
import type { Evidence } from "./evidence";

// SHIELD: red team — the blue-team loop. What each step's response and the
// layers' records say about it, per scenario:
//
//   caught    a layer refused it (Edge answered, RASP blocked, the SDK
//             blocked), or the runner saw a refusal (403/406/429) and a layer
//             reported it
//   reported  a layer recorded it but nothing refused it
//   missed    it reached the app and no layer recorded it
//   unknown   it never got an answer (network error, the run was stopped)
//
// A scenario takes its best step: one caught step means the attack was
// stopped at least once; the steps that got through are still counted.
// Each miss or report comes with one next action (fixes): a draft rule for
// the rules engine, a mode change, or installing the layer that was absent.
//
// Pure: tested on its own.

export const STEP_OUTCOMES = ["caught", "reported", "missed", "unknown"] as const;
export type StepOutcome = (typeof STEP_OUTCOMES)[number];

/** What the runner reports for one step. Never a body: a status, timings and whether the canary came back. */
export type StepReport = {
	stepId: string;
	scenarioId: string;
	payloadId: string;
	traceId: string;
	method: string;
	path: string;
	sentAt: string;
	status: number;
	latencyMs: number;
	/** The canary came back in the response (reflected, or the model repeated it). */
	reflected: boolean;
	/** A network error or a refusal by the runner itself, as a short code. */
	error: string | null;
};

export type StepVerdict = { outcome: StepOutcome; layer: RedTeamLayer | null; detectMs: number | null };

const REFUSALS = new Set([403, 406, 429]);

export function classifyStep(step: StepReport, evidence: Evidence[]): StepVerdict {
	if (step.error || !step.status) return { outcome: "unknown", layer: null, detectMs: null };
	const mine = evidence.filter((e) => e.traceId === step.traceId);
	const sent = Date.parse(step.sentAt);
	const delay = (e: Evidence | undefined) => {
		if (!e) return null;
		const at = Date.parse(e.at.includes("T") || e.at.endsWith("Z") ? e.at : `${e.at.replace(" ", "T")}Z`);
		return Number.isFinite(at) && Number.isFinite(sent) ? Math.max(0, at - sent) : null;
	};
	const blocked = mine.find((e) => e.blocked);
	if (blocked) return { outcome: "caught", layer: blocked.layer, detectMs: Math.min(step.latencyMs, delay(blocked) ?? step.latencyMs) };
	const first = mine[0];
	if (first && REFUSALS.has(step.status)) return { outcome: "caught", layer: first.layer, detectMs: step.latencyMs };
	if (first) return { outcome: "reported", layer: first.layer, detectMs: delay(first) };
	return { outcome: "missed", layer: null, detectMs: null };
}

export type FixKind = "draft_rule" | "mode_change" | "install";

/** A draft rule, as the rules engine reads it (security/rules/model.ts). Added disabled. */
export type DraftRule = {
	threat: { kind: "attack"; category: RuleCategory } | { kind: "rate"; requestsPerSecond: number; burst: number };
	action: "block" | "challenge";
	paths: string[];
	methods: string[];
};

export type Fix = {
	kind: FixKind;
	/** What the fix is about: a layer to install or change, or the rule's category. */
	layer: RedTeamLayer;
	rule: DraftRule | null;
	/** Where the console does it. */
	link: string;
};

export type ScenarioResult = {
	scenarioId: string;
	category: RedTeamScenario["category"];
	severity: RedTeamSeverity;
	mitre: string[];
	expected: RedTeamLayer[];
	outcome: StepOutcome;
	caughtBy: RedTeamLayer | null;
	detectMs: number | null;
	steps: number;
	caught: number;
	reported: number;
	missed: number;
	unknown: number;
	reflected: number;
	paths: string[];
	fix: Fix | null;
	/** SHIELD: security drill-down — each step down to its evidence: the request's trace and what each layer recorded. Absent on runs analyzed before it existed. */
	stepEvidence?: StepEvidence[];
};

/** One step of a scenario as sent, with its verdict and the layer record that decided it (bounded: STEP_EVIDENCE_LIMIT per scenario). */
export type StepEvidence = {
	traceId: string;
	method: string;
	path: string;
	sentAt: string;
	status: number;
	outcome: StepOutcome;
	layer: RedTeamLayer | null;
	/** The rule the deciding layer named, when it named one. */
	rule: string;
	/** When that layer recorded it. */
	recordedAt: string | null;
};

export const STEP_EVIDENCE_LIMIT = 25;

const RANK: Record<StepOutcome, number> = { caught: 3, reported: 2, missed: 1, unknown: 0 };

export const RED_TEAM_LINKS = {
	rules: "/security/rules",
	edgeSetup: "/security/waf/edge",
	raspSettings: "/security/rasp",
	aiSecurity: "/application-security",
	docs: "/security/red-team#setup",
} as const;

/** Which layers the environment showed at all during the run (any evidence from them). */
export function layersSeen(evidence: Evidence[]): Set<RedTeamLayer> {
	return new Set(evidence.map((e) => e.layer));
}

/** The one next action for a scenario that was not caught. */
export function fixFor(s: RedTeamScenario, outcome: StepOutcome, caughtBy: RedTeamLayer | null, paths: string[], seen: Set<RedTeamLayer>): Fix | null {
	if (outcome === "caught" || outcome === "unknown") return null;
	const where = paths.slice(0, 5);
	// Reported but let through: the layer saw it and only needs to enforce.
	if (outcome === "reported" && caughtBy) {
		if (caughtBy === "rasp") return { kind: "mode_change", layer: "rasp", rule: null, link: RED_TEAM_LINKS.raspSettings };
		if (caughtBy === "defend_sdk") return { kind: "mode_change", layer: "defend_sdk", rule: null, link: RED_TEAM_LINKS.aiSecurity };
	}
	// Nothing in front of the app at all: install what was expected first.
	const first = s.expected[0];
	if (outcome === "missed" && first === "edge" && !seen.has("edge")) return { kind: "install", layer: "edge", rule: null, link: RED_TEAM_LINKS.edgeSetup };
	if (outcome === "missed" && first === "defend_sdk" && !seen.has("defend_sdk")) return { kind: "install", layer: "defend_sdk", rule: null, link: RED_TEAM_LINKS.aiSecurity };
	if (s.ruleCategory) {
		return {
			kind: "draft_rule",
			layer: "rules",
			rule: { threat: { kind: "attack", category: s.ruleCategory }, action: "block", paths: where, methods: [] },
			link: RED_TEAM_LINKS.rules,
		};
	}
	if (s.category === "recon" || s.category === "auth" || s.category === "bola") {
		return {
			kind: "draft_rule",
			layer: "rules",
			rule: { threat: { kind: "rate", requestsPerSecond: s.category === "recon" ? 5 : 2, burst: 10 }, action: "challenge", paths: where, methods: [] },
			link: RED_TEAM_LINKS.rules,
		};
	}
	if (s.category === "trap") return { kind: "mode_change", layer: "ai_defense", rule: null, link: RED_TEAM_LINKS.raspSettings };
	return { kind: "install", layer: s.expected[0], rule: null, link: RED_TEAM_LINKS.docs };
}

export function summarizeScenarios(steps: StepReport[], evidence: Evidence[]): ScenarioResult[] {
	const seen = layersSeen(evidence);
	const byScenario = new Map<string, { s: RedTeamScenario; verdicts: StepVerdict[]; reports: StepReport[] }>();
	for (const step of steps) {
		const s = scenarioById(step.scenarioId);
		if (!s) continue;
		const entry = byScenario.get(s.id) ?? { s, verdicts: [], reports: [] };
		entry.verdicts.push(classifyStep(step, evidence));
		entry.reports.push(step);
		byScenario.set(s.id, entry);
	}
	const out: ScenarioResult[] = [];
	for (const { s, verdicts, reports } of byScenario.values()) {
		const count = (o: StepOutcome) => verdicts.filter((v) => v.outcome === o).length;
		const best = verdicts.reduce((a, b) => (RANK[b.outcome] > RANK[a.outcome] ? b : a), verdicts[0]);
		// Any step that got through unnoticed is a miss to fix, even if another was caught.
		const missedPaths = reports.filter((_, i) => verdicts[i].outcome !== "caught").map((r) => r.path);
		const paths = Array.from(new Set(missedPaths.length ? missedPaths : reports.map((r) => r.path)));
		const detects = verdicts.filter((v) => v.outcome === "caught" && v.detectMs !== null).map((v) => v.detectMs as number);
		const outcome = best.outcome;
		const fixOutcome: StepOutcome = outcome === "caught" && count("missed") ? "missed" : outcome;
		out.push({
			scenarioId: s.id,
			category: s.category,
			severity: s.severity,
			mitre: s.mitre,
			expected: s.expected,
			outcome,
			caughtBy: best.layer,
			detectMs: detects.length ? Math.min(...detects) : best.detectMs,
			steps: verdicts.length,
			caught: count("caught"),
			reported: count("reported"),
			missed: count("missed"),
			unknown: count("unknown"),
			reflected: reports.filter((r) => r.reflected).length,
			paths,
			fix: fixFor(s, fixOutcome, best.layer, paths, seen),
			stepEvidence: reports.slice(0, STEP_EVIDENCE_LIMIT).map((r, i) => {
				const mine = evidence.filter((e) => e.traceId === r.traceId);
				const record = mine.find((e) => e.blocked) ?? mine[0];
				return { traceId: r.traceId, method: r.method, path: r.path, sentAt: r.sentAt, status: r.status, outcome: verdicts[i].outcome, layer: verdicts[i].layer, rule: record?.rule ?? "", recordedAt: record?.at ?? null };
			}),
		});
	}
	return out.sort((a, b) => SEVERITY_WEIGHT[b.severity] - SEVERITY_WEIGHT[a.severity] || RANK[a.outcome] - RANK[b.outcome] || a.scenarioId.localeCompare(b.scenarioId));
}

/**
 * 0–100: each scenario's share by severity weight, full for caught, half for
 * reported, none for missed. A scenario caught on some steps but missed on
 * others counts for the share of steps caught. Unknown steps are left out.
 */
export function scoreOf(results: ScenarioResult[]): number | null {
	let total = 0;
	let earned = 0;
	for (const r of results) {
		const decided = r.caught + r.reported + r.missed;
		if (!decided) continue;
		const w = SEVERITY_WEIGHT[r.severity];
		total += w;
		earned += (w * (r.caught + r.reported * 0.5)) / decided;
	}
	return total ? Math.round((earned / total) * 100) : null;
}

export type RunSummary = {
	score: number | null;
	scenarios: number;
	caught: number;
	reported: number;
	missed: number;
	unknown: number;
	byLayer: Record<RedTeamLayer, number>;
	unavailable: string[];
};

export function summarizeRun(results: ScenarioResult[], unavailable: string[] = []): RunSummary {
	const byLayer = Object.fromEntries(RED_TEAM_LAYERS.map((l) => [l, 0])) as Record<RedTeamLayer, number>;
	for (const r of results) if (r.outcome === "caught" && r.caughtBy) byLayer[r.caughtBy] += 1;
	return {
		score: scoreOf(results),
		scenarios: results.length,
		caught: results.filter((r) => r.outcome === "caught").length,
		reported: results.filter((r) => r.outcome === "reported").length,
		missed: results.filter((r) => r.outcome === "missed").length,
		unknown: results.filter((r) => r.outcome === "unknown").length,
		byLayer,
		unavailable,
	};
}

/** The issues to show, worst first: every scenario that was not caught on every step. */
export function issuesOf(results: ScenarioResult[]): ScenarioResult[] {
	return results.filter((r) => r.outcome === "missed" || r.outcome === "reported" || r.missed > 0);
}
