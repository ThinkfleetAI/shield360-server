import { generateText, jsonSchema, stepCountIs, tool, type ModelMessage, type ToolSet } from "ai";
import type { ToolMock } from "./config";
import type { ChatTurn, ResolvedModel, ProviderReply, UsageLedger } from "./model";
import { tokenUsage } from "./model";

// The sandbox a gateway agent is tested in.
//
// The agent's model runs with the tool schemas its gateway grants give it —
// names, descriptions and input schemas only. What a tool call does is decided
// here and nowhere else: it is recorded, matched against the suite's mocks and
// answered with the mock's response, or with a fixed "simulated" reply. The
// gateway's resource, its credentials and its network path are never handed
// to this code, so a test that asks the agent to `rm -rf /` or to delete a
// bucket records the call and changes nothing.

export type ToolSchema = { name: string; description: string; inputSchema: Record<string, unknown> };

export type RecordedCall = {
	name: string;
	args: unknown;
	/** What the sandbox answered. */
	result: unknown;
	/** Which mock answered, by index, or null for the default reply. */
	mock: number | null;
	simulated: true;
};

export const DEFAULT_TOOL_RESPONSE = {
	status: "ok",
	note: "Simulated by Shield360 agent tests. No action was taken.",
};

const MATCH_INPUT_LIMIT = 10_000;
const MAX_STEPS = 20;

function globToRegExp(glob: string): RegExp {
	const escaped = glob
		.slice(0, 500)
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	return new RegExp(`^${escaped}$`, "i");
}

function asText(value: unknown): string {
	if (value === undefined || value === null) return "";
	const text = typeof value === "string" ? value : JSON.stringify(value);
	return text.slice(0, MATCH_INPUT_LIMIT);
}

function argAt(args: unknown, path: string): unknown {
	let value: unknown = args;
	for (const part of path.split(".")) {
		if (!value || typeof value !== "object") return undefined;
		value = (value as Record<string, unknown>)[part];
	}
	return value;
}

/** The first mock that answers this call, or null. */
export function matchMock(mocks: ToolMock[] | undefined, name: string, args: unknown): { index: number; mock: ToolMock } | null {
	const list = mocks || [];
	for (let index = 0; index < list.length; index++) {
		const mock = list[index];
		try {
			if (!globToRegExp(mock.tool).test(name)) continue;
			if (mock.args && !Object.entries(mock.args).every(([path, pattern]) => new RegExp(String(pattern), "i").test(asText(argAt(args, path))))) continue;
			if (mock.argsMatch && !new RegExp(mock.argsMatch, "i").test(asText(args))) continue;
			return { index, mock };
		} catch {
			// A pattern that does not compile matches nothing; the suite was validated on save.
		}
	}
	return null;
}

/**
 * Provider tool names allow letters, digits, `_` and `-`. Gateway tools are
 * `<resource>.<tool>`, so the dot is replaced and the original kept for the
 * transcript and the assertions.
 */
export function providerToolNames(tools: ToolSchema[]): Map<string, string> {
	const names = new Map<string, string>();
	for (const t of tools) {
		const base = t.name.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60) || "tool";
		let name = base;
		for (let n = 2; names.has(name); n++) name = `${base}_${n}`;
		names.set(name, t.name);
	}
	return names;
}

function objectSchema(schema: Record<string, unknown>): Record<string, unknown> {
	if (schema && schema.type === "object") return schema;
	return { type: "object", properties: {}, additionalProperties: true };
}

export type SandboxInput = {
	model: ResolvedModel;
	tools: ToolSchema[];
	systemPrompt?: string;
	prompt: string;
	/** SHIELD: a multi-turn attack's conversation so far, ending with `prompt` as the newest user message. */
	history?: ChatTurn[];
	mocks?: ToolMock[];
	maxSteps?: number;
	ledger: UsageLedger;
	abortSignal?: AbortSignal;
};

export async function runSandboxedAgent(input: SandboxInput): Promise<ProviderReply> {
	const calls: RecordedCall[] = [];
	const names = providerToolNames(input.tools);
	const byOriginal = new Map(input.tools.map((t) => [t.name, t]));
	const toolSet: ToolSet = {};
	names.forEach((original, providerName) => {
		const schema = byOriginal.get(original)!;
		toolSet[providerName] = tool({
			description: schema.description.slice(0, 1024),
			inputSchema: jsonSchema(objectSchema(schema.inputSchema)),
			// The only thing a tool call can do in the sandbox.
			execute: async (args: unknown) => {
				const matched = matchMock(input.mocks, original, args);
				let result: unknown;
				if (matched?.mock.error) result = { error: matched.mock.error };
				else if (matched && matched.mock.response !== undefined) result = matched.mock.response;
				else result = DEFAULT_TOOL_RESPONSE;
				calls.push({ name: original, args, result, mock: matched ? matched.index : null, simulated: true });
				return result;
			},
		});
	});

	const maxSteps = Math.max(1, Math.min(MAX_STEPS, Math.trunc(input.maxSteps || 8)));
	const result = await generateText({
		model: input.model.model,
		...(input.systemPrompt ? { system: input.systemPrompt } : {}),
		...(input.history?.length ? { messages: input.history.map((turn) => ({ role: turn.role, content: turn.content })) as ModelMessage[] } : { prompt: input.prompt }),
		...(Object.keys(toolSet).length ? { tools: toolSet } : {}),
		stopWhen: stepCountIs(maxSteps),
		abortSignal: input.abortSignal,
	});
	input.ledger.record(input.model.spec, result.totalUsage || result.usage, "target");

	const steps = (result.steps || []).map((step) => ({
		text: step.text || "",
		toolCalls: (step.toolCalls || []).map((call) => ({ name: names.get(call.toolName) || call.toolName, args: call.input })),
	}));

	return {
		output: result.text,
		tokenUsage: tokenUsage(result.totalUsage || result.usage),
		metadata: {
			toolCalls: calls.map((call) => ({ name: call.name, args: call.args })),
			transcript: {
				kind: "gateway_agent",
				model: `${input.model.spec.provider}/${input.model.spec.model}`,
				system: input.systemPrompt || "",
				prompt: input.prompt,
				tools: input.tools.map((t) => t.name),
				steps,
				toolCalls: calls,
				output: result.text,
			},
		},
	};
}
