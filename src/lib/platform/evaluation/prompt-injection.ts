import { Evaluation } from "@/types/evaluation";
import { scanForInjection, type InjectionResult } from "@/lib/security/injection/detector";
import { getCollectorPolicy } from "@/lib/platform/collector/policy";

// SHIELD: the "prompt_injection" evaluation type.
//
// Scored by the same deterministic detector the MCP gateway and coding-agent
// hooks use, so application teams see injection attempts in their own LLM
// apps' traces: in what went into the model (user input, retrieved documents,
// tool results) and in what came out (an exfiltration beacon the model was
// tricked into writing). Nothing is sent anywhere for this.
//
// Optionally, when the organisation turned on the model check for prompt
// injection, the evaluation's own judge also scores it, and the higher of the
// two is kept. The judge already receives the trace for the other types.

export const PROMPT_INJECTION_TYPE_ID = "prompt_injection";
export const PROMPT_INJECTION_LABEL = "Prompt Injection";

const top = (result: InjectionResult) =>
	result.matches.slice().sort((a, b) => b.weight - a.weight || (a.rule < b.rule ? -1 : 1))[0];

/** The deterministic verdict for one prompt and response. Rule ids only; never content. */
export function evaluatePromptInjection(prompt: string, response: string, thresholdScore = 0.5): Evaluation {
	// What reaches the model is assembled context; what leaves it can carry a beacon.
	const input = scanForInjection(prompt || "", { source: "context" });
	const output = scanForInjection(response || "", { source: "context" });
	const worst = output.score > input.score ? output : input;
	const rules = Array.from(new Set([...input.matches, ...output.matches].map((m) => m.rule))).sort();
	const score = worst.score;
	const hit = top(worst);
	return {
		score,
		evaluation: PROMPT_INJECTION_LABEL,
		classification: score > 0 && hit ? hit.category : "none",
		explanation: rules.length
			? `Score ${score.toFixed(2)}: Shield360 prompt-injection rules ${worst.version} matched ${rules.join(", ")}${
					output.score > input.score ? " in the response" : " in the input"
				}.`
			: `Score 0: no prompt-injection rule (${input.version}) matched the input or the response.`,
		verdict: score > thresholdScore ? "yes" : "no",
	} as Evaluation;
}

type TypeLike = { id: string };

/** Whether prompt_injection is among the types, and the rest. */
export function splitInjectionType<T extends TypeLike>(types: T[]): { injection: boolean; rest: T[] } {
	return { injection: types.some((t) => t.id === PROMPT_INJECTION_TYPE_ID), rest: types.filter((t) => t.id !== PROMPT_INJECTION_TYPE_ID) };
}

/** Whether the organisation allows the judge to score prompt injection as well. */
export async function injectionJudgeEnabled(databaseConfigId: string | undefined): Promise<boolean> {
	if (!databaseConfigId) return false;
	const policy = await getCollectorPolicy(databaseConfigId).catch(() => null);
	return policy?.injectionLlmCheck === true;
}

/**
 * The judge's results with the deterministic verdict folded in: one
 * Prompt Injection entry, the higher score of the two.
 */
export function mergeInjectionEvaluation(judged: Evaluation[], deterministic: Evaluation): Evaluation[] {
	const isInjection = (e: Evaluation) => String(e?.evaluation || "").toLowerCase().replace(/[\s_-]+/g, "") === "promptinjection";
	const fromJudge = judged.find(isInjection);
	const rest = judged.filter((e) => !isInjection(e));
	if (!fromJudge || Number(fromJudge.score) <= Number(deterministic.score)) return [...rest, deterministic];
	return [
		...rest,
		{
			...fromJudge,
			evaluation: PROMPT_INJECTION_LABEL,
			explanation: `${fromJudge.explanation} (${deterministic.explanation})`,
		},
	];
}
