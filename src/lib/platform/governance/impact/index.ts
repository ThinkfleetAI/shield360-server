// SHIELD: AI system impact assessments — what the routes, and other features, call.

import { getInventory } from "@/lib/platform/governance/inventory";
import { consoleLog } from "@/utils/log";
import { buildAssetRows, createAssessment, listAssessmentRows, type Refusal } from "./records";
import { DEFAULT_PERIOD_DAYS, type AssessmentSummary, type AssessmentView, type AssetAssessmentRow, type PeriodDays } from "./types";

export { changeAssessment, createAssessment, getAssessment } from "./records";
export { parseAssessmentChange, parseAssessmentCreate } from "./input";

export type AssessmentList = { assets: AssetAssessmentRow[]; summary: AssessmentSummary; scopeUnavailable: boolean };

/** Every assessed asset and every in-scope asset not yet assessed, with counts. */
export async function listAssessments(tenantId: string, now = new Date()): Promise<AssessmentList> {
	const [rows, inventory] = await Promise.all([
		listAssessmentRows(tenantId),
		getInventory(tenantId, now).catch((err) => {
			consoleLog(`Impact assessments: the inventory could not be read: ${(err instanceof Error ? err.message : String(err)).slice(0, 300)}`);
			return null;
		}),
	]);
	const { rows: assets, summary } = buildAssetRows(rows, inventory?.assets ?? null, now);
	return { assets, summary, scopeUnavailable: !inventory };
}

/**
 * Starts an impact assessment of an asset, pre-filled from what was observed
 * over the period. For a feature that brings a new AI system in (an intake or
 * approval request) to call once the system is known by its inventory key:
 * the caller has already checked the person may manage assessments in this
 * environment. Refused (409) while a version is still being worked on.
 */
export async function startImpactAssessment(
	tenantId: string,
	assetKey: string,
	userId: string,
	options: { periodDays?: PeriodDays; now?: Date } = {}
): Promise<[Refusal | null, AssessmentView | null]> {
	return createAssessment(tenantId, { assetKey, periodDays: options.periodDays ?? DEFAULT_PERIOD_DAYS }, userId, options.now ?? new Date());
}
