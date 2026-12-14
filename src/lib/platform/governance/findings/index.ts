// SHIELD: findings (nonconformities) and corrective actions — what the routes call.

import { readControlHistory } from "@/lib/platform/governance/controls/history";
import { listSoa } from "@/lib/platform/governance/controls/soa";
import type { GovernancePolicyFramework } from "@/types/governance-report";
import { coveredControls } from "./records";
import { buildSuggestions, packFor, suggestionRange } from "./suggestions";
import type { FindingSuggestion } from "./types";

export { changeFinding, createFinding, getFinding, listFindings } from "./records";
export { parseFindingChange, parseFindingCreate, parseFindingFilters } from "./input";
export { filterFindings, ownersOf, summariseFindings } from "./view";

/** Suggested findings for one framework of the environment. Never creates anything. */
export async function getFindingSuggestions(tenantId: string, framework: string, now = new Date()): Promise<FindingSuggestion[]> {
	const pack = packFor(framework);
	if (!pack) return [];
	const range = suggestionRange(now);
	const [history, soa, covered] = await Promise.all([
		readControlHistory(tenantId, [pack.framework], range.from, range.to),
		pack.attestable ? listSoa(tenantId, pack.framework as GovernancePolicyFramework) : Promise.resolve([]),
		coveredControls(tenantId),
	]);
	return buildSuggestions({ pack, history: history[0]?.controls ?? [], soa, covered, now });
}
