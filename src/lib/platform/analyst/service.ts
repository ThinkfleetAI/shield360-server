import { generateText, stepCountIs, type ModelMessage, type Tool } from "ai";
import prisma from "@/lib/prisma";
import { getModelInstance } from "@/lib/platform/chat/stream";
import { meterChatUsage, type MeteredFeature } from "@/lib/platform/chat/metering";
import { consoleLog } from "@/utils/log";
import { analystAllowance } from "./budget";
// SHIELD: hosted fair use — the plan's monthly allowance on Shield360's own model.
import { checkPlatformAiAllowance, recordPlatformAiUsage } from "@/lib/billing/fair-use";
import { resolveAnalystModel } from "./model";
import { Pseudonymiser, scrub, type Subject } from "./privacy";
import { learnRoster, loadRoster } from "./roster";
import { getAnalystSettings, type StoredSettings } from "./settings";

// The AI analyst's one way to run a model for a tenant.
//
// Every analyst feature — alert investigations now; the auditor, cost, drift
// and narrative work later — goes through runAnalystTask, which owns what
// they must all get right:
//
//   switch    the organisation's analyst setting; off means nothing runs
//   model     the environment's Rex model and key (model.ts); none means the
//             analyst is off there, and the caller records why
//   limits    on Shield360's own model, the plan's monthly allowance
//             (lib/billing/fair-use, surface "analyst"); on the
//             organisation's own key, that key's provider. Beneath either,
//             the organisation's optional daily budget and hourly cap
//             (budget.ts, off unless an administrator sets them). All
//             checked before the run
//   privacy   the feature builds its context through a Pseudonymiser handed
//             to it here, taught the tenant's people and machines (roster.ts)
//             so a name in free text is aliased too; every tool result is scrubbed again on the way back
//             to the model, so a tool that forgets cannot leak content
//   bounds    a step cap, an output limit per call and a timeout; a run whose
//             last step still asked for tools gets one more call, without
//             tools, asking for an answer from what was gathered
//   record    an analyst_runs row per run (model, tokens, cost, outcome and a
//             summary of the inputs — never the prompt), and a usage event
//             through Rex's metering
//
// It never throws: a provider error, a timeout or a database hiccup comes
// back as an outcome.

export type AnalystFeature = Extract<MeteredFeature, `analyst.${string}`>;

export type PreparedTask = {
	system: string;
	/** The brief: aggregates and metadata only, already passed through the pseudonymiser. */
	brief: string;
	tools?: Record<string, Tool>;
	/** Counts and kinds of what went in, for the run record. Never text. */
	inputSummary: Record<string, string | number | boolean | string[]>;
	/** What to ask for when the steps run out with the model still gathering. */
	wrapUp: string;
};

export type AnalystTask = {
	organisationId: string;
	databaseConfigId: string;
	feature: AnalystFeature;
	subject: { type: string; id: string };
	prepare: (context: { pseudonymiser: Pseudonymiser; settings: StoredSettings }) => Promise<PreparedTask>;
	maxSteps?: number;
	maxOutputTokens?: number;
	timeoutMs?: number;
	now?: () => Date;
};

// SHIELD: hosted fair use — "plan_allowance": the month's AI on Shield360's own model is used up.
export type RefusalReason = "disabled" | "no_model" | "budget" | "hourly_cap" | "plan_allowance";

export type AnalystTaskResult =
	| { status: "refused"; reason: RefusalReason }
	| {
			status: "ok";
			runId: string;
			text: string;
			subjects: Subject[];
			provider: string;
			model: string;
			promptTokens: number;
			completionTokens: number;
			costUsd: number;
			steps: number;
			wrappedUp: boolean;
	  }
	| { status: "failed"; runId: string | null; errorCode: string };

export const DEFAULT_MAX_STEPS = 10;
export const DEFAULT_MAX_OUTPUT_TOKENS = 1_200;
export const DEFAULT_TIMEOUT_MS = 90_000;
const MAX_GATHERED_CHARS = 12_000;

/** What a call is estimated to cost: Rex's own estimate, so the two agree. */
export const estimateCostUsd = (promptTokens: number, completionTokens: number) => (promptTokens * 0.003 + completionTokens * 0.015) / 1000;

/** A short code for why a call failed; a provider's own words never reach a record. */
export function errorCodeOf(err: unknown): string {
	const e = err as { name?: string; statusCode?: number; cause?: { name?: string } } | null;
	if (e?.name === "AbortError" || e?.name === "TimeoutError" || e?.cause?.name === "AbortError") return "timeout";
	if (e?.statusCode === 401 || e?.statusCode === 403) return "auth";
	if (e?.statusCode === 404) return "model_not_found";
	if (e?.statusCode === 429) return "rate_limited";
	if (typeof e?.statusCode === "number" && e.statusCode >= 500) return "provider_error";
	return "error";
}

/** Each tool's result scrubbed on its way back to the model. */
function guardTools(tools: Record<string, Tool> | undefined, pseudonymiser: Pseudonymiser): Record<string, Tool> | undefined {
	if (!tools) return undefined;
	const guarded: Record<string, Tool> = {};
	for (const [name, tool] of Object.entries(tools)) {
		const execute = (tool as { execute?: (input: unknown, options: unknown) => unknown }).execute;
		guarded[name] = execute
			? ({
					...tool,
					execute: async (input: unknown, options: unknown) => {
						try {
							return scrub(await execute(input, options), pseudonymiser);
						} catch {
							return { success: false, error: "The tool failed." };
						}
					},
				} as Tool)
			: tool;
	}
	return guarded;
}

type StepLike = { finishReason?: string; toolResults?: Array<{ toolName?: string; output?: unknown; result?: unknown }> };

/** What the tools returned, as text for the wrap-up call. Already scrubbed by guardTools. */
export function gatheredEvidence(steps: StepLike[] | undefined): string {
	const lines: string[] = [];
	for (const step of steps ?? []) {
		for (const result of step.toolResults ?? []) {
			const output = result.output !== undefined ? result.output : result.result;
			lines.push(`- ${result.toolName ?? "tool"}: ${JSON.stringify(output ?? null)}`);
		}
	}
	const text = lines.join("\n");
	return text.length > MAX_GATHERED_CHARS ? `${text.slice(0, MAX_GATHERED_CHARS)}…` : text;
}

const tokensOf = (usage: { inputTokens?: number; outputTokens?: number } | undefined) => ({
	prompt: usage?.inputTokens ?? 0,
	completion: usage?.outputTokens ?? 0,
});

export async function runAnalystTask(task: AnalystTask): Promise<AnalystTaskResult> {
	const now = task.now ?? (() => new Date());
	let runId: string | null = null;
	try {
		const settings = await getAnalystSettings(task.organisationId);
		if (!settings.enabled) return { status: "refused", reason: "disabled" };
		const model = await resolveAnalystModel(task.databaseConfigId);
		if (!model) return { status: "refused", reason: "no_model" };
		const allowance = await analystAllowance(task.organisationId, settings, now());
		if (!allowance.ok) return { status: "refused", reason: allowance.reason };
		// SHIELD: hosted fair use — on Shield360's own model the plan's monthly
		// allowance is the limit (with any cap the organisation set itself
		// above); whichever runs out first pauses the analyst. Runs on its own
		// provider key are not counted against the plan.
		if (model.managed && (await checkPlatformAiAllowance(task.organisationId, "analyst"))) {
			return { status: "refused", reason: "plan_allowance" };
		}

		const pseudonymiser = new Pseudonymiser(settings.pseudonymise);
		// Everyone the tenant is known to have, so a name in any free text the
		// model is sent is aliased too, not only names in labelled fields.
		if (settings.pseudonymise) learnRoster(pseudonymiser, await loadRoster(task.organisationId, task.databaseConfigId, now()));
		const prepared = await task.prepare({ pseudonymiser, settings });
		const tools = guardTools(prepared.tools, pseudonymiser);

		const run = await prisma.analystRun.create({
			data: {
				organisationId: task.organisationId,
				databaseConfigId: task.databaseConfigId,
				feature: task.feature,
				subjectType: task.subject.type,
				subjectId: task.subject.id,
				provider: model.provider,
				model: model.model,
				outcome: "running",
				startedAt: now(),
				inputSummary: { ...prepared.inputSummary, pseudonymised: settings.pseudonymise, toolsOffered: Object.keys(tools ?? {}) },
			},
			select: { id: true },
		});
		runId = run.id;

		const maxSteps = task.maxSteps ?? DEFAULT_MAX_STEPS;
		const maxOutputTokens = task.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
		const controller = new AbortController();
		const timer = setTimeout(() => controller.abort(), task.timeoutMs ?? DEFAULT_TIMEOUT_MS);
		let promptTokens = 0;
		let completionTokens = 0;
		let steps = 0;
		let wrappedUp = false;
		let text = "";
		let errorCode: string | null = null;
		try {
			const instance = getModelInstance(model.provider, model.apiKey, model.model);
			const messages: ModelMessage[] = [{ role: "user", content: prepared.brief }];
			const first = await generateText({
				model: instance,
				system: prepared.system,
				messages,
				...(tools ? { tools } : {}),
				stopWhen: stepCountIs(maxSteps),
				maxOutputTokens,
				abortSignal: controller.signal,
			});
			const used = tokensOf(first.totalUsage ?? first.usage);
			promptTokens += used.prompt;
			completionTokens += used.completion;
			steps = first.steps?.length ?? 1;
			text = (first.text ?? "").trim();
			const last = first.steps?.[first.steps.length - 1] as StepLike | undefined;
			const endedOnTools = (last?.finishReason ?? first.finishReason) === "tool-calls";
			if (endedOnTools || !text) {
				// The steps ran out mid-investigation: ask once more, with no
				// tools, for an answer from what was gathered.
				wrappedUp = true;
				const gathered = gatheredEvidence(first.steps as StepLike[] | undefined);
				const wrap = await generateText({
					model: instance,
					system: prepared.system,
					messages: [{ role: "user", content: `${prepared.brief}\n\n---\n${prepared.wrapUp}${gathered ? `\n\n${gathered}` : ""}` }],
					maxOutputTokens,
					abortSignal: controller.signal,
				});
				const more = tokensOf(wrap.totalUsage ?? wrap.usage);
				promptTokens += more.prompt;
				completionTokens += more.completion;
				steps += 1;
				text = (wrap.text ?? "").trim();
			}
			if (!text) errorCode = "empty";
		} catch (err) {
			errorCode = controller.signal.aborted ? "timeout" : errorCodeOf(err);
		} finally {
			clearTimeout(timer);
		}

		const costUsd = estimateCostUsd(promptTokens, completionTokens);
		await prisma.analystRun.update({
			where: { id: run.id },
			data: {
				promptTokens,
				completionTokens,
				costUsd,
				steps,
				outcome: errorCode === "timeout" ? "timeout" : errorCode ? "failed" : "ok",
				errorCode,
				finishedAt: now(),
				inputSummary: {
					...prepared.inputSummary,
					pseudonymised: settings.pseudonymise,
					toolsOffered: Object.keys(tools ?? {}),
					subjects: pseudonymiser.subjects().length,
					fieldsWithheld: pseudonymiser.dropped,
					wrappedUp,
				},
			},
		});
		// Charged whatever the outcome: tokens spent on a failed run were still spent.
		void meterChatUsage({
			organisationId: task.organisationId,
			feature: task.feature,
			provider: model.provider,
			model: model.model,
			promptTokens,
			completionTokens,
			costUsd,
			idempotencyKey: run.id,
		}).catch(() => false);
		// SHIELD: hosted fair use.
		if (model.managed) void recordPlatformAiUsage(task.organisationId, { tokens: promptTokens + completionTokens, costUsd });

		if (errorCode) return { status: "failed", runId: run.id, errorCode };
		return {
			status: "ok",
			runId: run.id,
			text,
			subjects: pseudonymiser.subjects(),
			provider: model.provider,
			model: model.model,
			promptTokens,
			completionTokens,
			costUsd,
			steps,
			wrappedUp,
		};
	} catch (err) {
		consoleLog(`AI analyst run failed: ${err instanceof Error ? err.name : "error"}`);
		if (runId) {
			await prisma.analystRun
				.update({ where: { id: runId }, data: { outcome: "failed", errorCode: "error", finishedAt: now() } })
				.catch(() => undefined);
		}
		return { status: "failed", runId, errorCode: "error" };
	}
}
