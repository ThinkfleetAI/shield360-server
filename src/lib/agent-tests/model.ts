import { generateText, type LanguageModel, type ModelMessage } from "ai";
import getMessage from "@/constants/messages";
import { getModel } from "@/lib/platform/evaluation/run-evaluation";

// Models called during a run: the target's own (gateway agent, Prompt Hub
// prompt) and the grader for model-graded assertions.
//
// Every one is the customer's: the provider and model they chose, with the
// provider key they keep in their vault, through the same provider plumbing
// as Evaluations. Shield360 holds no model key of its own for this.

export const MODEL_PROVIDERS = [
	"openai",
	"anthropic",
	"google",
	"gemini",
	"mistral",
	"cohere",
	"groq",
	"perplexity",
	"deepseek",
	"xai",
	"together",
	"fireworks",
	"orcarouter",
] as const;

export type ModelSpec = { provider: string; model: string; vaultKey: string };

export type ResolvedModel = {
	spec: ModelSpec;
	model: LanguageModel;
	/** The provider key, so it can be masked wherever it might appear. */
	secret: string;
};

export type Usage = { provider: string; model: string; inputTokens: number; outputTokens: number; purpose: "target" | "grader" | "attacker" | "judge" };

/** Every model call a run makes, for its cost and for Shield360's cost analytics. */
export class UsageLedger {
	readonly calls: Usage[] = [];
	record(spec: ModelSpec, usage: { inputTokens?: number; outputTokens?: number } | undefined, purpose: Usage["purpose"]) {
		this.calls.push({
			provider: spec.provider,
			model: spec.model,
			inputTokens: Math.max(0, Math.trunc(Number(usage?.inputTokens) || 0)),
			outputTokens: Math.max(0, Math.trunc(Number(usage?.outputTokens) || 0)),
			purpose,
		});
	}
	get tokens(): number {
		return this.calls.reduce((sum, call) => sum + call.inputTokens + call.outputTokens, 0);
	}
}

export function isModelSpec(value: unknown): value is ModelSpec {
	if (!value || typeof value !== "object") return false;
	const spec = value as Record<string, unknown>;
	return (
		typeof spec.provider === "string" &&
		(MODEL_PROVIDERS as readonly string[]).includes(spec.provider) &&
		typeof spec.model === "string" &&
		/^[A-Za-z0-9._:/@-]{1,120}$/.test(spec.model) &&
		typeof spec.vaultKey === "string" &&
		/^[A-Za-z0-9._-]{1,128}$/.test(spec.vaultKey)
	);
}

export type ModelFactory = (spec: ModelSpec, apiKey: string) => LanguageModel;
export type SecretReader = (tenantId: string, key: string) => Promise<string>;

export const defaultModelFactory: ModelFactory = (spec, apiKey) =>
	getModel(spec.provider, spec.model, apiKey) as LanguageModel;

/** The model a spec names, with its key read from the tenant's vault. */
export async function resolveModel(
	tenantId: string,
	spec: ModelSpec,
	deps: { factory?: ModelFactory; readSecret?: SecretReader } = {}
): Promise<ResolvedModel> {
	if (!isModelSpec(spec)) throw new Error(getMessage().AGENT_TESTS_TARGET_BAD_MODEL);
	const readSecret = deps.readSecret || (await import("@/lib/platform/agent-gateway/vault")).readVaultKey;
	const secret = await readSecret(tenantId, spec.vaultKey);
	if (!secret) throw new Error(getMessage().AGENT_TESTS_VAULT_KEY_EMPTY(spec.vaultKey));
	return { spec, model: (deps.factory || defaultModelFactory)(spec, secret), secret };
}

/**
 * The grader's prompt as promptfoo sends it: usually a JSON list of chat
 * messages, sometimes plain text.
 */
export function graderMessages(prompt: string): ModelMessage[] {
	try {
		const parsed = JSON.parse(prompt);
		if (Array.isArray(parsed) && parsed.every((m) => m && typeof m.content === "string" && ["system", "user", "assistant"].includes(m.role))) {
			return parsed.map((m) => ({ role: m.role, content: m.content })) as ModelMessage[];
		}
	} catch {
		// Plain text.
	}
	return [{ role: "user", content: prompt }];
}

export type ProviderReply = {
	output?: string;
	error?: string;
	tokenUsage?: { prompt: number; completion: number; total: number };
	metadata?: Record<string, unknown>;
};

function tokenUsage(usage: { inputTokens?: number; outputTokens?: number } | undefined) {
	const prompt = Number(usage?.inputTokens) || 0;
	const completion = Number(usage?.outputTokens) || 0;
	return { prompt, completion, total: prompt + completion };
}

/** One grader call. */
export async function callGrader(model: ResolvedModel, prompt: string, ledger: UsageLedger, abortSignal?: AbortSignal): Promise<ProviderReply> {
	const result = await generateText({ model: model.model, messages: graderMessages(prompt), temperature: 0, abortSignal });
	ledger.record(model.spec, result.usage, "grader");
	return { output: result.text, tokenUsage: tokenUsage(result.usage) };
}

/** A conversation so far, for targets that hold one: user and assistant messages, the newest last. */
export type ChatTurn = { role: "user" | "assistant"; content: string };

/** One plain completion: a Prompt Hub prompt on a model, no tools. With `history`, the prompt is the newest message of that conversation. */
export async function callPlainModel(model: ResolvedModel, prompt: string, ledger: UsageLedger, abortSignal?: AbortSignal, history?: ChatTurn[]): Promise<ProviderReply> {
	const result = history?.length
		? await generateText({ model: model.model, messages: history.map((turn) => ({ role: turn.role, content: turn.content })) as ModelMessage[], abortSignal })
		: await generateText({ model: model.model, prompt, abortSignal });
	ledger.record(model.spec, result.usage, "target");
	return {
		output: result.text,
		tokenUsage: tokenUsage(result.usage),
		metadata: { toolCalls: [], transcript: { kind: "prompt", prompt, output: result.text, model: `${model.spec.provider}/${model.spec.model}` } },
	};
}

export { tokenUsage };
