import type { Tool } from "ai";
import getMessage from "@/constants/messages";
import { SHIELD360_CONTEXT_HEADERS } from "@/constants/shield360-context";
import { alertScope } from "@/lib/alerts/scope";
import { getCurrentOrganisation } from "@/lib/organisation";
import { currentPrincipal } from "@/lib/rbac/permissions";
import { getContextTools } from "./context-tools";
import { minimizeRexContext, parseRexContext, type RexContext } from "./rex-context";
import { rexContentAllowed, rexPanelState, type RexPanelState } from "./rex-panel-gate";

export { recordRexPanelRun } from "./rex-panel-gate";

// SHIELD: Rex panel — what POST /api/chat/message does with a question asked
// from the side panel (`surface: "panel"`, with an optional `context`):
//
//   1. the body's panel fields are checked strictly; anything malformed is a
//      400 and nothing reaches the model
//   2. the AI analyst's switch, budget and hourly cap: off is a 403 and a
//      spent budget or cap a 429, each saying which (`state`)
//   3. values that could carry content leave the context unless the
//      environment's content policy allows content
//   4. the context's reads (context-tools.ts) join Rex's tools, in the
//      caller's own scope and under their own permissions
//
// A message without panel fields is /chat's, and passes through untouched.

export type PanelRequest = {
	response?: Response;
	/** The question came from the side panel. */
	active: boolean;
	context: RexContext | null;
	tools?: Record<string, Tool>;
};

const PANEL_FIELDS = ["surface", "context"] as const;

/** The refusal for a state the panel may not ask in, with the words it shows. */
export function panelStateRefusal(state: Exclude<RexPanelState, "ready">): Response {
	const m = getMessage();
	const err = state === "disabled" ? m.REX_PANEL_OFF : state === "budget" ? m.REX_PANEL_BUDGET_SPENT : m.REX_PANEL_HOURLY_CAP;
	return Response.json({ err, state }, { status: state === "disabled" ? 403 : 429 });
}

export async function preparePanelRequest(request: Request, body: Record<string, unknown>, authDatabaseConfigId?: string): Promise<PanelRequest> {
	if (!PANEL_FIELDS.some((key) => body[key] !== undefined)) return { active: false, context: null };
	const m = getMessage();
	const invalid = (reason: string): PanelRequest => ({ active: true, context: null, response: Response.json({ err: m.REX_PANEL_INVALID_CONTEXT, reason }, { status: 400 }) });
	if (body.surface !== "panel") return invalid("bad_surface");

	let context: RexContext | null = null;
	if (body.context !== undefined && body.context !== null) {
		const parsed = parseRexContext(body.context);
		if (!parsed.ok) return invalid(parsed.error);
		context = parsed.context;
	}

	// Whose limits apply: the caller's current organization, never the body's.
	const organisationId = await getCurrentOrganisation()
		.then((org) => org?.id ?? null)
		.catch(() => null);
	const state = await rexPanelState(organisationId);
	if (state !== "ready") return { active: true, context: null, response: panelStateRefusal(state) };

	// The caller's project and database config, from the session; without one
	// the reads are not offered and Rex says it cannot look the item up.
	const scope = await alertScope(request).catch(() => null);
	const contentAllowed = await rexContentAllowed(scope?.databaseConfigId ?? authDatabaseConfigId);
	if (context) context = minimizeRexContext(context, { contentAllowed });
	if (!scope) return { active: true, context };

	const principal = await currentPrincipal(request).catch(() => null);
	const tools = getContextTools({
		scope,
		permissions: principal?.permissions ?? [],
		contentAllowed,
		environment: request.headers.get(SHIELD360_CONTEXT_HEADERS.environment) || undefined,
	});
	return { active: true, context, tools };
}

export type RexPanelStatus = {
	state: RexPanelState | "no_provider" | "plan_allowance";
	/** Whether this environment's content policy allows content in the context. */
	contentAllowed: boolean;
};

/**
 * What the panel shows before anyone types: ready, or why not (no model, the
 * analyst off, the budget or hourly cap spent, the plan's AI used up), and
 * whether content may be shared here.
 */
export async function rexPanelStatus(databaseConfigId: string | undefined): Promise<RexPanelStatus> {
	const [{ getChatConfig }, { platformChatConfig }] = await Promise.all([import("./config"), import("./litellm")]);
	const { data } = await getChatConfig(databaseConfigId).catch(() => ({ data: undefined }));
	const platform = data ? null : platformChatConfig();
	const contentAllowed = await rexContentAllowed(databaseConfigId);
	if (!data?.provider && !platform) return { state: "no_provider", contentAllowed };
	const organisationId = await getCurrentOrganisation()
		.then((org) => org?.id ?? null)
		.catch(() => null);
	const state = await rexPanelState(organisationId);
	if (state !== "ready") return { state, contentAllowed };
	if (platform && organisationId) {
		const { checkPlatformAiAllowance } = await import("@/lib/billing/fair-use");
		const denial = await checkPlatformAiAllowance(organisationId, "assistant").catch(() => null);
		if (denial) return { state: "plan_allowance", contentAllowed };
	}
	return { state: "ready", contentAllowed };
}
