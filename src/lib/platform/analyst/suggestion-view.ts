import prisma from "@/lib/prisma";
import getMessage from "@/constants/messages";
import { allows } from "@/lib/rbac/permissions";
import { getEnvironmentOverrides } from "@/lib/platform/collector/enforcement-store";
import { getApprovedModelsPolicy } from "@/lib/platform/governance/approved-models-policy";
import { getFindingRow, parseEvidence } from "./findings";
import { AnalystError, type AnalystScope } from "./scope";
import { applyHref, applyToApprovedList, applyToDetectionDraft, applyToOverrides } from "./suggestions";
import type { SuggestionChange, SuggestionOption, SuggestionTarget } from "./types";

// What "Apply" on a policy suggestion opens: the screen, whether the caller
// may save there, and — only for a caller who may — the change laid over what
// that screen holds now, for it to fill in. Reading this never changes
// anything: saving is the screen's own route, which checks its own
// permission again and records the change in the audit log.

/** The permissions the screen's own save route requires, in the neutral form. */
export const APPLY_PERMISSIONS: Record<SuggestionTarget, readonly string[]> = {
	enforcement: ["policies.manage", "collector.policy"],
	approved_models: ["collector.policy"],
	detection_rule: ["rule_engine.configure"],
};

export type SuggestionView = {
	findingId: string;
	option: SuggestionOption;
	href: string;
	canApply: boolean;
	/** The screen's state with the change applied; present only when canApply. */
	proposed?: unknown;
};

export const canApply = (grants: Iterable<string>, change: SuggestionChange) => APPLY_PERMISSIONS[change.target].every((key) => allows(grants, key));

async function proposedFor(databaseConfigId: string, change: SuggestionChange): Promise<unknown> {
	const m = getMessage();
	if (change.target === "enforcement") {
		const { overrides } = await getEnvironmentOverrides(databaseConfigId);
		return { overrides: applyToOverrides(overrides, change) };
	}
	if (change.target === "approved_models") {
		const policy = await getApprovedModelsPolicy(databaseConfigId);
		return { policy: applyToApprovedList(policy, change) };
	}
	const rule = await prisma.detectionRule.findFirst({
		where: { id: change.ruleId, databaseConfigId },
		select: { id: true, definition: true, cooldownMinutes: true },
	});
	if (!rule) throw new AnalystError(m.ANALYST_SUGGESTION_NOT_FOUND, 404);
	const definition = (rule.definition && typeof rule.definition === "object" ? rule.definition : {}) as { kind: string } & Record<string, unknown>;
	return { rule: { id: rule.id, ...applyToDetectionDraft({ definition, cooldownMinutes: rule.cooldownMinutes }, change) } };
}

export async function suggestionView(scope: AnalystScope, findingId: string, optionId: string): Promise<SuggestionView> {
	const m = getMessage();
	const row = await getFindingRow(scope.databaseConfigId, findingId);
	const suggestion = row ? parseEvidence(row.evidence).suggestion : undefined;
	if (!row || row.kind !== "policy" || !suggestion) throw new AnalystError(m.ANALYST_SUGGESTION_NOT_FOUND, 404);
	const option = suggestion.options.find((o) => o.id === optionId);
	if (!option) throw new AnalystError(m.ANALYST_SUGGESTION_INVALID_OPTION, 400);
	const may = canApply(scope.principal.permissions, option.change);
	return {
		findingId,
		option,
		href: applyHref(findingId, option),
		canApply: may,
		...(may ? { proposed: await proposedFor(scope.databaseConfigId, option.change) } : {}),
	};
}
