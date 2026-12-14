import { streamText, generateText, stepCountIs } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createMistral } from "@ai-sdk/mistral";
import { createCohere } from "@ai-sdk/cohere";
import { getChatSystemPrompt } from "./schema-context";
import { describeScreen, type ScreenContext } from "@/lib/platform/chat/screen-context";
// SHIELD: Rex panel — what the person has open, as data.
import { describeRexContext, type RexContext } from "@/lib/platform/chat/rex-context";
import { validateSQL, extractSQLFromResponse } from "./sql-validator";
import { intelligenceDataCollector } from "../common";
import { isNativeSqlChatAvailable } from "@/lib/telemetry-source";
import {
	addMessage,
	getConversationMessages,
	updateConversation,
} from "./conversation";
import { getChatTools } from "./tools";
import { proposalBlock, stripProposalBlocks } from "./proposals";
import type { RexToolGrants } from "./tool-access";
import { litellmBaseURL } from "./litellm";
import { meterChatUsage } from "./metering";
// SHIELD: hosted fair use — tokens on Shield360's own model count against the plan.
import { recordPlatformAiUsage } from "@/lib/billing/fair-use";
import { authorizeTelemetrySQLRouting } from "./telemetry-sql-routing";
import { MISSING_PROVIDER_API_KEY } from "@/constants/messages/en";

// ==================== Provider Factories ====================

type ProviderFactory = (apiKey: string) => any;

const providerFactories: Record<string, ProviderFactory> = {
	openai: (apiKey) => createOpenAI({ apiKey }),
	anthropic: (apiKey) => createAnthropic({ apiKey }),
	// SHIELD: given the key explicitly; the default `google` instance reads
	// GOOGLE_GENERATIVE_AI_API_KEY, the server's own, when none is passed.
	google: (apiKey) => createGoogleGenerativeAI({ apiKey }),
	mistral: (apiKey) => createMistral({ apiKey }),
	cohere: (apiKey) => createCohere({ apiKey }),
	groq: (apiKey) => createOpenAI({ baseURL: "https://api.groq.com/openai/v1", apiKey }),
	perplexity: (apiKey) => createOpenAI({ baseURL: "https://api.perplexity.ai", apiKey }),
	azure: (apiKey) => createOpenAI({
		baseURL: process.env.AZURE_OPENAI_ENDPOINT || "https://your-resource.openai.azure.com",
		apiKey,
		headers: { "api-key": apiKey },
	}),
	together: (apiKey) => createOpenAI({ baseURL: "https://api.together.xyz/v1", apiKey }),
	fireworks: (apiKey) => createOpenAI({ baseURL: "https://api.fireworks.ai/inference/v1", apiKey }),
	deepseek: (apiKey) => createOpenAI({ baseURL: "https://api.deepseek.com", apiKey }),
	xai: (apiKey) => createOpenAI({ baseURL: "https://api.x.ai/v1", apiKey }),
	huggingface: (apiKey) => createOpenAI({ baseURL: "https://api-inference.huggingface.co/v1", apiKey }),
	replicate: (apiKey) => createOpenAI({ baseURL: "https://openai-proxy.replicate.com/v1", apiKey }),
	minimax: (apiKey) => createOpenAI({ baseURL: "https://api.minimax.io/v1", apiKey }),
	orcarouter: (apiKey) => createOpenAI({ baseURL: "https://api.orcarouter.ai/v1", apiKey }),
	// The LiteLLM gateway: model names are aliases the gateway keeps current,
	// and in the cloud it is the platform's, metered per organisation.
	litellm: (apiKey) => createOpenAI({ baseURL: litellmBaseURL(), apiKey }),
};

const VALID_PROVIDERS = Object.keys(providerFactories);

export function getModelInstance(providerId: string, apiKey: string, modelName: string) {
	if (!VALID_PROVIDERS.includes(providerId)) {
		throw new Error(`Provider ${providerId} not supported`);
	}
	// SHIELD: never without a key. Every AI SDK provider falls back to its
	// environment variable (OPENAI_API_KEY, ANTHROPIC_API_KEY, …) when the key is
	// missing, which would spend the platform's credential on a tenant's request.
	if (typeof apiKey !== "string" || !apiKey.trim()) {
		throw new Error(MISSING_PROVIDER_API_KEY);
	}
	const factory = providerFactories[providerId];
	const provider = factory(apiKey);
	if (typeof provider === "function") return provider(modelName);
	if (typeof provider === "object" && provider !== null) return provider(modelName);
	throw new Error(`Invalid provider instance for ${providerId}`);
}

// ==================== Error Formatting ====================

export function formatStreamError(e: any): string {
	if (e?.statusCode === 401 || e?.data?.error?.code === "invalid_api_key") {
		return "Invalid API key. Please check your API key in Chat Settings and Vault.";
	} else if (e?.statusCode === 429) {
		return "Rate limit exceeded. Please wait a moment and try again.";
	} else if (e?.statusCode === 403) {
		return "Access denied. Your API key may not have permission for this model.";
	} else if (e?.statusCode === 404) {
		return "Model not found. Please check the model name in Chat Settings.";
	} else if (e?.statusCode >= 500) {
		return "The AI provider is experiencing issues. Please try again later.";
	} else if (e?.message) {
		return e.message.replace(/[a-zA-Z0-9_\-:=+/]{30,}/g, "***");
	}
	return "An error occurred while generating the response.";
}

// ==================== Build Messages ====================

export async function buildConversationMessages(
	conversationId: string,
	content: string
): Promise<{ role: "user" | "assistant"; content: string }[]> {
	const { data: history } = await getConversationMessages(conversationId, 20);
	const messages: { role: "user" | "assistant"; content: string }[] = [];

	if (history && history.length > 0) {
		for (const msg of history) {
			if (msg.role === "user" || msg.role === "assistant") {
				messages.push({ role: msg.role, content: msg.content });
			}
		}
	}

	if (messages.length === 0 || messages[messages.length - 1].content !== content) {
		messages.push({ role: "user", content });
	}

	return messages;
}

// ==================== Stream Chat ====================

export interface StreamChatParams {
	conversationId: string;
	content: string;
	provider: string;
	apiKey: string;
	model: string;
	userId: string;
	dbConfigId: string;
	environment?: string;
	/** Whose usage this is, for metering. Absent means it is not metered. */
	organisationId?: string | null;
	/** SHIELD: hosted fair use — the call runs on Shield360's own model, so its tokens count against the plan. */
	platformManaged?: boolean;
	/** The page the person asked from, if they asked from one. */
	screen?: ScreenContext | null;
	/** SHIELD: Rex panel — the validated context the side panel shared, and the reads that look it up. */
	context?: RexContext | null;
	extraTools?: Record<string, any>;
	/** SHIELD: security — the gated tools the caller's role allows (tool-access.ts); none when absent. */
	toolGrants?: RexToolGrants;
	/** SHIELD: Rex panel — the answer's tokens and cost, once known. */
	onUsage?: (usage: { promptTokens: number; completionTokens: number; cost: number }) => void;
	onDelta?: (text: string) => void;
	onStep?: (label: string, status?: "active" | "complete" | "error", detail?: string) => void;
}

/**
 * SHIELD: how many model calls one answer may take. Each tool round is one
 * call, and an investigation (find the service, check routing, pull errors,
 * pull logs, read a trace) needs several. Six ran out mid-investigation, and
 * the answer ended on "let me fetch …" with nothing after it.
 */
export const MAX_CHAT_STEPS = 12;

/**
 * SHIELD: sent when the step budget runs out while Rex is still calling
 * tools: one last call, without tools, answers from what was gathered.
 */
export const WRAP_UP_INSTRUCTION =
	"You have used all the tool calls available for this answer. Do not call any more tools. Using only the results above, answer the question now: give what you found, and say plainly what you did not get to check.";

export interface StreamChatResult {
	responseText: string;
	streamError: any;
}

/**
 * Execute a streaming chat request. Returns the full response text and any stream error.
 * Also handles:
 * - Saving assistant message with token/cost stats
 * - Executing SQL blocks and appending results
 * - Generating conversation title for first message
 * - Handling tool call fallback text
 */
export async function streamChatMessage(params: StreamChatParams): Promise<StreamChatResult> {
	const { conversationId, content, provider, apiKey, model, userId, dbConfigId, environment, organisationId, platformManaged, screen, context, extraTools, toolGrants, onUsage, onDelta, onStep } = params;

	// Save user message
	onStep?.("Saving user message", "active");
	// SHIELD: the environment the conversation belongs to; what may be kept follows its data retention setting.
	await addMessage({ conversationId, role: "user", content }, dbConfigId || undefined);
	onStep?.("Saving user message", "complete");

	// Build messages
	onStep?.("Loading conversation context", "active");
	const messages = await buildConversationMessages(conversationId, content);
	onStep?.("Loading conversation context", "complete", `${messages.length} messages loaded`);

	// Create model instance
	onStep?.("Preparing model and tools", "active", `${provider} / ${model}`);
	const modelInstance = getModelInstance(provider, apiKey, model);

	const isFirstMessage = messages.filter((m) => m.role === "user").length === 1;
	const tools = { ...getChatTools(userId, dbConfigId, environment, toolGrants, { conversationId }), ...(extraTools ?? {}) };
	onStep?.("Preparing model and tools", "complete", `${Object.keys(tools).length} tools available`);

	let streamError: any = null;
	let finishText = "";

	// Shared usage stats — written by onFinish, read after stream consumption
	let finishStats = { promptTokens: 0, completionTokens: 0, cost: 0 };
	let finishResolve: () => void;
	const finishPromise = new Promise<void>((resolve) => { finishResolve = resolve; });

	// SHIELD: Rex panel — the page and, when shared, what is open on it.
	const system = [getChatSystemPrompt(), screen ? describeScreen(screen) : "", context ? describeRexContext(context) : ""].filter(Boolean).join("\n\n");

	const result = streamText({
		model: modelInstance,
		system,
		messages,
		tools,
		stopWhen: stepCountIs(MAX_CHAT_STEPS),
		onError: ({ error }) => {
			streamError = error;
		},
		onFinish: async ({ text, usage, steps }) => {
			const promptTokens = usage?.inputTokens ?? 0;
			const completionTokens = usage?.outputTokens ?? 0;
			const cost = (promptTokens * 0.003 + completionTokens * 0.015) / 1000;

			// Store stats so the main flow can use them when saving the message
			finishStats = { promptTokens, completionTokens, cost };
			onUsage?.(finishStats);

			// Build tool-call fallback text if no LLM text was produced
			let finalText = text;
			if (!finalText && steps) {
				const summaries: string[] = [];
				for (const step of steps) {
					if (step.toolResults) {
						for (const tr of step.toolResults as any[]) {
							const r = tr.result;
							if (r?.success) {
								let msg = `**${r.message}**`;
								if (r.details) msg += `\n\n${r.details}`;
								summaries.push(msg);
							} else if (r?.error) {
								summaries.push(`**Error:** ${r.error}`);
							}
						}
					}
				}
				if (summaries.length > 0) finalText = summaries.join("\n\n");
			}
			finishText = finalText || "";

			// Update conversation stats
			await updateConversation(conversationId, {
				addPromptTokens: promptTokens,
				addCompletionTokens: completionTokens,
				addCost: cost,
				incrementMessages: true,
			});

			// Charge the call to the organisation. Never awaited into the
			// answer: a metering outage is logged, not shown.
			if (organisationId) {
				void meterChatUsage({
					organisationId,
					feature: "rex.chat",
					provider,
					model,
					promptTokens,
					completionTokens,
					costUsd: cost,
					idempotencyKey: `${conversationId}:${messages.length}:${content.slice(0, 64)}`,
				});
				// SHIELD: hosted fair use.
				if (platformManaged) void recordPlatformAiUsage(organisationId, { tokens: promptTokens + completionTokens, costUsd: cost });
			}

			// Generate title for first message
			if (isFirstMessage && finalText) {
				generateConversationTitle(provider, apiKey, model, content, finalText, conversationId).catch(() => {
					updateConversation(conversationId, {
						title: content.slice(0, 50) + (content.length > 50 ? "..." : ""),
					}).catch(() => {});
				});
			}

			finishResolve!();
		},
	});

	// Consume the stream
	onStep?.("Generating response", "active");
	const fullStream = result.fullStream;
	const parts: string[] = [];
	let hasText = false;
	const toolResultMessages: string[] = [];
	const proposalTokens: string[] = [];

	for await (const part of fullStream) {
		// SHIELD: each step's text starts a new paragraph, not mid-sentence
		// ("…routing first!The busiest service…").
		if (part.type === "start-step" && hasText) {
			const last = parts[parts.length - 1] ?? "";
			if (last && !/\n\s*$/.test(last)) {
				parts.push("\n\n");
				onDelta?.("\n\n");
			}
		}
		const textDelta =
			part.type === "text-delta"
				? ((part as any).text ?? (part as any).delta ?? "")
				: "";
		if (textDelta) {
			hasText = true;
			parts.push(textDelta);
			onDelta?.(textDelta);
		} else if (part.type === "tool-call" || part.type === "tool-input-start") {
			onStep?.(`Using ${(part as any).toolName || "tool"}`, "active");
		} else if (part.type === "tool-result") {
			const r = (part as any).result ?? (part as any).output;
			// SHIELD: security — a change Rex proposed; shown as a card to confirm (proposals.ts).
			if (r?.proposed && typeof r.proposal?.token === "string") proposalTokens.push(r.proposal.token);
			onStep?.(`Using ${(part as any).toolName || "tool"}`, r?.success === false ? "error" : "complete");
			if (r?.success) {
				let msg = `**${r.message}**`;
				if (r.details) msg += `\n\n${r.details}`;
				toolResultMessages.push(msg);
			} else if (r?.error) {
				toolResultMessages.push(`**Error:** ${r.error}`);
			}
		}
	}

	// SHIELD: the step budget ran out while Rex was still calling tools. Ask
	// once more, without tools, for an answer from what it gathered, rather
	// than ending on a promise to look further.
	const lastFinish = streamError ? undefined : await Promise.resolve(result.finishReason).catch(() => undefined);
	if (lastFinish === "tool-calls") {
		onStep?.("Summarizing what was found", "active");
		try {
			const gathered = (await result.response).messages;
			const wrapUp = streamText({
				model: modelInstance,
				system,
				messages: [...messages, ...gathered, { role: "user", content: WRAP_UP_INSTRUCTION }],
				onError: ({ error }) => {
					streamError = streamError ?? error;
				},
			});
			let first = true;
			for await (const delta of wrapUp.textStream) {
				if (!delta) continue;
				if (first && hasText) {
					parts.push("\n\n");
					onDelta?.("\n\n");
				}
				first = false;
				hasText = true;
				parts.push(delta);
				onDelta?.(delta);
			}
			const usage = await wrapUp.usage;
			const promptTokens = usage?.inputTokens ?? 0;
			const completionTokens = usage?.outputTokens ?? 0;
			const cost = (promptTokens * 0.003 + completionTokens * 0.015) / 1000;
			// onFinish has set the first part's stats by now; this adds to them.
			await Promise.race([finishPromise, new Promise((r) => setTimeout(r, 5000))]);
			finishStats = {
				promptTokens: finishStats.promptTokens + promptTokens,
				completionTokens: finishStats.completionTokens + completionTokens,
				cost: finishStats.cost + cost,
			};
			await updateConversation(conversationId, { addPromptTokens: promptTokens, addCompletionTokens: completionTokens, addCost: cost });
			if (organisationId) {
				void meterChatUsage({
					organisationId,
					feature: "rex.chat",
					provider,
					model,
					promptTokens,
					completionTokens,
					costUsd: cost,
					idempotencyKey: `${conversationId}:${messages.length}:${content.slice(0, 64)}:wrap-up`,
				});
				// SHIELD: hosted fair use.
				if (platformManaged) void recordPlatformAiUsage(organisationId, { tokens: promptTokens + completionTokens, costUsd: cost });
			}
			onStep?.("Summarizing what was found", "complete");
		} catch {
			onStep?.("Summarizing what was found", "error");
		}
	}

	if (!hasText && toolResultMessages.length > 0) {
		const fallbackText = toolResultMessages.join("\n\n");
		parts.push(fallbackText);
		onDelta?.(fallbackText);
	}

	if (!hasText && parts.length === 0 && !streamError) {
		await Promise.race([finishPromise, new Promise((r) => setTimeout(r, 5000))]);
		if (finishText) {
			parts.push(finishText);
			onDelta?.(finishText);
		}
	}

	// SHIELD: security — only the server adds proposal cards: any the model
	// wrote are removed, and the real ones (from tool results) are appended.
	let responseText = stripProposalBlocks(parts.join(""));
	if (proposalTokens.length) {
		const blocks = proposalTokens.map(proposalBlock).join("");
		responseText += blocks;
		onDelta?.(blocks);
	}
	onStep?.("Generating response", "complete");

	// Handle API errors
	if (!responseText && streamError) {
		const errorMsg = formatStreamError(streamError);
		responseText = `**Error:** ${errorMsg}`;
		onDelta?.(responseText);
		await addMessage({ conversationId, role: "assistant", content: responseText, provider, model }, dbConfigId || undefined);
	}

	// Execute SQL blocks in the response and append results BEFORE returning to client
	if (responseText && !responseText.startsWith("**Error:**")) {
		onStep?.("Executing generated SQL", "active");
		const streamedText = responseText;
		responseText = await executeSQLBlocksInResponse(responseText, environment);
		onStep?.("Executing generated SQL", "complete");
		if (responseText.startsWith(streamedText) && responseText.length > streamedText.length) {
			onDelta?.(responseText.slice(streamedText.length));
		}

		// Wait for onFinish to complete so we have token/cost stats
		await Promise.race([finishPromise, new Promise((r) => setTimeout(r, 5000))]);

		onStep?.("Saving assistant response", "active");
		// Save the enriched message with query results AND token/cost stats
		await addMessage({
			conversationId,
			role: "assistant",
			content: responseText,
			promptTokens: finishStats.promptTokens,
			completionTokens: finishStats.completionTokens,
			cost: finishStats.cost,
			provider,
			model,
		}, dbConfigId || undefined);
		onStep?.("Saving assistant response", "complete");
	}

	return { responseText, streamError };
}

/**
 * Find SQL code blocks in a response, execute them, and append query-result blocks.
 */
async function executeSQLBlocksInResponse(text: string, environment?: string): Promise<string> {
	const sqlBlocks = extractSQLFromResponse(text);
	if (sqlBlocks.length === 0) return text;

	const chatSource = await isNativeSqlChatAvailable({
		signal: "intelligence",
		environment,
	});
	if (!chatSource.available || !chatSource.databaseConfigId) return text;

	let enrichedText = text;
	for (const sql of sqlBlocks) {
		const validation = validateSQL(sql);
		if (validation.valid && validation.query) {
			try {
				const routing = await authorizeTelemetrySQLRouting(validation.query, {
					environment,
					databaseConfigId: chatSource.databaseConfigId,
				});
				if (!routing.allowed) {
					enrichedText += `\n\n> ${routing.error}`;
					continue;
				}
				const { data: queryData, err: queryErr } = await intelligenceDataCollector({
					query: validation.query,
					enable_readonly: true,
				}, "query", chatSource.databaseConfigId);
				if (!queryErr && queryData) {
					const resultJson = JSON.stringify(queryData);
					const escapedSql = sql.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
					const sqlBlockRegex = new RegExp(
						"```sql\\s*\\n" + escapedSql.replace(/\n/g, "\\n") + "\\s*\\n?```"
					);
					if (sqlBlockRegex.test(enrichedText)) {
						enrichedText = enrichedText.replace(
							sqlBlockRegex,
							(match) => `${match}\n\`\`\`query-result\n${resultJson}\n\`\`\``
						);
					} else {
						enrichedText += `\n\n\`\`\`query-result\n${resultJson}\n\`\`\``;
					}
				}
			} catch {
				// Skip failed queries — user can run manually
			}
		}
	}
	return enrichedText;
}

// ==================== Title Generation ====================

async function generateConversationTitle(
	providerId: string,
	apiKey: string,
	modelName: string,
	userMessage: string,
	assistantResponse: string,
	conversationId: string
) {
	const modelInstance = getModelInstance(providerId, apiKey, modelName);
	const { text: title } = await generateText({
		model: modelInstance,
		prompt: `Generate a short title (max 6 words) summarizing this conversation. User asked: "${userMessage.slice(0, 200)}" Assistant responded about: "${assistantResponse.slice(0, 200)}". Return ONLY the title text, no quotes or punctuation.`,
		maxOutputTokens: 20,
	});
	const cleanTitle = title.trim().replace(/^["']|["']$/g, "");
	if (cleanTitle) {
		await updateConversation(conversationId, { title: cleanTitle });
	}
}
