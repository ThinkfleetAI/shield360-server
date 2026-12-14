import type { FindingView, InvestigationReason, InvestigationStatus } from "../types";

// SHIELD: AI investigator — what the case page shows of an investigation.
// Safe to import from the browser.

export const CASE_QUESTION_MAX = 500;
export const CASE_SUGGESTIONS_MAX = 10;

/** Evidence the investigator proposes linking. A person links it, through the evidence route. */
export type CaseEvidenceSuggestion = {
	kind: "detection" | "story";
	ref: string;
	label: string;
	occurredAt: string | null;
};

export type CaseInvestigationView = {
	/** "none" when it was never run: below the severity floor, the analyst was off, or the case predates it. */
	status: InvestigationStatus | "none";
	reason: InvestigationReason | null;
	trigger: "auto" | "manual" | null;
	question: string;
	queuedAt: string | null;
	finishedAt: string | null;
	finding: FindingView | null;
	/** Not yet linked to the case. */
	suggestions: CaseEvidenceSuggestion[];
};
