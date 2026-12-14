import prisma from "@/lib/prisma";
import { analystAllowance } from "@/lib/platform/analyst/budget";
import { getAnalystSettings } from "@/lib/platform/analyst/settings";
import { mayStoreContent } from "@/lib/platform/retention/content-policy";
import { consoleLog } from "@/utils/log";
import type { RexContext } from "./rex-context";

// SHIELD: Rex panel — the limits a question asked from the side panel answers
// to, beyond /chat's own (the provider, the plan's fair use):
//
//   switch   the organization's AI analyst setting; off means the panel says
//            so and asks nothing
//   budget   the analyst's optional daily token and dollar budget and hourly
//            run cap (analyst/budget.ts). Each answer is recorded as an
//            analyst run, so panel questions count against them like every
//            other analyst call. Never the question or the answer: counts only
//   content  whether this environment's content policy allows content; when
//            it does not, values that could carry content are left out of
//            the context (rex-context.ts minimizeRexContext)

export const REX_PANEL_FEATURE = "analyst.assistant";

export type RexPanelState = "ready" | "disabled" | "budget" | "hourly_cap";

/** Whether the panel may ask now. Never throws: a settings read that fails leaves it ready, as /chat would be. */
export async function rexPanelState(organisationId: string | null | undefined): Promise<RexPanelState> {
	if (!organisationId) return "ready";
	try {
		const settings = await getAnalystSettings(organisationId);
		if (!settings.enabled) return "disabled";
		const allowance = await analystAllowance(organisationId, settings);
		return allowance.ok ? "ready" : allowance.reason;
	} catch (err) {
		consoleLog(`Rex panel state check failed: ${err instanceof Error ? err.name : "error"}`);
		return "ready";
	}
}

/** Whether content may be shared with Rex in this environment. Anything unresolved means no. */
export async function rexContentAllowed(databaseConfigId: string | null | undefined): Promise<boolean> {
	if (!databaseConfigId) return false;
	try {
		return await mayStoreContent(databaseConfigId);
	} catch {
		return false;
	}
}

/** Record one panel answer as an analyst run, so it counts against the budget and hourly cap. */
export async function recordRexPanelRun(input: {
	organisationId: string;
	databaseConfigId: string | null;
	context: RexContext | null;
	provider: string;
	model: string;
	promptTokens: number;
	completionTokens: number;
	costUsd: number;
	outcome: "ok" | "failed";
	startedAt: Date;
}): Promise<void> {
	try {
		await prisma.analystRun.create({
			data: {
				organisationId: input.organisationId,
				databaseConfigId: input.databaseConfigId || null,
				feature: REX_PANEL_FEATURE,
				subjectType: input.context?.item?.kind ?? "page",
				// The id is an identifier the route validated; an app's name is kept out.
				subjectId: input.context?.item && input.context.item.kind !== "app" ? input.context.item.id : "",
				provider: input.provider,
				model: input.model,
				outcome: input.outcome,
				promptTokens: input.promptTokens,
				completionTokens: input.completionTokens,
				costUsd: input.costUsd,
				steps: 1,
				startedAt: input.startedAt,
				finishedAt: new Date(),
				inputSummary: {
					surface: "rex_panel",
					hasItem: !!input.context?.item,
					clauses: input.context?.clauses.length ?? 0,
					hasTime: !!input.context?.time,
				},
			},
		});
	} catch (err) {
		// Like metering, a record that cannot be written never fails the answer.
		consoleLog(`Rex panel run record failed: ${err instanceof Error ? err.name : "error"}`);
	}
}
