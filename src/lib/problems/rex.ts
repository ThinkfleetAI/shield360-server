import { runAnalystTask, type RefusalReason } from "@/lib/platform/analyst/service";
import { revealText } from "@/lib/platform/analyst/privacy";
import type { ProblemDetailView } from "@/lib/problems/shared";

// SHIELD: problems — Rex's plain-language summary, on request. Advisory only,
// like the case AI investigator: the root cause and blast radius are already
// decided by the fixed rule (group.ts) and Rex is told to explain that
// result, not to choose another. What the model reads is the problem's
// structure: node names, signal types and counts, metrics, error types and a
// change's label. Never an error message, alert body or log line. Names are
// pseudonymised for the call and put back for the reader. One bounded call,
// under the analyst's switch, budget and hourly cap.

export const SUMMARY_MAX_OUTPUT_TOKENS = 600;

export const PROBLEM_SUMMARY_SYSTEM_PROMPT = [
	"You are Rex, Shield360's AI analyst. Someone is looking at a problem: signals of one fault grouped over their service map.",
	"Below, as JSON: the root cause Shield360 chose by a fixed rule (the most upstream affected node whose degradation started first), the evidence, the blast radius and the signals.",
	"The root cause is decided. Do not choose a different one; if the evidence looks thin, say what would confirm it.",
	"Write short markdown in three sections with these headings: **What happened** (two to four sentences, plain language), **Why this root cause** (a short bulleted list tied to the evidence given) and **Check next** (a bulleted list of concrete steps: a trace, a dependency, the change named, a rollback).",
	"Use only names and numbers that appear in the data; do not invent counts, rates or times. Names written as aliases such as service-1 must be used exactly as written. No title, greeting or sign-off.",
].join(" ");

/** The brief: the problem's structure only, never free text from a signal. */
export function problemBrief(p: ProblemDetailView): Record<string, unknown> {
	const counts: Record<string, number> = {};
	for (const s of p.signals) counts[s.type] = (counts[s.type] || 0) + 1;
	return {
		status: p.status,
		severity: p.severity,
		startedAt: p.startedAt,
		lastSignalAt: p.lastSignalAt,
		rootCause: p.rootCause && {
			node: p.rootCause.label,
			kind: p.rootCause.kind,
			rule: p.rootCause.rule,
			startedAt: new Date(p.rootCause.startedAt).toISOString(),
			metrics: p.rootCause.metrics,
			signalTypes: p.rootCause.signalTypes,
			notChosen: p.rootCause.alternatives.map((a) => ({ node: a.label, startedAt: new Date(a.startedAt).toISOString(), reason: a.reason })),
			topErrorTypes: p.rootCause.topErrors.map((e) => ({ operation: e.operation, type: e.type, count: e.count })),
			change: p.rootCause.change && { kind: p.rootCause.change.kind, label: p.rootCause.change.label, minutesBefore: p.rootCause.change.minutesBefore },
		},
		blastRadius: {
			callsIntoRoot: p.blastRadius.requests,
			failedCalls: p.blastRadius.failedRequests,
			callers: p.blastRadius.nodes.map((n) => ({ node: n.label, kind: n.kind, affected: n.affected, depth: n.depth, errorRate: n.errorRate })),
		},
		signalsByType: counts,
		signals: p.signals.slice(0, 30).map((s) => ({ type: s.type, node: s.node.slice(s.node.indexOf(":") + 1), severity: s.severity, startedAt: new Date(s.startedAt).toISOString() })),
		incident: p.incident ? { status: p.incident.status } : null,
	};
}

export type SummaryResult = { status: "ok"; text: string; model: string } | { status: "refused"; reason: RefusalReason } | { status: "failed"; errorCode: string };

export async function summarizeProblem(scope: { organisationId: string; databaseConfigId: string }, problem: ProblemDetailView, now = new Date()): Promise<SummaryResult> {
	const brief = problemBrief(problem);
	const result = await runAnalystTask({
		organisationId: scope.organisationId,
		databaseConfigId: scope.databaseConfigId,
		feature: "analyst.investigation",
		subject: { type: "problem", id: problem.id },
		now: () => now,
		maxSteps: 1,
		maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS,
		prepare: async ({ pseudonymiser }) => ({
			system: PROBLEM_SUMMARY_SYSTEM_PROMPT,
			brief: pseudonymiser.text(JSON.stringify(brief)),
			wrapUp: "Write the summary now, from the data given.",
			inputSummary: { signals: problem.signals.length, callers: problem.blastRadius.nodes.length, hasChange: !!problem.rootCause?.change },
		}),
	});
	if (result.status === "refused") return { status: "refused", reason: result.reason };
	if (result.status === "failed") return { status: "failed", errorCode: result.errorCode };
	return { status: "ok", text: revealText(result.text, result.subjects), model: result.model };
}
