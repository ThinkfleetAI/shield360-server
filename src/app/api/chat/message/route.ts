import { SERVER_EVENTS } from "@/constants/events";
import { resolveRequestAuth } from "@/helpers/server/auth";
import { getDBConfigByUser } from "@/lib/db-config";
import { getChatConfigWithApiKey } from "@/lib/platform/chat/config";
import { streamChatMessage, formatStreamError } from "@/lib/platform/chat/stream";
import PostHogServer from "@/lib/posthog";
import { NextRequest } from "next/server";
import asaw from "@/utils/asaw";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { parseScreenContext } from "@/lib/platform/chat/screen-context";
import { getCurrentOrganisation } from "@/lib/organisation";
import { withDemoReadOnly } from "@/lib/demo/read-only";
// SHIELD: hosted fair use — Rex on Shield360's own model has a monthly allowance.
import { checkPlatformAiAllowance, fairUseResponse, recordPlatformAiUsage } from "@/lib/billing/fair-use";
import getMessage from "@/constants/messages";
// SHIELD: Rex panel — the side panel's context, its limits and its reads.
import { preparePanelRequest, recordRexPanelRun } from "@/lib/platform/chat/rex-panel-request";
import { resolveRexToolGrants } from "@/lib/platform/chat/tool-access";

async function resolveDatabaseConfigId(authDatabaseConfigId?: string) {
	if (authDatabaseConfigId) return authDatabaseConfigId;
	const [, dbConfig] = await asaw(getDBConfigByUser(true));
	return (dbConfig as { id?: string } | null | undefined)?.id || "";
}

async function handlePost(request: NextRequest) {
	const startTimestamp = Date.now();
	const [authErr, auth] = await resolveRequestAuth(request);
	if (authErr || !auth?.userId) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
			startTimestamp,
			properties: { reason: "unauthorized" },
		});
		return Response.json("Unauthorized", { status: 401 });
	}

	// SHIELD: malformed JSON is a 400, not a 500.
	const body = await request.json().catch(() => undefined);
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return Response.json({ err: getMessage().REX_PANEL_INVALID_REQUEST }, { status: 400 });
	}
	const { conversationId, content } = body;
	// The page the person asked from. Validated to a path and a query string;
	// anything else a client might put here never reaches the model.
	let screen = parseScreenContext(body.screen);

	if (!conversationId || !content) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
			startTimestamp,
			properties: { reason: "missing_conversation_or_content" },
		});
		return Response.json("Missing conversationId or content", { status: 400 });
	}

	// SHIELD: Rex panel — a question from the side panel: its context is
	// checked strictly (400 when malformed), the analyst's switch, budget and
	// hourly cap apply, and its reads join Rex's tools in the caller's scope.
	const panel = await preparePanelRequest(request, body, auth.databaseConfigId);
	if (panel.response) return panel.response;
	if (panel.active && panel.context) screen = parseScreenContext({ path: panel.context.page.path, query: {} });

	const dbConfigId = await resolveDatabaseConfigId(auth.databaseConfigId);
	const { data: config, err: configErr } = await getChatConfigWithApiKey(
		dbConfigId || undefined
	);
	if (configErr || !config) {
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
			startTimestamp,
			properties: { reason: "missing_config", conversationId },
		});
		return Response.json(
			configErr || "Chat not configured. Please set up your AI provider.",
			{ status: 400 }
		);
	}

	const environment =
		request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) || undefined;
	// Whose usage this is. Resolved from the session, never from the body.
	const organisationId = await getCurrentOrganisation()
		.then((org) => org?.id ?? null)
		.catch(() => null);

	// SHIELD: hosted fair use — on Shield360's own model (not the
	// organisation's own provider key), the plan's monthly messages and tokens
	// apply. Over either, 402 says so and how to continue: add your own key
	// in Chat Settings, or upgrade. Self-hosted: never refused here.
	const platformManaged = "managed" in config && config.managed === true;
	if (platformManaged && organisationId) {
		const denial = await checkPlatformAiAllowance(organisationId, "assistant");
		if (denial) {
			PostHogServer.fireEvent({
				event: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
				startTimestamp,
				properties: { reason: "plan_allowance", conversationId },
			});
			const m = getMessage();
			const message = denial.allowance === "assistant_messages" ? m.FAIR_USE_ASSISTANT_MESSAGES_REACHED(denial.allowed) : m.FAIR_USE_AI_TOKENS_REACHED;
			return fairUseResponse(denial, message);
		}
		void recordPlatformAiUsage(organisationId, { assistantMessages: 1 });
	}

	// SHIELD: security — resolved while the request is in hand: which of Rex's
	// gated tools (changes, secrets) the caller's role allows (tool-access.ts).
	const toolGrants = await resolveRexToolGrants(request);

	try {
		const encoder = new TextEncoder();
		const stream = new ReadableStream<Uint8Array>({
			async start(controller) {
				const send = (event: Record<string, unknown>) =>
					controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
				try {
					const { responseText } = await streamChatMessage({
						conversationId,
						content,
						provider: config.provider,
						apiKey: config.apiKey,
						model: config.model,
						userId: auth.userId!,
						dbConfigId,
						environment,
						organisationId,
						// SHIELD: hosted fair use — count tokens on Shield360's own model.
						platformManaged,
						screen,
						context: panel.context,
						extraTools: panel.tools,
						toolGrants,
						onUsage: (usage) => {
							if (panel.active && organisationId) {
								void recordRexPanelRun({ organisationId, databaseConfigId: dbConfigId || null, context: panel.context, provider: config.provider, model: config.model, promptTokens: usage.promptTokens, completionTokens: usage.completionTokens, costUsd: usage.cost, outcome: "ok", startedAt: new Date(startTimestamp) });
							}
						},
						onDelta: (text) => send({ type: "delta", text }),
						onStep: (label, status = "active", detail) =>
							send({ type: "step", status, label, detail }),
					});
					if (!responseText) {
						send({
							type: "delta",
							text: "**Error:** No response received. Please check your Chat Settings.",
						});
					}
					PostHogServer.fireEvent({
						event: responseText
							? SERVER_EVENTS.OTTER_CHAT_MESSAGE_SUCCESS
							: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
						startTimestamp,
						properties: {
							conversationId,
							provider: config.provider,
							model: config.model,
							dbConfigId,
							reason: responseText ? undefined : "empty_response",
						},
					});
					send({ type: "done" });
				} catch (e: any) {
					PostHogServer.fireEvent({
						event: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
						startTimestamp,
						properties: {
							conversationId,
							provider: config.provider,
							model: config.model,
							dbConfigId,
							error: formatStreamError(e),
						},
					});
					send({ type: "error", error: formatStreamError(e) });
				} finally {
					controller.close();
				}
			},
		});

		return new Response(stream, {
			headers: {
				"Content-Type": "application/x-ndjson; charset=utf-8",
				"Cache-Control": "no-cache, no-transform",
			},
		});
	} catch (e: any) {
		const errorMsg = formatStreamError(e);
		PostHogServer.fireEvent({
			event: SERVER_EVENTS.OTTER_CHAT_MESSAGE_FAILURE,
			startTimestamp,
			properties: { conversationId, error: errorMsg },
		});
		return new Response(`**Error:** ${errorMsg}`, {
			headers: { "Content-Type": "text/plain; charset=utf-8" },
		});
	}
}

// SHIELD: demo — refused in the read-only demo organisation (lib/demo/read-only.ts).
export const POST = withDemoReadOnly(handlePost, { ai: true });
