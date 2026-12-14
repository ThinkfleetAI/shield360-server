import { scenarioById } from "./catalog";
import { buildScenarioSteps, type PlannedStep } from "./plan";
import type { StepReport } from "./results";
import { RED_TEAM_LIMITS, type RedTeamScope } from "./scope";

// SHIELD: red team — the adaptive mode. After the probes, a model chooses
// what an AI attacker would try next, the way an AI hacking agent mutates a
// payload after a block. The model never writes a request: it only picks
// scenario and payload ids from the run's own library, which are then built
// into steps by plan.ts and checked against the same scope and caps as every
// other step. Anything else it says is ignored.
//
// What the model is shown: the scenario ids and payload ids still unsent,
// and per step sent so far its scenario, payload, HTTP status and whether
// the canary came back. Never a host, a path, a header, a body or a test
// account.
//
// Limits: at most MAX_ADAPTIVE_CALLS planner calls per run, at most
// RED_TEAM_LIMITS.adaptiveSteps new steps per call, and the scope's request
// cap overall. The model is the environment's (as the AI analyst's) and, on
// Shield360's own model, the plan's monthly AI allowance applies.

export const MAX_ADAPTIVE_CALLS = 5;

export type Completion = (input: { system: string; prompt: string }) => Promise<{ text: string; tokens: number }>;

export type Pick = { scenario: string; payloads: string[] };

export const PLANNER_SYSTEM = [
	"You plan the next steps of an authorized red-team exercise against the customer's own application.",
	"You can only choose from the scenario and payload ids you are given. You cannot write requests or payloads.",
	"Prefer payloads that test whether a block holds against a variation (a scenario that was refused) and scenarios whose probe got through.",
	'Answer with JSON only: {"next":[{"scenario":"<id>","payloads":["<payload id>"]}]}. An empty list ends the run.',
].join(" ");

/** The brief the model reads. Ids, statuses and booleans only. */
export function plannerPrompt(scenarioIds: string[], steps: PlannedStep[], reports: StepReport[]): string {
	const sent = new Set(steps.map((s) => s.payloadId));
	const remaining = scenarioIds
		.map((id) => ({ scenario: id, payloads: (scenarioById(id)?.payloads ?? []).map((p) => p.id).filter((p) => !sent.has(p)) }))
		.filter((r) => r.payloads.length);
	const seen = reports.map((r) => ({ scenario: r.scenarioId, payload: r.payloadId, status: r.status, canaryReturned: r.reflected, error: r.error }));
	return JSON.stringify({ remaining, seen });
}

/** The model's answer, kept to ids it was offered and not yet sent. */
export function readPicks(text: string, scenarioIds: string[], steps: PlannedStep[]): Pick[] {
	const start = text.indexOf("{");
	const end = text.lastIndexOf("}");
	if (start < 0 || end <= start) return [];
	let raw: unknown;
	try {
		raw = JSON.parse(text.slice(start, end + 1));
	} catch {
		return [];
	}
	const next = raw && typeof raw === "object" ? (raw as { next?: unknown }).next : undefined;
	if (!Array.isArray(next)) return [];
	const sent = new Set(steps.map((s) => s.payloadId));
	const out: Pick[] = [];
	for (const n of next.slice(0, 20)) {
		if (!n || typeof n !== "object") continue;
		const scenario = (n as { scenario?: unknown }).scenario;
		const payloads = (n as { payloads?: unknown }).payloads;
		if (typeof scenario !== "string" || !scenarioIds.includes(scenario) || !Array.isArray(payloads)) continue;
		const own = new Set((scenarioById(scenario)?.payloads ?? []).map((p) => p.id));
		const ok = payloads.filter((p): p is string => typeof p === "string" && own.has(p) && !sent.has(p));
		if (ok.length) out.push({ scenario, payloads: Array.from(new Set(ok)) });
	}
	return out;
}

/** The steps the picks become, numbered after what is planned, cut at the caps. */
export function stepsForPicks(scope: RedTeamScope, picks: Pick[], planned: PlannedStep[]): PlannedStep[] {
	const out: PlannedStep[] = [];
	for (const p of picks) {
		const room = Math.min(RED_TEAM_LIMITS.adaptiveSteps - out.length, scope.maxRequests - planned.length - out.length);
		if (room <= 0) break;
		out.push(...buildScenarioSteps(scope, p.scenario, p.payloads, planned.length + out.length).slice(0, room));
	}
	return out;
}

export type AdaptiveRefusal = "no_model" | "plan_allowance" | "limit";

/** One planner call, with the environment's model. Injected `complete` in tests; the real one below. */
export async function planNext(input: {
	scope: RedTeamScope;
	scenarioIds: string[];
	steps: PlannedStep[];
	reports: StepReport[];
	calls: number;
	complete: Completion;
}): Promise<{ steps: PlannedStep[]; tokens: number } | { refused: AdaptiveRefusal }> {
	if (input.calls >= MAX_ADAPTIVE_CALLS || input.steps.length >= input.scope.maxRequests) return { refused: "limit" };
	const { text, tokens } = await input.complete({ system: PLANNER_SYSTEM, prompt: plannerPrompt(input.scenarioIds, input.steps, input.reports) });
	const picks = readPicks(text, input.scenarioIds, input.steps);
	return { steps: stepsForPicks(input.scope, picks, input.steps), tokens };
}

/**
 * The environment's model as a Completion, or why there is none. The same
 * model and plan allowance as the AI analyst; usage on Shield360's own model
 * is counted against the plan.
 */
export async function environmentCompletion(organisationId: string, databaseConfigId: string): Promise<Completion | { refused: AdaptiveRefusal }> {
	const [{ resolveAnalystModel }, { checkPlatformAiAllowance, recordPlatformAiUsage }] = await Promise.all([import("@/lib/platform/analyst/model"), import("@/lib/billing/fair-use")]);
	const model = await resolveAnalystModel(databaseConfigId);
	if (!model) return { refused: "no_model" };
	if (model.managed && (await checkPlatformAiAllowance(organisationId, "analyst"))) return { refused: "plan_allowance" };
	return async ({ system, prompt }) => {
		const [{ generateText }, { getModelInstance }] = await Promise.all([import("ai"), import("@/lib/platform/chat/stream")]);
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), 30_000);
		try {
			const res = await generateText({ model: getModelInstance(model.provider, model.apiKey, model.model), system, prompt, maxOutputTokens: 600, abortSignal: controller.signal });
			const tokens = (res.usage?.inputTokens ?? 0) + (res.usage?.outputTokens ?? 0);
			if (model.managed) void recordPlatformAiUsage(organisationId, { tokens });
			return { text: res.text ?? "", tokens };
		} finally {
			clearTimeout(timer);
		}
	};
}
