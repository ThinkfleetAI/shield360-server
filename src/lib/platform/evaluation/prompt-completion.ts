// Where evaluations find the prompt and the response on a span. Pure, so the
// stored-trace path (index.ts) and the in-flight path (in-flight/select.ts)
// read the same keys in the same order.

/** Span attributes holding the prompt, most specific first. */
export const PROMPT_ATTRIBUTE_KEYS = ["gen_ai.input.messages", "gen_ai.prompt", "gen_ai.content.prompt", "gen_ai.request.input"] as const;

/** Span attributes holding the response, most specific first. */
export const RESPONSE_ATTRIBUTE_KEYS = ["gen_ai.output.messages", "gen_ai.completion", "gen_ai.content.completion", "gen_ai.response.output"] as const;

/** The span event attributes older instrumentations put them in. */
export const PROMPT_EVENT_KEY = "gen_ai.prompt";
export const RESPONSE_EVENT_KEY = "gen_ai.completion";

/** The first non-blank value among `keys`. */
export function firstNonEmpty(attrs: Record<string, unknown>, keys: readonly string[]): string {
	for (const key of keys) {
		const value = attrs[key];
		if (typeof value === "string" && value.trim() !== "") return value;
	}
	return "";
}
