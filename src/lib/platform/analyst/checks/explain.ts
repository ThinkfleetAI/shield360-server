import prisma from "@/lib/prisma";
import { consoleLog } from "@/utils/log";
import { parseEvidence, type FindingRow } from "../findings";
import { parseSubjects, type Pseudonymiser } from "../privacy";
import { runAnalystTask, type AnalystFeature } from "../service";
import type { CheckKind } from "../types";
import { DRIFT_SYSTEM_PROMPT, driftBrief } from "../drift/check";
import { STORY_MAX_OUTPUT_TOKENS, STORY_SYSTEM_PROMPT, storyBrief } from "../stories/narrate";
import { storedCheck, withExplanation } from "./store";
import { moneyRange } from "./types";

// An AI explanation for a check's finding — or, for a story, its narrative:
// optional, and only with the analyst on. The check has already said what it saw; the model is asked why
// it most likely happened and what to look at first, from the finding as
// stored — aliases for people and machines, counts, the estimate and the
// remediation — and nothing else. No tools, one call, a short answer.
//
// The finding's aliases were given in order by its own pseudonymiser; the
// run's pseudonymiser is taught them in the same order first, so "person-1"
// in the brief and in the answer is the same person the finding means.

/** Explanations per scan for the auditor's, cost finder's and policy tuning's findings together, and for drift's. Stories have their own cap: the story pass's top N. */
export const MAX_EXPLANATIONS_PER_SCAN = 3;
const MAX_OUTPUT_TOKENS = 400;
const MAX_EXPLANATION_CHARS = 2_000;
const MAX_NARRATIVE_CHARS = 3_000;

export const CHECK_EXPLANATION_SYSTEM_PROMPT = [
	"You are Shield360's AI analyst. One of Shield360's own checks flagged the finding below in the platform's AI usage and cost data.",
	"In three to five sentences of plain British English, explain the most likely cause and the first thing to check.",
	"Use only the facts given. Do not invent numbers, names or causes the facts do not support; say when the data cannot tell.",
	"People and machines are written as aliases such as person-1 and machine-2: use them exactly as written.",
	"No headings, no lists, no preamble.",
].join(" ");

/**
 * The kinds whose findings may get an explanation (a story gets its
 * narrative): a classification already had the model's view where it needed one.
 */
export const EXPLAINED_KINDS: readonly CheckKind[] = ["auditor", "cost", "policy", "story", "drift"];

/** What the model is sent about a finding: its own stored text and figures, re-checked by the run's pseudonymiser. */
export function explanationBrief(row: Pick<FindingRow, "title" | "summary" | "evidence">, p: Pseudonymiser): string {
	const evidence = parseEvidence(row.evidence);
	const lines = [`Finding: ${p.text(row.title)}`, "", p.text(row.summary)];
	if (evidence.counts.length) lines.push("", `Figures: ${evidence.counts.map((c) => `${c.label}: ${c.value}`).join("; ")}`);
	if (evidence.estimate) lines.push(`Estimated saving: ${moneyRange(evidence.estimate)} a month`);
	if (evidence.check?.assumptions.length) lines.push(`Assumptions: ${evidence.check.assumptions.join(" ")}`);
	if (evidence.check?.remediation) lines.push(`Suggested remediation: ${evidence.check.remediation}`);
	if (evidence.timeRange) lines.push(`Window: ${evidence.timeRange.start} to ${evidence.timeRange.end}`);
	return lines.join("\n");
}

type Explainer = {
	feature: AnalystFeature;
	system: string;
	brief: (row: Pick<FindingRow, "title" | "summary" | "evidence" | "subjects">, p: Pseudonymiser) => string;
	maxOutputTokens: number;
	maxChars: number;
};

const EXPLAINERS: Record<CheckKind, Explainer> = {
	auditor: { feature: "analyst.auditor", system: CHECK_EXPLANATION_SYSTEM_PROMPT, brief: explanationBrief, maxOutputTokens: MAX_OUTPUT_TOKENS, maxChars: MAX_EXPLANATION_CHARS },
	cost: { feature: "analyst.cost", system: CHECK_EXPLANATION_SYSTEM_PROMPT, brief: explanationBrief, maxOutputTokens: MAX_OUTPUT_TOKENS, maxChars: MAX_EXPLANATION_CHARS },
	story: { feature: "analyst.story", system: STORY_SYSTEM_PROMPT, brief: storyBrief, maxOutputTokens: STORY_MAX_OUTPUT_TOKENS, maxChars: MAX_NARRATIVE_CHARS },
	drift: { feature: "analyst.drift", system: DRIFT_SYSTEM_PROMPT, brief: driftBrief, maxOutputTokens: MAX_OUTPUT_TOKENS, maxChars: MAX_EXPLANATION_CHARS },
	policy: { feature: "analyst.policy", system: CHECK_EXPLANATION_SYSTEM_PROMPT, brief: explanationBrief, maxOutputTokens: MAX_OUTPUT_TOKENS, maxChars: MAX_EXPLANATION_CHARS },
	// Not in EXPLAINED_KINDS; kept so every kind has an explainer.
	classification: { feature: "analyst.classification", system: CHECK_EXPLANATION_SYSTEM_PROMPT, brief: explanationBrief, maxOutputTokens: MAX_OUTPUT_TOKENS, maxChars: MAX_EXPLANATION_CHARS },
};

/** Asks for an explanation and stores it with the finding. True when one was written. Never throws. */
export async function explainFinding(row: FindingRow, kind: CheckKind, now: Date): Promise<boolean> {
	try {
		const subjects = parseSubjects(row.subjects);
		// The summary without an earlier explanation: the model explains the check, not itself.
		const check = storedCheck(row);
		const baseSummary =
			typeof check.explanation === "string" && row.summary.endsWith(check.explanation)
				? row.summary.slice(0, row.summary.lastIndexOf("\n\n###")).trimEnd()
				: row.summary;
		const result = await runAnalystTask({
			organisationId: row.organisationId,
			databaseConfigId: row.databaseConfigId,
			feature: EXPLAINERS[kind].feature,
			subject: { type: "finding", id: row.id },
			now: () => now,
			maxSteps: 1,
			maxOutputTokens: EXPLAINERS[kind].maxOutputTokens,
			prepare: async ({ pseudonymiser }) => {
				for (const s of subjects) pseudonymiser.alias(s.type, s.key);
				return {
					system: EXPLAINERS[kind].system,
					brief: EXPLAINERS[kind].brief({ ...row, summary: baseSummary }, pseudonymiser),
					wrapUp: "Answer now, from the facts given.",
					inputSummary: { findingKind: kind, check: String(check.id ?? ""), subjects: subjects.length },
				};
			},
		});
		if (result.status !== "ok") return false;
		const explanation = result.text.replace(/^#+\s.*$/gm, "").trim().slice(0, EXPLAINERS[kind].maxChars);
		if (!explanation) return false;
		const evidence = row.evidence && typeof row.evidence === "object" && !Array.isArray(row.evidence) ? (row.evidence as Record<string, unknown>) : {};
		await prisma.analystFinding.updateMany({
			where: { id: row.id, databaseConfigId: row.databaseConfigId },
			data: {
				summary: withExplanation(baseSummary, explanation, kind),
				evidence: { ...evidence, check: { ...check, explanation } } as object,
				subjects: result.subjects as object[],
				runId: result.runId,
				provider: result.provider,
				model: result.model,
			},
		});
		await prisma.analystRun.updateMany({ where: { id: result.runId, organisationId: row.organisationId }, data: { findingId: row.id } });
		return true;
	} catch (err) {
		consoleLog(`AI analyst explanation failed: ${err instanceof Error ? err.name : "error"}`);
		return false;
	}
}
